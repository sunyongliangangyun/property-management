import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Db,Sql } from './db';
import { Actor,allow,audit,billStatus,cents,get,id,now,parse } from './common';

export async function billPaymentMethods(db:Sql,property:string,ids:string[]) {
  const methods=new Map<string,Set<string>>();
  if(!ids.length)return methods;
  const placeholders=ids.map(()=>'?').join(',');
  const online=await db.query(`SELECT DISTINCT pi.bill_id,p.channel AS method FROM payment_items pi JOIN payments p ON p.property_id=pi.property_id AND p.id=pi.payment_id WHERE pi.property_id=? AND pi.bill_id IN (${placeholders}) AND p.status='paid'`,[property,...ids]);
  const cash=await db.query(`SELECT DISTINCT bill_id,method FROM cash_receipts WHERE property_id=? AND bill_id IN (${placeholders})`,[property,...ids]);
  for(const r of [...online,...cash]){if(!methods.has(r.bill_id))methods.set(r.bill_id,new Set());methods.get(r.bill_id)!.add(r.method);}
  return methods;
}

@Injectable()
export class CashReceipts {
  constructor(@Inject(Db)private db:Db){}
  async receive(a:Actor,billId:string,input:unknown) {
    allow(a,'billing:write');
    const d=parse(z.object({method:z.literal('cash'),settlement:z.enum(['full','partial']),amountCents:cents,note:z.string().trim().min(2).max(500),idempotencyKey:z.string().min(8).max(100)}).strict(),input);
    return this.db.transaction(async tx=>{
      // 先锁经办人及账单，保证幂等重试、并发现金收款与在线下单不会重复占款。
      await get(tx,'users',a.property_id,a.id,true);
      const [existing]=await tx.query('SELECT * FROM cash_receipts WHERE property_id=? AND collector_id=? AND idempotency_key=?',[a.property_id,a.id,d.idempotencyKey]);
      if(existing) {
        if(existing.bill_id!==billId||existing.amount_cents!==d.amountCents||existing.settlement!==d.settlement||existing.note!==d.note)throw new ConflictException('同一幂等键不能用于不同收款登记');
        return {id:existing.id,billId,duplicate:true};
      }
      const before=await get(tx,'bills',a.property_id,billId,true);
      if(before.deleted_at||before.status==='void')throw new BadRequestException('作废账单不能登记收款');
      const due=before.amount_cents+before.late_fee_cents-before.paid_cents;
      if(due<=0)throw new ConflictException('账单已缴清，请勿重复收款');
      if(d.amountCents>due)throw new BadRequestException('现金收款金额不能超过待缴金额');
      if(d.settlement==='full'&&d.amountCents!==due)throw new BadRequestException('全部缴清的登记金额必须等于待缴金额');
      if(d.settlement==='partial'&&d.amountCents>=due)throw new BadRequestException('部分缴费金额须小于待缴金额，请选择全部缴清');
      const pending=await tx.query(`SELECT p.id FROM payment_items pi JOIN payments p ON p.property_id=pi.property_id AND p.id=pi.payment_id WHERE pi.property_id=? AND pi.bill_id=? AND p.status='pending'${tx.lock}`,[a.property_id,billId]);
      if(pending.length)throw new ConflictException('该账单有待支付的在线订单，请关闭订单后再登记现金');
      const paid=before.paid_cents+d.amountCents,status=billStatus(before.amount_cents+before.late_fee_cents,paid,before.refunded_cents),key=id(),time=now();
      await tx.run('INSERT INTO cash_receipts (property_id,id,bill_id,collector_id,idempotency_key,method,settlement,amount_cents,note,paid_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[a.property_id,key,billId,a.id,d.idempotencyKey,'cash',d.settlement,d.amountCents,d.note,time]);
      await tx.run('UPDATE bills SET paid_cents=?,status=? WHERE property_id=? AND id=?',[paid,status,a.property_id,billId]);
      await audit(tx,a,'bill.cash.receive',billId,{paid_cents:before.paid_cents,status:before.status},{paid_cents:paid,status,receiptId:key,amount_cents:d.amountCents,method:'cash',note:d.note,collector_id:a.id,paid_at:time});
      return {id:key,billId,status,paid_cents:paid,outstanding_cents:due-d.amountCents};
    });
  }
}
