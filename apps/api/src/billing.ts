import { Inject, Injectable, BadRequestException, ConflictException } from '@nestjs/common';
import { z } from 'zod';
import { Db } from './db';
import { Actor, allow, audit, get, id, now, owns, parse, str } from './common';
import { billPaymentMethods } from './cash-receipts';

export function calculateAmount(area: number, price: number, basis: string) {
  const amount = basis === 'area' ? Math.floor((area*price+50)/100) : price;
  if (!Number.isSafeInteger(area*price) || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000) throw new BadRequestException('账单金额超出范围');
  return amount;
}
@Injectable()
export class Billing {
  constructor(@Inject(Db) private db: Db) {}
  async list(a: Actor,houseId?:string) {
    if (a.kind !== 'owner') allow(a,'billing:read');
    if(a.resident_session)throw new BadRequestException('请先选择住宅，再查看账单');
    const params: string[] = [a.property_id];
    let filter = a.kind !== 'owner' ? '' : a.identity_id
      ? " AND EXISTS (SELECT 1 FROM residence_bindings rb WHERE rb.property_id=b.property_id AND rb.house_id=b.house_id AND rb.identity_id=? AND rb.user_id=? AND rb.status='approved')"
      : ' AND EXISTS (SELECT 1 FROM house_owners ho WHERE ho.property_id=b.property_id AND ho.house_id=b.house_id AND ho.phone=?)';
    if(a.kind==='owner')params.push(...(a.identity_id?[a.identity_id,a.id]:[a.phone]));
    const selectedHouse=houseId||a.residence_house_id;
    if(selectedHouse){if(a.kind==='owner')await owns(this.db,a,selectedHouse);filter+=' AND b.house_id=?';params.push(selectedHouse);}
    const rows=await this.db.query(`SELECT b.*,f.name AS fee_name,h.room_no,c.id AS community_id,c.name AS community_name,bd.id AS building_id,bd.name AS building_name,u.id AS unit_id,u.name AS unit_name,b.amount_cents+b.late_fee_cents-b.paid_cents AS outstanding_cents FROM bills b JOIN fee_items f ON f.property_id=b.property_id AND f.id=b.fee_item_id JOIN houses h ON h.property_id=b.property_id AND h.id=b.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings bd ON bd.property_id=u.property_id AND bd.id=u.building_id JOIN communities c ON c.property_id=bd.property_id AND c.id=bd.community_id WHERE b.property_id=? AND b.deleted_at IS NULL${filter} ORDER BY b.created_at DESC,b.id`,params);
    const methods=await billPaymentMethods(this.db,a.property_id,rows.map(r=>r.id));
    return rows.map(r=>({...r,payment_methods:[...(methods.get(r.id)||[])].sort()}));
  }
  async generate(a: Actor, input: unknown) {
    allow(a,'billing:write');
    const d = parse(z.object({feeItemId:str,houseIds:z.array(str).min(1).max(500),period:str,dueDate:z.iso.date()}).strict(),input);
    if(new Set(d.houseIds).size!==d.houseIds.length) throw new BadRequestException('房屋不能重复选择');
    return this.db.transaction(async tx => {
      const fee = await get(tx,'fee_items',a.property_id,d.feeItemId,true);
      const patterns: Record<string,RegExp> = {year:/^\d{4}$/,quarter:/^\d{4}Q[1-4]$/,month:/^\d{4}-(0[1-9]|1[0-2])$/};
      const ids: string[] = [];
      // 按固定顺序锁房屋，批量生成要么全部成功，要么全部回滚。
      for(const houseId of [...d.houseIds].sort()) {
        const h = await get(tx,'houses',a.property_id,houseId,true);
        if(h.status==='disabled') throw new BadRequestException('停用房屋不能生成账单');
        const unit=await get(tx,'units',a.property_id,h.unit_id),building=await get(tx,'buildings',a.property_id,unit.building_id);
        const [custom]=await tx.query('SELECT * FROM community_fee_settings WHERE property_id=? AND fee_item_id=? AND community_id=?',[a.property_id,fee.id,building.community_id]);
        const standard=custom||fee;
        if(!standard.enabled)throw new BadRequestException(`房号 ${h.room_no} 所在小区未启用此收费项目`);
        if(!patterns[standard.cycle].test(d.period))throw new BadRequestException('收费周期格式不匹配：年度 2026 / 季度 2026Q4 / 月度 2026-11');
        const duplicate = await tx.query('SELECT id FROM bills WHERE property_id=? AND house_id=? AND fee_item_id=? AND period=?',[a.property_id,houseId,fee.id,d.period]);
        if(duplicate.length) throw new ConflictException(`房号 ${h.room_no} 本周期账单已存在（含作废记录）`);
        const owners = await tx.query('SELECT name,phone FROM house_owners WHERE property_id=? AND house_id=?',[a.property_id,houseId]);
        const key = id(), amount=calculateAmount(h.area_hundredths,standard.unit_price_cents,standard.basis);
        const after={houseId,feeItemId:fee.id,period:d.period,amountCents:amount,areaHundredths:h.area_hundredths,unitPriceCents:standard.unit_price_cents,basis:standard.basis,cycle:standard.cycle,communityId:building.community_id,standardSource:custom?'custom':'unified',owners};
        await tx.run('INSERT INTO bills (property_id,id,house_id,fee_item_id,period,area_hundredths,unit_price_cents,owner_snapshot,amount_cents,status,due_date,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
          [a.property_id,key,houseId,fee.id,d.period,h.area_hundredths,standard.unit_price_cents,JSON.stringify(owners),amount,'unpaid',d.dueDate,now()]);
        await audit(tx,a,'bill.create',key,null,after); ids.push(key);
      }
      return {ids,count:ids.length};
    });
  }
  async void(a: Actor, key: string, input: unknown) {
    allow(a,'billing:write'); const d=parse(z.object({reason:z.string().trim().min(2).max(500)}).strict(),input);
    return this.db.transaction(async tx => {
      const b=await get(tx,'bills',a.property_id,key,true);
      if(b.deleted_at || b.paid_cents>0 || b.refunded_cents>0) throw new BadRequestException('仅无收退款记录的账单可作废');
      const reservations=await tx.query('SELECT pi.id FROM payment_items pi JOIN payments p ON p.property_id=pi.property_id AND p.id=pi.payment_id WHERE pi.property_id=? AND pi.bill_id=? AND p.status=?',[a.property_id,key,'pending']);
      if(reservations.length) throw new ConflictException('存在未关闭支付单，请先关闭支付');
      const deleted=now();
      await tx.run('UPDATE bills SET status=?,deleted_at=? WHERE property_id=? AND id=?',['void',deleted,a.property_id,key]);
      await audit(tx,a,'bill.void',key,b,{status:'void',deleted_at:deleted,reason:d.reason}); return {id:key};
    });
  }
}
