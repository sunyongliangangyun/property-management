import { Inject, Injectable, ForbiddenException, BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { Db } from './db';
import { Actor, allow, audit, get, id, now, parse, permissions, phone, str } from './common';
import { passwordHash } from './auth';
const password = z.string().min(12).max(128).regex(/[a-zA-Z]/).regex(/\d/);
@Injectable()
export class Platform {
  constructor(@Inject(Db) private db: Db) {}
  private check(a: Actor,permission='merchant:manage') { if(a.kind!=='platform' || !a.permissions.includes(permission)) throw new ForbiddenException('仅授权平台账号可操作'); }
  async list(a: Actor) {
    this.check(a,'platform:read');
    // 平台跨租户视图只枚举商户目录，不开放任何物业内部明细；资金汇总另逐物业查询。
    const tenants=await this.db.query('SELECT property_id,id,name,contact,phone,qualification_url,enabled,created_at FROM properties WHERE property_id=id AND property_id<>? ORDER BY created_at DESC',['platform']);
    const result=[];
    for(const t of tenants) {
      const [summary]=await this.db.query('SELECT COUNT(*) AS bill_count,COALESCE(SUM(amount_cents+late_fee_cents),0) AS receivable_cents,COALESCE(SUM(paid_cents),0) AS paid_cents FROM bills WHERE property_id=? AND deleted_at IS NULL',[t.id]);
      const accounts=await this.db.query('SELECT channel,merchant_no,app_id,credential_ref FROM merchant_accounts WHERE property_id=?',[t.id]);
      result.push({...t,...summary,accounts});
    }
    return result;
  }
  async create(a: Actor,input: unknown) {
    this.check(a);
    const d=parse(z.object({code:z.string().regex(/^[a-z][a-z0-9-]{2,39}$/).refine(x=>x!=='platform'),name:str,contact:str.max(80),phone,qualificationUrl:z.union([z.literal(''),z.url().max(500)]).default(''),username:str.max(80),password}).strict(),input);
    const hash=await passwordHash(d.password);
    return this.db.transaction(async tx=>{
      await tx.run('INSERT INTO properties (property_id,id,name,contact,phone,qualification_url,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)',[d.code,d.code,d.name,d.contact,d.phone,d.qualificationUrl,now()]);
      await tx.run('INSERT INTO roles (property_id,id,name,permissions) VALUES (?,?,?,?)',[d.code,'admin','物业管理员',JSON.stringify(permissions)]);
      await tx.run('INSERT INTO roles (property_id,id,name,permissions) VALUES (?,?,?,?)',[d.code,'owner','业主','[]']);
      await tx.run('INSERT INTO users (property_id,id,username,name,phone,password_hash,kind,role_id,enabled) VALUES (?,?,?,?,?,?,?,?,1)',[d.code,id(),d.username,d.contact,d.phone,hash,'admin','admin']);
      await audit(tx,a,'merchant.create',d.code,null,{code:d.code,name:d.name,contact:d.contact,phone:d.phone,qualificationUrl:d.qualificationUrl,username:d.username},d.code);
      return {id:d.code};
    });
  }
  async update(a: Actor,key: string,input: unknown) {
    this.check(a); if(key==='platform') throw new ForbiddenException('不能修改平台内置商户');
    const d=parse(z.object({enabled:z.boolean()}).strict(),input);
    return this.db.transaction(async tx=>{
      const before=await get(tx,'properties',key,key,true);
      await tx.run('UPDATE properties SET enabled=? WHERE property_id=? AND id=?',[d.enabled?1:0,key,key]);
      await audit(tx,a,'merchant.status',key,before,d,key); return {id:key};
    });
  }
  async account(a: Actor,key: string,input: unknown) {
    this.check(a); if(key==='platform') throw new ForbiddenException();
    const d=parse(z.object({channel:z.enum(['wechat','alipay']),merchantNo:str.max(100),appId:str.max(100),credentialRef:str}).strict(),input);
    return this.db.transaction(async tx=>{
      await get(tx,'properties',key,key,true);
      const [before]=await tx.query('SELECT * FROM merchant_accounts WHERE property_id=? AND channel=?',[key,d.channel]);
      if(before) await tx.run('UPDATE merchant_accounts SET merchant_no=?,app_id=?,credential_ref=? WHERE property_id=? AND id=?',[d.merchantNo,d.appId,d.credentialRef,key,before.id]);
      else await tx.run('INSERT INTO merchant_accounts (property_id,id,channel,merchant_no,app_id,credential_ref) VALUES (?,?,?,?,?,?)',[key,id(),d.channel,d.merchantNo,d.appId,d.credentialRef]);
      await audit(tx,a,'merchant.account',key,before??null,d,key); return {id:key};
    });
  }
  async users(a: Actor) {
    if(a.kind==='platform') this.check(a,'platform:account'); else allow(a,'account:manage');
    const users=await this.db.query('SELECT id,username,name,phone,kind,role_id,enabled FROM users WHERE property_id=?',[a.property_id]);
    const roles=await this.db.query('SELECT * FROM roles WHERE property_id=?',[a.property_id]);
    return {users,roles:roles.map(r=>({...r,permissions:JSON.parse(r.permissions)})),availablePermissions:a.permissions};
  }
  async createUser(a: Actor,input: unknown) {
    if(a.kind==='platform') this.check(a,'platform:account'); else allow(a,'account:manage');
    const d=parse(z.object({username:str.max(80),name:str.max(80),phone,password,kind:z.enum(['admin','owner','platform']),permissions:z.array(str).max(30)}).strict(),input);
    if((a.kind==='platform' && d.kind!=='platform') || (a.kind!=='platform' && d.kind==='platform')) throw new ForbiddenException('不能跨账号类型授权');
    if(d.permissions.some(p=>!a.permissions.includes(p)) || (d.kind==='owner' && d.permissions.length)) throw new BadRequestException('不能授予超出自身范围的权限');
    const hash=await passwordHash(d.password),key=id(),role=id();
    return this.db.transaction(async tx=>{
      await tx.run('INSERT INTO roles (property_id,id,name,permissions) VALUES (?,?,?,?)',[a.property_id,role,'账号自定义角色',JSON.stringify([...new Set(d.permissions)])]);
      await tx.run('INSERT INTO users (property_id,id,username,name,phone,password_hash,kind,role_id,enabled) VALUES (?,?,?,?,?,?,?,?,1)',[a.property_id,key,d.username,d.name,d.phone,hash,d.kind,role]);
      await audit(tx,a,'account.create',key,null,{username:d.username,name:d.name,phone:d.phone,kind:d.kind,permissions:d.permissions}); return {id:key};
    });
  }
  async disableUser(a: Actor,key: string,input: unknown) {
    if(a.kind==='platform') this.check(a,'platform:account'); else allow(a,'account:manage');
    const d=parse(z.object({enabled:z.boolean()}).strict(),input);
    if(key===a.id) throw new BadRequestException('不能停用当前账号');
    return this.db.transaction(async tx=>{
      const before=await get(tx,'users',a.property_id,key,true);
      await tx.run('UPDATE users SET enabled=? WHERE property_id=? AND id=?',[d.enabled?1:0,a.property_id,key]);
      await audit(tx,a,'account.status',key,{enabled:before.enabled},{enabled:d.enabled}); return {id:key};
    });
  }
}
