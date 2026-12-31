import { Inject, Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { Db, Row, Sql } from './db';
import { Actor, allow, audit, get, id, parse, phone, str, cents } from './common';
import { InventoryImportData, RuleImportRow } from './inventory-excel';

const feeFields = {cycle:z.enum(['year','quarter','month']),basis:z.enum(['area','flat']),unitPriceCents:cents};
const area = z.number().int().positive().max(100000000);
const houseStatus = z.enum(['normal','vacant','disabled']);
const houseSchema = z.object({ unitId:str, roomNo:str.max(40), areaHundredths:area, status:houseStatus, owners:z.array(z.object({name:str.max(80),phone})).max(10), areaSync:z.object({sameUnit:z.boolean(),buildingIds:z.array(str).refine(v=>new Set(v).size===v.length,'楼栋不能重复选择')}).strict().optional() }).strict();
const names = z.array(str.max(80)).min(1).max(100).refine(v=>new Set(v).size===v.length,'名称不能重复');
const keys = z.array(str).min(1).max(500).refine(v=>new Set(v).size===v.length,'不能重复选择');
const houseUnitKeys = z.array(str).min(1).refine(v=>new Set(v).size===v.length,'不能重复选择');
const duplicatePolicy = z.enum(['skip','error']);
const houseSuffix=(roomNo:string)=>{const digits=roomNo.match(/\d+$/)?.[0]||'';return digits?digits.slice(-(digits.length>=4?3:2)):'';};
const roomRules = z.object({mode:z.enum(['range','custom']).default('range'),floorStart:z.number().int().min(1).max(200),floorEnd:z.number().int().min(1).max(200),homesPerFloor:z.number().int().min(1).max(999),digits:z.number().int().min(1).max(3),roomNos:z.array(z.string().trim().min(1).max(40)).min(1).refine(v=>new Set(v).size===v.length,'指定房号不能重复').optional(),areaHundredths:area,status:houseStatus}).strict().superRefine((d,ctx)=>{
  if(d.mode==='custom'&&!d.roomNos?.length)ctx.addIssue({code:'custom',message:'请输入有效的指定房号'});
  if(d.mode==='range'&&(d.floorEnd<d.floorStart||String(d.homesPerFloor).length>d.digits))ctx.addIssue({code:'custom',message:'楼层范围、每单元每层户数或户号位数不正确'});
});
@Injectable()
export class Inventory {
  constructor(@Inject(Db) private db: Db) {}
  async list(a: Actor) {
    allow(a,'inventory:read'); const p = [a.property_id];
    const [communities,buildings,units,houses,owners,fees,communityFees] = await Promise.all([
      this.db.query('SELECT * FROM communities WHERE property_id=? ORDER BY name',p),
      this.db.query('SELECT * FROM buildings WHERE property_id=? ORDER BY name',p),
      this.db.query('SELECT * FROM units WHERE property_id=? ORDER BY name',p),
      this.db.query('SELECT h.*,u.name AS unit_name,b.name AS building_name,b.id AS building_id,b.community_id,c.name AS community_name FROM houses h JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id JOIN communities c ON c.property_id=b.property_id AND c.id=b.community_id WHERE h.property_id=? ORDER BY c.name,b.name,u.name,h.room_no',p),
      this.db.query('SELECT * FROM house_owners WHERE property_id=?',p),
      this.db.query('SELECT * FROM fee_items WHERE property_id=? ORDER BY name',p),
      this.db.query('SELECT * FROM community_fee_settings WHERE property_id=?',p)
    ]);
    return { communities,buildings,units,houses:houses.map(h=>({...h,owners:owners.filter(o=>o.house_id===h.id)})),fees,communityFees };
  }
  async create(a: Actor, type: string, input: unknown) {
    allow(a,'inventory:write');
    return this.db.transaction(async tx => {
      const key = id();
      if (type === 'communities') {
        const d = parse(z.object({name:str,address:z.string().trim().min(1).max(255)}).strict(),input);
        await tx.run('INSERT INTO communities (property_id,id,name,address) VALUES (?,?,?,?)',[a.property_id,key,d.name,d.address]);
      } else if (type === 'buildings') {
        const d = parse(z.object({communityId:str,name:str.max(80),unitCount:z.number().int().min(1).max(100)}).strict(),input);
        await get(tx,'communities',a.property_id,d.communityId);
        await tx.run('INSERT INTO buildings (property_id,id,community_id,name,unit_count) VALUES (?,?,?,?,?)',[a.property_id,key,d.communityId,d.name,d.unitCount]);
        for(let n=1;n<=d.unitCount;n++) await tx.run('INSERT INTO units (property_id,id,building_id,name) VALUES (?,?,?,?)',[a.property_id,id(),key,`${n}单元`]);
      } else if (type === 'units') {
        const d = parse(z.object({buildingId:str,name:str.max(80)}).strict(),input);
        await get(tx,'buildings',a.property_id,d.buildingId,true);
        await tx.run('INSERT INTO units (property_id,id,building_id,name) VALUES (?,?,?,?)',[a.property_id,key,d.buildingId,d.name]);
        await tx.run('UPDATE buildings SET unit_count=unit_count+1 WHERE property_id=? AND id=?',[a.property_id,d.buildingId]);
      } else if (type === 'houses') {
        const d = parse(houseSchema,input);
        await get(tx,'units',a.property_id,d.unitId);
        await tx.run('INSERT INTO houses (property_id,id,unit_id,room_no,area_hundredths,status) VALUES (?,?,?,?,?,?)',[a.property_id,key,d.unitId,d.roomNo,d.areaHundredths,d.status]);
        await this.saveOwners(tx,a,key,d.owners);
      } else if (type === 'fees') {
        const d = parse(z.object({name:str,...feeFields,enabled:z.boolean().default(true)}).strict(),input);
        await tx.run('INSERT INTO fee_items (property_id,id,name,cycle,basis,unit_price_cents,enabled) VALUES (?,?,?,?,?,?,?)',[a.property_id,key,d.name,d.cycle,d.basis,d.unitPriceCents,Number(d.enabled)]);
      } else throw new BadRequestException('不支持的档案类型');
      await audit(tx,a,`inventory.create.${type}`,key,null,input); return {id:key};
    });
  }
  async updateFee(a: Actor, key: string, input: unknown) {
    allow(a,'inventory:write'); const d=parse(z.object({name:str,...feeFields,enabled:z.boolean()}).strict(),input);
    return this.db.transaction(async tx=>{
      const before=await get(tx,'fee_items',a.property_id,key,true);
      await tx.run('UPDATE fee_items SET name=?,cycle=?,basis=?,unit_price_cents=?,enabled=? WHERE property_id=? AND id=?',[d.name,d.cycle,d.basis,d.unitPriceCents,Number(d.enabled),a.property_id,key]);
      await audit(tx,a,'inventory.update.fee',key,before,d); return {id:key};
    });
  }
  async configureCommunityFee(a: Actor, key: string, communityId: string, input: unknown) {
    allow(a,'inventory:write');
    const d=parse(z.discriminatedUnion('mode',[
      z.object({mode:z.literal('inherit')}).strict(),
      z.object({mode:z.literal('custom'),...feeFields,enabled:z.boolean()}).strict()
    ]),input);
    return this.db.transaction(async tx=>{
      // 与开单、统一标准修改共享项目锁，避免读到一半更新的配置。
      await get(tx,'fee_items',a.property_id,key,true);
      await get(tx,'communities',a.property_id,communityId,true);
      const [before]=await tx.query('SELECT * FROM community_fee_settings WHERE property_id=? AND fee_item_id=? AND community_id=?',[a.property_id,key,communityId]);
      await tx.run('DELETE FROM community_fee_settings WHERE property_id=? AND fee_item_id=? AND community_id=?',[a.property_id,key,communityId]);
      if(d.mode==='custom')await tx.run('INSERT INTO community_fee_settings (property_id,fee_item_id,community_id,cycle,basis,unit_price_cents,enabled) VALUES (?,?,?,?,?,?,?)',[a.property_id,key,communityId,d.cycle,d.basis,d.unitPriceCents,Number(d.enabled)]);
      await audit(tx,a,'inventory.configure.communityFee',key,before||null,{communityId,...d}); return {id:key,communityId};
    });
  }
  async updateHouse(a: Actor, key: string, input: unknown) {
    allow(a,'inventory:write'); const d = parse(houseSchema,input);
    return this.db.transaction(async tx => {
      const before = await get(tx,'houses',a.property_id,key,true);
      const owners = await tx.query('SELECT name,phone FROM house_owners WHERE property_id=? AND house_id=?',[a.property_id,key]);
      const [sourceUnit]=await tx.query('SELECT u.name,b.id AS building_id FROM units u JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id WHERE u.property_id=? AND u.id=?',[a.property_id,d.unitId]);
      if(!sourceUnit)throw new NotFoundException('单元不存在');
      await tx.run('UPDATE houses SET unit_id=?,room_no=?,area_hundredths=?,status=? WHERE property_id=? AND id=?',[d.unitId,d.roomNo,d.areaHundredths,d.status,a.property_id,key]);
      const syncedIds:string[]=[];
      if(d.areaSync&&(d.areaSync.sameUnit||d.areaSync.buildingIds.length)){
        const buildingIds=new Set(d.areaSync.buildingIds);
        for(const buildingId of buildingIds){const [building]=await tx.query('SELECT id FROM buildings WHERE property_id=? AND id=?',[a.property_id,buildingId]);if(!building)throw new NotFoundException('所选楼栋不存在');}
        const unitIds=new Set<string>(d.areaSync.sameUnit?[d.unitId]:[]);
        if(buildingIds.size){
          const placeholders=[...buildingIds].map(()=>'?').join(',');
          const matchingUnits=await tx.query(`SELECT u.id FROM units u WHERE u.property_id=? AND u.name=? AND u.building_id IN (${placeholders})`,[a.property_id,sourceUnit.name,...buildingIds]);
          for(const unit of matchingUnits)unitIds.add(unit.id);
        }
        const suffix=houseSuffix(d.roomNo);
        if(!suffix)throw new BadRequestException('房号需以数字结尾才能按户号尾数同步面积');
        for(const unitId of unitIds){
          const matches=await tx.query('SELECT id,room_no,area_hundredths FROM houses WHERE property_id=? AND unit_id=? AND id<>?',[a.property_id,unitId,key]);
          for(const match of matches)if(houseSuffix(String(match.room_no))===suffix){
            await tx.run('UPDATE houses SET area_hundredths=? WHERE property_id=? AND id=?',[d.areaHundredths,a.property_id,match.id]);
            await audit(tx,a,'inventory.sync.houseArea',String(match.id),match,{areaHundredths:d.areaHundredths,sourceHouseId:key});syncedIds.push(String(match.id));
          }
        }
      }
      await tx.run('DELETE FROM house_owners WHERE property_id=? AND house_id=?',[a.property_id,key]);
      await this.saveOwners(tx,a,key,d.owners);
      // 自动核验依据的业主资料变更后，撤回相关的住宅认证。
      const bindings=await tx.query('SELECT id,verified_phone,applicant_name,verification_method FROM residence_bindings WHERE property_id=? AND house_id=? AND status=? AND verification_method IN (?,?)',[a.property_id,key,'approved','phone_match','owner_name_match']);
      for(const binding of bindings)if(binding.verification_method==='phone_match'?!d.owners.some(o=>o.phone===binding.verified_phone):!d.owners.some(o=>o.name===binding.applicant_name)) {
        await tx.run('UPDATE residence_bindings SET status=?,verification_method=?,reviewer_id=NULL,review_note=?,reviewed_at=NULL WHERE property_id=? AND id=?',['pending','property_review','房屋业主信息已变更，请重新核验',a.property_id,binding.id]);
        await audit(tx,a,'residence.recheck',binding.id,{status:'approved'},{status:'pending',reason:'房屋业主资料已变更'});
      }
      await audit(tx,a,'inventory.update.house',key,{...before,owners},d); return {id:key,syncedCount:syncedIds.length};
    });
  }
  async updateLocation(a: Actor, type: string, key: string, input: unknown) {
    allow(a,'inventory:write');
    if(!['communities','buildings','units'].includes(type))throw new BadRequestException('不支持的档案类型');
    const d=parse(type==='communities'?z.object({name:str,address:str.max(255)}).strict():z.object({name:str.max(80)}).strict(),input);
    return this.db.transaction(async tx=>{
      const before=await get(tx,type,a.property_id,key,true);
      if('address' in d)await tx.run('UPDATE communities SET name=?,address=? WHERE property_id=? AND id=?',[d.name,d.address,a.property_id,key]);
      else await tx.run(`UPDATE ${type} SET name=? WHERE property_id=? AND id=?`,[d.name,a.property_id,key]);
      await audit(tx,a,`inventory.update.${type}`,key,before,d);return {id:key};
    });
  }
  async setup(a: Actor, input: unknown) {
    allow(a,'inventory:write');
    const d=parse(z.object({communityId:str.optional(),community:z.object({name:str,address:str.max(255)}).strict().optional(),buildingNames:names,unitNames:names,houses:roomRules.optional(),duplicatePolicy}).strict().refine(d=>Boolean(d.communityId)!==Boolean(d.community),'请选择已有小区或填写新小区'),input);
    if(d.buildingNames.length*d.unitNames.length>500)throw new BadRequestException('一次最多设置500个单元');
    return this.db.transaction(async tx=>{
      const result={communityId:d.communityId||id(),communities:0,buildings:0,units:0,houses:0,skipped:0};
      if(d.community){await tx.run('INSERT INTO communities (property_id,id,name,address) VALUES (?,?,?,?)',[a.property_id,result.communityId,d.community.name,d.community.address]);result.communities++;}
      else await get(tx,'communities',a.property_id,result.communityId,true);
      const unitIds:string[]=[];
      for(const name of d.buildingNames){
        const [existing]=await tx.query('SELECT * FROM buildings WHERE property_id=? AND community_id=? AND name=?',[a.property_id,result.communityId,name]);
        const buildingId=existing?.id||id();
        if(!existing){await tx.run('INSERT INTO buildings (property_id,id,community_id,name,unit_count) VALUES (?,?,?,?,0)',[a.property_id,buildingId,result.communityId,name]);result.buildings++;}
        else await get(tx,'buildings',a.property_id,buildingId,true);
        for(const unitName of d.unitNames){
          const [unit]=await tx.query('SELECT id FROM units WHERE property_id=? AND building_id=? AND name=?',[a.property_id,buildingId,unitName]);
          const unitId=unit?.id||id();unitIds.push(unitId);
          if(!unit){await tx.run('INSERT INTO units (property_id,id,building_id,name) VALUES (?,?,?,?)',[a.property_id,unitId,buildingId,unitName]);result.units++;}
        }
        await tx.run('UPDATE buildings SET unit_count=(SELECT COUNT(*) FROM units WHERE property_id=? AND building_id=?) WHERE property_id=? AND id=?',[a.property_id,buildingId,a.property_id,buildingId]);
      }
      if(d.houses)Object.assign(result,await this.createRooms(tx,a,unitIds,d.houses,d.duplicatePolicy));
      await audit(tx,a,'inventory.batch.setup',result.communityId,null,{...d,result});return result;
    });
  }
  async importWorkbook(a:Actor,data:InventoryImportData) {
    allow(a,'inventory:write');
    return this.db.transaction(async tx=>{
      const result={communities:0,buildings:0,units:0,houses:0,skipped:0};
      const communities=new Map<string,string>(),buildings=new Map<string,string>(),units=new Map<string,string>(),buildingIds=new Set<string>();
      const ensureUnit=async(row:{community:string;address:string;building:string;unit:string})=>{
        let communityId=communities.get(row.community)||'';
        if(!communityId){
          const [found]=await tx.query('SELECT id FROM communities WHERE property_id=? AND name=?'+tx.lock,[a.property_id,row.community]);
          communityId=found?.id||id();
          if(!found){await tx.run('INSERT INTO communities (property_id,id,name,address) VALUES (?,?,?,?)',[a.property_id,communityId,row.community,row.address]);result.communities++;}
          communities.set(row.community,communityId);
        }
        const buildingKey=`${communityId}\u0000${row.building}`;let buildingId=buildings.get(buildingKey)||'';
        if(!buildingId){
          const [found]=await tx.query('SELECT id FROM buildings WHERE property_id=? AND community_id=? AND name=?'+tx.lock,[a.property_id,communityId,row.building]);
          buildingId=found?.id||id();
          if(!found){await tx.run('INSERT INTO buildings (property_id,id,community_id,name,unit_count) VALUES (?,?,?,?,0)',[a.property_id,buildingId,communityId,row.building]);result.buildings++;}
          buildings.set(buildingKey,buildingId);
        }
        buildingIds.add(buildingId);
        const unitKey=`${buildingId}\u0000${row.unit}`;let unitId=units.get(unitKey)||'';
        if(!unitId){
          const [found]=await tx.query('SELECT id FROM units WHERE property_id=? AND building_id=? AND name=?'+tx.lock,[a.property_id,buildingId,row.unit]);
          unitId=found?.id||id();
          if(!found){await tx.run('INSERT INTO units (property_id,id,building_id,name) VALUES (?,?,?,?)',[a.property_id,unitId,buildingId,row.unit]);result.units++;}
          units.set(unitKey,unitId);
        }
        return unitId;
      };
      const importedRooms=new Set<string>();
      const insertHouse=async(unitId:string,roomNo:string,areaHundredths:number,status:'normal'|'vacant'|'disabled',owners:{name:string;phone:string}[])=>{
        const roomKey=`${unitId}\u0000${roomNo}`;
        if(importedRooms.has(roomKey)){result.skipped++;return;}
        importedRooms.add(roomKey);
        const [existing]=await tx.query('SELECT id FROM houses WHERE property_id=? AND unit_id=? AND room_no=?'+tx.lock,[a.property_id,unitId,roomNo]);
        if(existing){result.skipped++;return;}
        const houseId=id();
        await tx.run('INSERT INTO houses (property_id,id,unit_id,room_no,area_hundredths,status) VALUES (?,?,?,?,?,?)',[a.property_id,houseId,unitId,roomNo,areaHundredths,status]);
        await this.saveOwners(tx,a,houseId,owners);result.houses++;
      };
      for(const row of data.houses){const unitId=await ensureUnit(row);await insertHouse(unitId,row.roomNo,row.areaHundredths,row.status,row.owners);}
      const unitPositions=new Map<string,Map<string,number>>(),ruleTargets=[] as {row:RuleImportRow;unitId:string;buildingId:string}[];
      for(const row of data.rules){const unitId=await ensureUnit(row),[unit]=await tx.query('SELECT building_id FROM units WHERE property_id=? AND id=?',[a.property_id,unitId]);ruleTargets.push({row,unitId,buildingId:unit.building_id});}
      for(const {row,unitId,buildingId} of ruleTargets){
        let positions=unitPositions.get(buildingId);
        if(!positions){
          const units=await tx.query('SELECT id,name FROM units WHERE property_id=? AND building_id=?',[a.property_id,buildingId]);
          units.sort((left,right)=>String(left.name).localeCompare(String(right.name),'zh-CN',{numeric:true})||String(left.id).localeCompare(String(right.id)));
          positions=new Map(units.map((item,index)=>[item.id,index]));unitPositions.set(buildingId,positions);
        }
        const unitIndex=positions.get(unitId)||0;
        for(let floor=row.floorStart;floor<=row.floorEnd;floor++)for(let room=1;room<=row.homesPerFloor;room++){
          const apartment=room+unitIndex*row.homesPerFloor;
          if(apartment>10**row.digits-1)throw new BadRequestException('单元顺延后的户号位数超出设置，请增加户号位数或减少每单元户数');
          const roomNo=`${floor}${String(apartment).padStart(row.digits,'0')}`;
          await insertHouse(unitId,roomNo,row.areaHundredths,row.status,[]);
        }
      }
      if(units.size)for(const buildingId of buildingIds){
        await tx.run('UPDATE buildings SET unit_count=(SELECT COUNT(*) FROM units WHERE property_id=? AND building_id=?) WHERE property_id=? AND id=?',[a.property_id,buildingId,a.property_id,buildingId]);
      }
      await audit(tx,a,'inventory.import.xlsx',id(),null,{houseRows:data.houses.length,ruleRows:data.rules.length,...result});
      return result;
    });
  }
  async batchCreate(a: Actor,type: string,input: unknown) {
    allow(a,'inventory:write');
    if(type==='units'){
      const d=parse(z.object({buildingIds:keys,names,duplicatePolicy}).strict(),input);
      if(d.buildingIds.length*d.names.length>500)throw new BadRequestException('一次最多创建500个单元');
      return this.db.transaction(async tx=>{
        const result={created:0,skipped:0};
        for(const buildingId of [...d.buildingIds].sort()){
          await get(tx,'buildings',a.property_id,buildingId,true);
          for(const name of d.names){
            const existing=await tx.query('SELECT id FROM units WHERE property_id=? AND building_id=? AND name=?',[a.property_id,buildingId,name]);
            if(existing.length){if(d.duplicatePolicy==='error')throw new ConflictException(`单元「${name}」已存在，本批次未保存`);result.skipped++;continue;}
            await tx.run('INSERT INTO units (property_id,id,building_id,name) VALUES (?,?,?,?)',[a.property_id,id(),buildingId,name]);result.created++;
          }
          await tx.run('UPDATE buildings SET unit_count=(SELECT COUNT(*) FROM units WHERE property_id=? AND building_id=?) WHERE property_id=? AND id=?',[a.property_id,buildingId,a.property_id,buildingId]);
        }
        await audit(tx,a,'inventory.batch.units',id(),null,{...d,result});return result;
      });
    }
    if(type==='houses'){
      const d=parse(z.object({unitIds:houseUnitKeys,rules:roomRules,duplicatePolicy}).strict(),input);
      return this.db.transaction(async tx=>{
        for(const unitId of [...d.unitIds].sort())await get(tx,'units',a.property_id,unitId,true);
        const result=await this.createRooms(tx,a,d.unitIds,d.rules,d.duplicatePolicy);
        await audit(tx,a,'inventory.batch.houses',id(),null,{...d,result});return result;
      });
    }
    throw new BadRequestException('不支持的批量档案类型');
  }
  async batchUpdateHouses(a: Actor,input: unknown) {
    allow(a,'inventory:write');
    const d=parse(z.object({houseIds:keys,areaHundredths:area.optional(),status:houseStatus.optional()}).strict().refine(d=>d.areaHundredths!==undefined||d.status!==undefined,'请选择要设置的字段'),input);
    return this.db.transaction(async tx=>{
      for(const key of [...d.houseIds].sort()){
        const before=await get(tx,'houses',a.property_id,key,true);
        const after={areaHundredths:d.areaHundredths??before.area_hundredths,status:d.status??before.status};
        await tx.run('UPDATE houses SET area_hundredths=?,status=? WHERE property_id=? AND id=?',[after.areaHundredths,after.status,a.property_id,key]);
        // 只更新选中的字段，业主绑定和历史账单快照不受批量设置影响。
        await audit(tx,a,'inventory.batch.update.house',key,before,after);
      }
      return {count:d.houseIds.length};
    });
  }
  private roomNumbers(r: z.infer<typeof roomRules>,unitIndex:number) {
    const unitRoomCount=r.mode==='custom'?0:r.homesPerFloor;
    const floorRoomCounts=new Map<number,number>();
    if(r.mode==='custom')for(const roomNo of r.roomNos!) {
      const match=roomNo.match(/^(\d+)/);
      if(!match)continue;
      const digits=match[1],suffixLength=digits.length>=4?3:2,floor=Number(digits.slice(0,-suffixLength))||1;
      floorRoomCounts.set(floor,(floorRoomCounts.get(floor)||0)+1);
    }
    return (r.mode==='custom'?r.roomNos!:Array.from({length:(r.floorEnd-r.floorStart+1)*unitRoomCount},(_,index)=>`${r.floorStart+Math.floor(index/unitRoomCount)}${String(index%unitRoomCount+1).padStart(r.digits,'0')}`)).map(roomNo=>{
      const match=roomNo.match(/^(\d+)(\D*)$/);
      if(!match)return roomNo;
      const digits=match[1],prefix=match[2],suffixLength=digits.length>=4?3:2,floor=Number(digits.slice(0,-suffixLength))||1;
      const offset=unitIndex*(r.mode==='custom'?floorRoomCounts.get(floor)||0:unitRoomCount);
      const roomDigits=digits.slice(-suffixLength),room=Number(roomDigits)+offset;
      if(room>10**roomDigits.length-1)throw new BadRequestException('单元顺延后的户号位数超出设置，请增加户号位数或减少每单元户数');
      return `${digits.slice(0,-suffixLength)}${String(room).padStart(roomDigits.length,'0')}${prefix}`;
    });
  }
  private async createRooms(tx: Sql,a: Actor,unitIds: string[],r: z.infer<typeof roomRules>,policy: 'skip'|'error') {
    const result={houses:0,skipped:0};
    const unitRows=await tx.query(`SELECT id,building_id,name FROM units WHERE property_id=? AND id IN (${unitIds.map(()=>'?').join(',')})`,[a.property_id,...unitIds]);
    const byBuilding=new Map<string,Row[]>();
    for(const unit of unitRows)byBuilding.set(unit.building_id,[...(byBuilding.get(unit.building_id)||[]),unit]);
    for(const [buildingId,selected] of byBuilding){
      const allUnits=await tx.query('SELECT id,name FROM units WHERE property_id=? AND building_id=?',[a.property_id,buildingId]);
      allUnits.sort((left,right)=>String(left.name).localeCompare(String(right.name),'zh-CN',{numeric:true})||String(left.id).localeCompare(String(right.id)));
      const position=new Map(allUnits.map((unit,index)=>[unit.id,index]));
      selected.sort((left,right)=>(position.get(left.id)??0)-(position.get(right.id)??0));
      for(const [unitIndex,unit] of selected.entries()){
      const unitId=unit.id;
      const existing=new Set((await tx.query('SELECT room_no FROM houses WHERE property_id=? AND unit_id=?',[a.property_id,unitId])).map(h=>h.room_no));
      const roomNos=this.roomNumbers(r,position.get(unitId)??unitIndex);
      for(const roomNo of roomNos){
        if(existing.has(roomNo)){if(policy==='error')throw new ConflictException(`房号「${roomNo}」已存在，本批次未保存`);result.skipped++;continue;}
        await tx.run('INSERT INTO houses (property_id,id,unit_id,room_no,area_hundredths,status) VALUES (?,?,?,?,?,?)',[a.property_id,id(),unitId,roomNo,r.areaHundredths,r.status]);result.houses++;
      }
      }
    }
    return result;
  }
  async deleteImpact(a: Actor,type: string,key: string) {
    allow(a,'inventory:write');
    const targets:Record<string,{table:string;children:string;name:string}>={
      communities:{table:'communities',children:'buildings',name:'小区'},
      buildings:{table:'buildings',children:'units',name:'楼栋'},
      units:{table:'units',children:'houses',name:'单元'},
      houses:{table:'houses',children:'bills',name:'房屋'}
    };
    const target=targets[type];
    if(!target)throw new BadRequestException('不支持删除该档案');
    const before=await get(this.db,target.table,a.property_id,key);
    const [scopeWhere,scopeParams]=type==='communities'
      ?['c.id=?',[key]] as const
      :type==='buildings'?['b.id=?',[key]] as const
      :type==='units'?['u.id=?',[key]] as const
      :['h.id=?',[key]] as const;
    const [buildings,units,houses,business,bindings]=await Promise.all([
      type==='communities'?this.db.query('SELECT COUNT(*) AS count FROM buildings WHERE property_id=? AND community_id=?',[a.property_id,key]):type==='buildings'?[{count:0}]:[{count:0}],
      type==='communities'?this.db.query('SELECT COUNT(*) AS count FROM units u JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id WHERE u.property_id=? AND b.community_id=?',[a.property_id,key]):type==='buildings'?this.db.query('SELECT COUNT(*) AS count FROM units WHERE property_id=? AND building_id=?',[a.property_id,key]):[{count:0}],
      type==='houses'?[{count:0}]:this.db.query(`SELECT COUNT(*) AS count FROM houses h JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id JOIN communities c ON c.property_id=b.property_id AND c.id=b.community_id WHERE h.property_id=? AND ${scopeWhere}`,[a.property_id,...scopeParams]),
      type==='units'
        ?this.db.query('SELECT COUNT(*) AS bills,COALESCE(SUM(b.amount_cents),0) AS billed,COALESCE(SUM(b.paid_cents),0) AS paid,COALESCE(SUM(b.refunded_cents),0) AS refunded FROM bills b JOIN houses h ON h.property_id=b.property_id AND h.id=b.house_id WHERE b.property_id=? AND h.unit_id=?',[a.property_id,key])
        :type==='houses'
          ?this.db.query('SELECT COUNT(*) AS bills,COALESCE(SUM(b.amount_cents),0) AS billed,COALESCE(SUM(b.paid_cents),0) AS paid,COALESCE(SUM(b.refunded_cents),0) AS refunded FROM bills b WHERE b.property_id=? AND b.house_id=?',[a.property_id,key])
          :this.db.query(`SELECT COUNT(*) AS bills,COALESCE(SUM(x.amount_cents),0) AS billed,COALESCE(SUM(x.paid_cents),0) AS paid,COALESCE(SUM(x.refunded_cents),0) AS refunded FROM bills x JOIN houses h ON h.property_id=x.property_id AND h.id=x.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id JOIN communities c ON c.property_id=b.property_id AND c.id=b.community_id WHERE x.property_id=? AND ${scopeWhere}`,[a.property_id,...scopeParams]),
      type==='houses'?this.db.query('SELECT COUNT(*) AS count FROM residence_bindings WHERE property_id=? AND house_id=?',[a.property_id,key])
        :type==='units'?this.db.query('SELECT COUNT(*) AS count FROM residence_bindings rb JOIN houses h ON h.property_id=rb.property_id AND h.id=rb.house_id WHERE rb.property_id=? AND h.unit_id=?',[a.property_id,key])
          :this.db.query(`SELECT COUNT(*) AS count FROM residence_bindings rb JOIN houses h ON h.property_id=rb.property_id AND h.id=rb.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings b ON b.property_id=u.property_id AND b.id=u.building_id JOIN communities c ON c.property_id=b.property_id AND c.id=b.community_id WHERE rb.property_id=? AND ${scopeWhere}`,[a.property_id,...scopeParams])
    ]);
    const count=(rows:Array<{count?:number|string}>)=>Number(rows[0]?.count||0);
    const billStats=business[0]||{};
    const childCount=Number(buildings[0]?.count||0)+Number(units[0]?.count||0)+Number(houses[0]?.count||0);
    const houseCount=Number(houses[0]?.count||0);
    const billCount=Number(billStats.bills||0);
    const bindingCount=Number(bindings[0]?.count||0);
    const result={id:key,type,name:before.name||before.room_no||target.name,buildings:count(buildings),units:count(units),houses:houseCount,bills:billCount,bindings:bindingCount,billedCents:Number(billStats.billed||0),paidCents:Number(billStats.paid||0),refundedCents:Number(billStats.refunded||0),canDelete:billCount===0,canCascadeEmpty:['communities','buildings'].includes(type)&&childCount>0&&billCount===0};
    return {...result,recommendation:billCount?'存在历史账单，当前档案及其下级档案均不能删除。':childCount||bindingCount?'没有历史账单，可以删除当前档案及其下级结构；房屋和住宅认证记录也会一并清除。':'没有历史账单或下级档案，可以删除。'};
  }
  async removeEmptyTree(a: Actor,type: string,key: string) {
    allow(a,'inventory:write');
    if(!['communities','buildings'].includes(type))throw new BadRequestException('仅小区或楼栋可批量清理空下级档案');
    const result=await this.remove(a,type,key);
    return {id:key,buildings:result.buildings,units:result.units};
  }
  async remove(a: Actor, type: string, key: string) {
    allow(a,'inventory:write');
    const targets:Record<string,{table:string}>={communities:{table:'communities'},buildings:{table:'buildings'},units:{table:'units'},houses:{table:'houses'},fees:{table:'fee_items'}};
    const target=Object.hasOwn(targets,type)?targets[type]:undefined;
    if(!target) throw new BadRequestException('不支持的档案类型');
    return this.db.transaction(async tx=>{
      const before=await get(tx,target.table,a.property_id,key,true);
      let auditBefore=before;
      if(type==='fees'){
        const bills=await tx.query('SELECT id FROM bills WHERE property_id=? AND fee_item_id=?'+tx.lock,[a.property_id,key]);
        if(bills.length)throw new ConflictException('收费项目已有历史账单，不能删除');
        await tx.run('DELETE FROM community_fee_settings WHERE property_id=? AND fee_item_id=?',[a.property_id,key]);
        await tx.run('DELETE FROM fee_items WHERE property_id=? AND id=?',[a.property_id,key]);
        await audit(tx,a,'inventory.delete.fees',key,before,null);
        return {id:key,buildings:0,units:0,houses:0};
      }

      const buildings=type==='communities'?await tx.query('SELECT * FROM buildings WHERE property_id=? AND community_id=? ORDER BY id'+tx.lock,[a.property_id,key]):type==='buildings'?[before]:[];
      const buildingIds=type==='units'?[before.building_id]:type==='houses'?[]:buildings.map((building:Row)=>building.id);
      const units=type==='units'?[before]:buildingIds.length?await tx.query(`SELECT * FROM units WHERE property_id=? AND building_id IN (${buildingIds.map(()=>'?').join(',')}) ORDER BY id${tx.lock}`,[a.property_id,...buildingIds]):[];
      const unitIds=type==='houses'?[]:units.map((unit:Row)=>unit.id);
      const houses=type==='houses'?[before]:unitIds.length?await tx.query(`SELECT * FROM houses WHERE property_id=? AND unit_id IN (${unitIds.map(()=>'?').join(',')}) ORDER BY id${tx.lock}`,[a.property_id,...unitIds]):[];
      const houseIds=houses.map((house:Row)=>house.id);
      const bills=houseIds.length?await tx.query(`SELECT id FROM bills WHERE property_id=? AND house_id IN (${houseIds.map(()=>'?').join(',')})${tx.lock}`,[a.property_id,...houseIds]):[];
      if(bills.length)throw new ConflictException('当前档案下存在历史账单，未删除任何档案或住宅认证记录');

      for(const house of houses){
        const [owners,bindings]=await Promise.all([
          tx.query('SELECT * FROM house_owners WHERE property_id=? AND house_id=?',[a.property_id,house.id]),
          tx.query('SELECT * FROM residence_bindings WHERE property_id=? AND house_id=?',[a.property_id,house.id])
        ]);
        await tx.run('DELETE FROM residence_bindings WHERE property_id=? AND house_id=?',[a.property_id,house.id]);
        await tx.run('DELETE FROM house_owners WHERE property_id=? AND house_id=?',[a.property_id,house.id]);
        await tx.run('DELETE FROM houses WHERE property_id=? AND id=?',[a.property_id,house.id]);
        if(type==='houses')auditBefore={...house,owners,bindings};
        else await audit(tx,a,'inventory.delete.houses',house.id,{...house,owners,bindings},null);
      }
      for(const unit of units){
        await tx.run('DELETE FROM units WHERE property_id=? AND id=?',[a.property_id,unit.id]);
        await tx.run('UPDATE buildings SET unit_count=unit_count-1 WHERE property_id=? AND id=?',[a.property_id,unit.building_id]);
        await audit(tx,a,'inventory.delete.units',unit.id,unit,null);
      }
      for(const building of buildings){await tx.run('DELETE FROM buildings WHERE property_id=? AND id=?',[a.property_id,building.id]);await audit(tx,a,'inventory.delete.buildings',building.id,building,null);}
      if(type==='communities')await tx.run('DELETE FROM community_fee_settings WHERE property_id=? AND community_id=?',[a.property_id,key]);
      await tx.run(`DELETE FROM ${target.table} WHERE property_id=? AND id=?`,[a.property_id,key]);
      await audit(tx,a,`inventory.delete.${type}`,key,auditBefore,null);
      return {id:key,buildings:buildings.length,units:units.length,houses:houses.length};
    });
  }
  private async saveOwners(tx: Sql,a: Actor,house: string,owners: {name:string;phone:string}[]) {
    if(new Set(owners.map(x=>x.phone)).size!==owners.length) throw new BadRequestException('业主手机号不能重复');
    for(const o of owners) await tx.run('INSERT INTO house_owners (property_id,id,house_id,name,phone) VALUES (?,?,?,?,?)',[a.property_id,id(),house,o.name,o.phone]);
  }
}
