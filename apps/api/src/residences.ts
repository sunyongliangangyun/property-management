import { BadRequestException, ForbiddenException, Inject, Injectable, NotImplementedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Db, Row, Sql } from './db';
import { Auth, passwordHash } from './auth';
import { Actor, allow, audit, get, id, now, owner, parse, str } from './common';
import { WechatLogin } from './wechat-login';
import { AlipayLogin } from './alipay-login';

@Injectable()
export class Residences {
  constructor(@Inject(Db)private db:Db,@Inject(Auth)private auth:Auth,@Inject(WechatLogin)private wechat:WechatLogin,@Inject(AlipayLogin)private alipay:AlipayLogin){}
  private resident(a:Actor) {owner(a);if(!a.resident_session||!a.identity_id)throw new ForbiddenException('请通过小程序授权登录');}
  async login(input:unknown,ip:string) {
    const code=z.string().min(1).max(1024);
    const d=parse(z.discriminatedUnion('provider',[
      z.object({provider:z.literal('wechat'),code,phoneCode:code}).strict(),
      z.object({provider:z.literal('alipay'),code}).strict()
    ]),input);
    await this.auth.limit(`mini-login:${ip}`);
    return this.saveIdentity(d.provider==='wechat'?await this.wechat.exchange(d.code,d.phoneCode):await this.alipay.exchange(d.code));
  }
  async demoLogin(input:unknown,ip:string) {
    if(process.env.DEMO_MODE!=='true'||process.env.NODE_ENV==='production')throw new NotImplementedException('演示授权仅在本地演示环境开放');
    const d=parse(z.object({profile:z.enum(['existing','new']).default('existing'),provider:z.enum(['wechat','alipay']).default('wechat')}).strict(),input);
    await this.auth.limit(`mini-demo:${ip}`,50);
    // 保持既有微信演示身份；支付宝演示使用独立的无手机号身份。
    return this.saveIdentity({provider:'demo',appId:'local-demo',openId:d.provider==='wechat'?`demo-${d.profile}`:`demo-alipay-${d.profile}`,phone:d.provider==='alipay'?'':d.profile==='existing'?'13900000001':'13900000099',name:d.provider==='alipay'?'支付宝住户':d.profile==='existing'?'陈业主':'新住户'});
  }
  private async saveIdentity(profile:{provider:string;appId:string;openId:string;phone:string;name:string}) {
    const identity=await this.db.transaction<Row>(async tx=>{
      // 平台目录行锁保证同一授权身份并发首次登录只创建一条身份。
      await get(tx,'properties','platform','platform',true);
      const [existing]=await tx.query('SELECT * FROM owner_identities WHERE property_id=? AND provider=? AND app_id=? AND open_id=?',['platform',profile.provider,profile.appId,profile.openId]);
      if(existing){if(!existing.enabled)throw new ForbiddenException('业主身份已停用');await tx.run('UPDATE owner_identities SET verified_phone=? WHERE property_id=? AND id=?',[profile.phone,'platform',existing.id]);return {...existing,verified_phone:profile.phone};}
      const key=id();
      await tx.run('INSERT INTO owner_identities (property_id,id,provider,app_id,open_id,name,verified_phone,created_at) VALUES (?,?,?,?,?,?,?,?)',['platform',key,profile.provider,profile.appId,profile.openId,profile.name,profile.phone,now()]);
      return {id:key,name:profile.name,verified_phone:profile.phone};
    });
    return this.auth.issue({property_id:'platform',id:identity.id,kind:'owner',name:identity.name,phone:identity.verified_phone,permissions:[],identity_id:identity.id,resident_session:true});
  }
  private async enabledProperty(tx:Sql,property:string,lock=false) {
    if(property==='platform')throw new BadRequestException('请选择物业小区');
    const tenant=await get(tx,'properties',property,property,lock);
    if(!tenant.enabled)throw new ForbiddenException('该物业已停用');return tenant;
  }
  async communities(a:Actor) {
    this.resident(a);
    // 仅开放地址目录用于选择住宅；不返回联系人、业主信息或任何账务数据。
    const tenants=await this.db.query('SELECT property_id,name FROM properties WHERE property_id=id AND property_id<>? AND enabled=1',['platform']);
    const result=[];
    for(const t of tenants) {
      const rows=await this.db.query('SELECT id,name,address FROM communities WHERE property_id=? ORDER BY name',[t.property_id]);
      result.push(...rows.map(r=>({...r,property_id:t.property_id,property_name:t.name})));
    }
    return result;
  }
  async options(a:Actor,input:unknown) {
    this.resident(a);
    const d=parse(z.object({propertyId:str,communityId:str,buildingId:str.optional(),unitId:str.optional()}).strict(),input);
    await this.enabledProperty(this.db,d.propertyId);
    await get(this.db,'communities',d.propertyId,d.communityId);
    if(d.unitId&&!d.buildingId)throw new BadRequestException('请先选择楼栋');
    if(!d.buildingId)return {buildings:await this.db.query('SELECT id,name FROM buildings WHERE property_id=? AND community_id=? ORDER BY name',[d.propertyId,d.communityId])};
    const building=await get(this.db,'buildings',d.propertyId,d.buildingId);
    if(building.community_id!==d.communityId)throw new BadRequestException('楼栋不属于所选小区');
    if(!d.unitId)return {units:await this.db.query('SELECT id,name FROM units WHERE property_id=? AND building_id=? ORDER BY name',[d.propertyId,d.buildingId])};
    const unit=await get(this.db,'units',d.propertyId,d.unitId);
    if(unit.building_id!==d.buildingId)throw new BadRequestException('单元不属于所选楼栋');
    return {houses:await this.db.query('SELECT id,room_no FROM houses WHERE property_id=? AND unit_id=? AND status<>? ORDER BY room_no',[d.propertyId,d.unitId,'disabled'])};
  }
  async list(a:Actor) {
    this.resident(a);
    const tenants=await this.db.query('SELECT property_id,name FROM properties WHERE property_id=id AND property_id<>? AND enabled=1',['platform']);
    const result=[];
    for(const t of tenants) {
      const rows=await this.db.query("SELECT r.id,r.property_id,r.house_id,r.status,r.review_note,r.applicant_name,r.created_at,h.room_no,h.status AS house_status,CASE WHEN r.status='approved' THEN h.area_hundredths ELSE NULL END AS area_hundredths,u.name AS unit_name,b.name AS building_name,c.name AS community_name,c.address FROM residence_bindings r JOIN houses h ON h.property_id=r.property_id AND h.id=r.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id JOIN communities c ON c.property_id=b.property_id AND c.id=b.community_id WHERE r.property_id=? AND r.identity_id=? ORDER BY r.created_at DESC",[t.property_id,a.identity_id]);
      result.push(...rows.map(r=>({...r,property_name:t.name})));
    }
    return result;
  }
  private async tenantUser(tx:Sql,property:string,identity:Row,name:string) {
    const [linked]=await tx.query('SELECT user_id FROM residence_bindings WHERE property_id=? AND identity_id=? AND user_id IS NOT NULL',[property,identity.id]);
    if(linked){const user=await get(tx,'users',property,linked.user_id);if(!user.enabled)throw new ForbiddenException('对应业主账号已停用，请联系物业');return user;}
    const [existing]=identity.verified_phone?await tx.query('SELECT * FROM users WHERE property_id=? AND phone=? AND kind=?',[property,identity.verified_phone,'owner']):[];
    if(existing){if(!existing.enabled)throw new ForbiddenException('对应业主账号已停用，请联系物业');return existing;}
    const key=id();
    // 创建物业内账务身份；随机口令不对外提供，小程序只使用授权凭证。
    const hash=await passwordHash(randomBytes(32).toString('hex'));
    await get(tx,'roles',property,'owner');
    // 无手机号身份使用内部占位值满足旧表唯一约束，不能用于自动匹配房屋或拨号。
    const contact=identity.verified_phone||`@${key.replaceAll('-','').slice(0,18)}`;
    await tx.run('INSERT INTO users (property_id,id,username,name,phone,password_hash,kind,role_id) VALUES (?,?,?,?,?,?,?,?)',[property,key,`mini-${key}`,name,contact,hash,'owner','owner']);
    return {id:key,phone:contact,name,enabled:1};
  }
  async bind(a:Actor,input:unknown) {
    this.resident(a);
    const d=parse(z.object({propertyId:str,houseId:str,applicantName:str.max(80)}).strict(),input);
    return this.db.transaction(async tx=>{
      await this.enabledProperty(tx,d.propertyId,true);
      const identity=await get(tx,'owner_identities','platform',a.identity_id!);
      const house=await get(tx,'houses',d.propertyId,d.houseId,true);
      if(house.status==='disabled')throw new BadRequestException('该房屋已停用，不能添加');
      const [before]=await tx.query('SELECT * FROM residence_bindings WHERE property_id=? AND identity_id=? AND house_id=?',[d.propertyId,identity.id,house.id]);
      if(before&&before.status!=='rejected')return {id:before.id,status:before.status,duplicate:true};
      const matched=await tx.query('SELECT id FROM house_owners WHERE property_id=? AND house_id=? AND name=?',[d.propertyId,house.id,d.applicantName]);
      const status=matched.length?'approved':'pending';
      const tenantUser=status==='approved'?await this.tenantUser(tx,d.propertyId,identity,d.applicantName):null;
      const key=before?.id||id(),method=matched.length?'owner_name_match':'property_review';
      if(before)await tx.run('UPDATE residence_bindings SET applicant_name=?,verified_phone=?,status=?,verification_method=?,user_id=?,reviewer_id=NULL,review_note=NULL,reviewed_at=? WHERE property_id=? AND id=?',[d.applicantName,identity.verified_phone,status,method,tenantUser?.id??null,status==='approved'?now():null,d.propertyId,key]);
      else await tx.run('INSERT INTO residence_bindings (property_id,id,identity_id,house_id,user_id,applicant_name,verified_phone,status,verification_method,created_at,reviewed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',[d.propertyId,key,identity.id,house.id,tenantUser?.id??null,d.applicantName,identity.verified_phone,status,method,now(),status==='approved'?now():null]);
      await audit(tx,a,'residence.apply',key,before??null,{houseId:house.id,applicantName:d.applicantName,status,method},d.propertyId);
      return {id:key,status};
    });
  }
  async select(a:Actor,key:string,input:unknown) {
    this.resident(a);const d=parse(z.object({propertyId:str}).strict(),input);
    await this.enabledProperty(this.db,d.propertyId);
    const binding=await get(this.db,'residence_bindings',d.propertyId,key);
    if(binding.identity_id!==a.identity_id||binding.status!=='approved')throw new ForbiddenException('只能选择本人已认证的住宅');
    const house=await get(this.db,'houses',d.propertyId,binding.house_id);
    if(house.status==='disabled')throw new BadRequestException('该住宅已停用，请联系物业');
    const u=await get(this.db,'users',d.propertyId,binding.user_id);
    if(!u.enabled)throw new ForbiddenException('业主账号已停用');
    return this.auth.issue({property_id:d.propertyId,id:u.id,kind:'owner',name:u.name,phone:u.phone,permissions:[],identity_id:a.identity_id,residence_house_id:house.id});
  }
  async applications(a:Actor) {
    allow(a,'inventory:write');
    return this.db.query('SELECT r.id,r.house_id,r.applicant_name,r.verified_phone,r.status,r.verification_method,r.review_note,r.created_at,h.room_no,u.name AS unit_name,b.name AS building_name,c.name AS community_name FROM residence_bindings r JOIN houses h ON h.property_id=r.property_id AND h.id=r.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id JOIN communities c ON c.property_id=b.property_id AND c.id=b.community_id WHERE r.property_id=? ORDER BY r.created_at DESC',[a.property_id]);
  }
  async review(a:Actor,key:string,input:unknown) {
    allow(a,'inventory:write');const d=parse(z.object({approve:z.boolean(),note:z.string().trim().min(2).max(500)}).strict(),input);
    return this.db.transaction(async tx=>{
      await this.enabledProperty(tx,a.property_id,true);
      const r=await get(tx,'residence_bindings',a.property_id,key,true);
      if(r.status!=='pending')throw new BadRequestException('该住宅申请已处理');
      const house=await get(tx,'houses',a.property_id,r.house_id,true);
      if(d.approve&&house.status==='disabled')throw new BadRequestException('停用房屋不能通过认证');
      const identity=await get(tx,'owner_identities','platform',r.identity_id);
      if(!identity.enabled)throw new BadRequestException('业主身份已停用');
      const u=d.approve?await this.tenantUser(tx,a.property_id,{...identity,verified_phone:r.verified_phone},r.applicant_name):null;
      const status=d.approve?'approved':'rejected';
      await tx.run('UPDATE residence_bindings SET status=?,user_id=?,reviewer_id=?,review_note=?,reviewed_at=? WHERE property_id=? AND id=?',[status,u?.id??null,a.id,d.note,now(),a.property_id,key]);
      await audit(tx,a,'residence.review',key,{status:r.status},{status,note:d.note,houseId:r.house_id});
      return {id:key,status};
    });
  }
}
