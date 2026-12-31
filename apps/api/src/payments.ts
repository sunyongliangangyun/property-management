import { Inject, Injectable, BadRequestException, ConflictException, ForbiddenException, NotImplementedException } from '@nestjs/common';
import { z } from 'zod';
import { Db, Sql } from './db';
import { Actor, allow, audit, billStatus, cents, get, id, now, owner, owns, parse, str } from './common';

@Injectable()
export class Payments {
  constructor(@Inject(Db) private db: Db) {}
  private demo() {
    if(process.env.DEMO_MODE!=='true' || process.env.NODE_ENV==='production') throw new NotImplementedException('真实支付尚未接入：需要商户密钥、验签、查单及对账联调');
  }
  async list(a: Actor) {
    if(a.kind!=='owner') allow(a,'payment:read');
    if(a.resident_session)throw new BadRequestException('请先选择住宅');
    const args=[a.property_id,...(a.kind==='owner'?[a.id]:[]),...(a.residence_house_id?[a.residence_house_id]:[])];
    const rows=await this.db.query(`SELECT p.* FROM payments p WHERE p.property_id=?${a.kind==='owner'?' AND p.user_id=?':''}${a.residence_house_id?' AND EXISTS (SELECT 1 FROM payment_items pi JOIN bills b ON b.property_id=pi.property_id AND b.id=pi.bill_id WHERE pi.property_id=p.property_id AND pi.payment_id=p.id AND b.house_id=?)':''} ORDER BY p.created_at DESC`,args);
    if(a.kind==='owner')return rows;
    const cash=await this.db.query("SELECT r.id,r.bill_id,r.collector_id,r.amount_cents,r.note,r.paid_at,r.paid_at AS created_at,'paid' AS status,'cash' AS channel,'cash' AS source,'' AS merchant_no,u.name AS collector_name FROM cash_receipts r JOIN users u ON u.property_id=r.property_id AND u.id=r.collector_id WHERE r.property_id=? ORDER BY r.paid_at DESC",[a.property_id]);
    return [...rows,...cash].sort((a,b)=>b.created_at.localeCompare(a.created_at));
  }
  private async checkPaymentResidence(tx:Sql,a:Actor,key:string) {
    if(a.resident_session)throw new BadRequestException('请先选择住宅');
    if(!a.residence_house_id)return;
    const items=await tx.query('SELECT b.house_id FROM payment_items pi JOIN bills b ON b.property_id=pi.property_id AND b.id=pi.bill_id WHERE pi.property_id=? AND pi.payment_id=?',[a.property_id,key]);
    if(!items.length||items.some(i=>i.house_id!==a.residence_house_id))throw new ForbiddenException('支付单不属于当前住宅');
    await owns(tx,a,a.residence_house_id);
  }
  async create(a: Actor,input: unknown) {
    owner(a); this.demo();
    if(a.resident_session)throw new BadRequestException('请先选择住宅');
    const d=parse(z.object({billIds:z.array(str).min(1).max(100),channel:z.enum(['wechat','alipay']),idempotencyKey:z.string().min(8).max(100)}).strict(),input);
    if(new Set(d.billIds).size!==d.billIds.length) throw new BadRequestException('账单不能重复');
    return this.db.transaction(async tx=>{
      // 用户行锁使同一业主的幂等键重试串行；不同业主仍需争用相同账单行锁。
      await get(tx,'users',a.property_id,a.id,true);
      const [existing]=await tx.query('SELECT * FROM payments WHERE property_id=? AND user_id=? AND idempotency_key=?',[a.property_id,a.id,d.idempotencyKey]);
      if(existing) {
        await this.checkPaymentResidence(tx,a,existing.id);
        const items=await tx.query('SELECT bill_id FROM payment_items WHERE property_id=? AND payment_id=?',[a.property_id,existing.id]);
        if(existing.channel!==d.channel || JSON.stringify(items.map(i=>i.bill_id).sort())!==JSON.stringify([...d.billIds].sort())) throw new ConflictException('同一幂等键不能用于不同支付请求');
        return {...existing,demo:true};
      }
      const [account]=await tx.query('SELECT * FROM merchant_accounts WHERE property_id=? AND channel=?',[a.property_id,d.channel]);
      if(!account) throw new BadRequestException('本物业尚未配置该支付渠道');
      const items=[]; let total=0;
      for(const key of [...d.billIds].sort()) {
        const b=await get(tx,'bills',a.property_id,key,true); await owns(tx,a,b.house_id);
        if(b.deleted_at || b.status==='void' || b.amount_cents+b.late_fee_cents<=b.paid_cents) throw new BadRequestException('账单不可支付');
        // MySQL REPEATABLE READ 下必须用当前读，避免等待账单锁后仍读取旧快照。
        const pending=await tx.query(`SELECT p.id FROM payment_items i JOIN payments p ON p.property_id=i.property_id AND p.id=i.payment_id WHERE i.property_id=? AND i.bill_id=? AND p.status=?${tx.lock}`,[a.property_id,key,'pending']);
        // 即使本地时间已超时，也不能直接释放真实渠道订单；应先关闭渠道订单再释放。
        if(pending.length) throw new ConflictException('账单已有待支付订单，请继续支付或关闭该订单');
        const amount=b.amount_cents+b.late_fee_cents-b.paid_cents; total+=amount; items.push({bill:b.id,amount});
      }
      if(!Number.isSafeInteger(total) || total>1000000000) throw new BadRequestException('支付金额超出范围');
      const key=id(),time=now(),expires=new Date(Date.now()+15*60000).toISOString();
      await tx.run('INSERT INTO payments (property_id,id,user_id,idempotency_key,channel,merchant_no,amount_cents,status,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[a.property_id,key,a.id,d.idempotencyKey,d.channel,account.merchant_no,total,'pending',time,expires]);
      for(const i of items) await tx.run('INSERT INTO payment_items (property_id,id,payment_id,bill_id,amount_cents) VALUES (?,?,?,?,?)',[a.property_id,id(),key,i.bill,i.amount]);
      await audit(tx,a,'payment.create',key,null,{amount_cents:total,channel:d.channel,merchant_no:account.merchant_no,bills:d.billIds});
      return {id:key,status:'pending',amount_cents:total,channel:d.channel,merchant_no:account.merchant_no,expires_at:expires,demo:true};
    });
  }
  async complete(a: Actor,key: string,input: unknown) {
    owner(a); this.demo();
    const d=parse(z.object({amountCents:cents,merchantNo:str,tradeNo:str}).strict(),input);
    return this.db.transaction(async tx=>{
      const payment=await get(tx,'payments',a.property_id,key,true);
      if(payment.user_id!==a.id) throw new ForbiddenException();
      await this.checkPaymentResidence(tx,a,key);
      if(d.amountCents!==payment.amount_cents || d.merchantNo!==payment.merchant_no) throw new BadRequestException('支付金额或收款商户不匹配');
      if(payment.status==='paid') {
        if(payment.provider_trade_no!==d.tradeNo) throw new ConflictException('支付流水不匹配');
        return {id:key,status:'paid',duplicate:true};
      }
      if(payment.status!=='pending' || payment.expires_at<=now()) throw new ConflictException('支付单已关闭或超时，请关闭后重新发起');
      const items=await tx.query('SELECT * FROM payment_items WHERE property_id=? AND payment_id=? ORDER BY bill_id',[a.property_id,key]);
      for(const i of items) {
        const b=await get(tx,'bills',a.property_id,i.bill_id,true);
        if(b.deleted_at || b.paid_cents+i.amount_cents>b.amount_cents+b.late_fee_cents) throw new ConflictException('账单状态已变化');
        const paid=b.paid_cents+i.amount_cents;
        await tx.run('UPDATE bills SET paid_cents=?,status=? WHERE property_id=? AND id=?',[paid,billStatus(b.amount_cents+b.late_fee_cents,paid,b.refunded_cents),a.property_id,b.id]);
      }
      const paidAt=now();
      await tx.run('UPDATE payments SET status=?,provider_trade_no=?,paid_at=? WHERE property_id=? AND id=?',['paid',d.tradeNo,paidAt,a.property_id,key]);
      await audit(tx,a,'payment.demo.complete',key,{status:payment.status},{status:'paid',tradeNo:d.tradeNo,amountCents:d.amountCents}); return {id:key,status:'paid'};
    });
  }
  async close(a: Actor,key: string) {
    owner(a); this.demo();
    return this.db.transaction(async tx=>{
      const p=await get(tx,'payments',a.property_id,key,true);
      if(p.user_id!==a.id) throw new ForbiddenException();
      await this.checkPaymentResidence(tx,a,key);
      if(p.status==='paid') throw new ConflictException('已支付订单不能关闭');
      if(p.status==='closed') return {id:key,status:'closed'};
      await tx.run('UPDATE payments SET status=? WHERE property_id=? AND id=?',['closed',a.property_id,key]);
      await audit(tx,a,'payment.demo.close',key,{status:p.status},{status:'closed'}); return {id:key,status:'closed'};
    });
  }
  async refundList(a: Actor) {
    if(a.kind!=='owner') allow(a,'refund:read');
    if(a.resident_session)throw new BadRequestException('请先选择住宅');
    return this.db.query(`SELECT r.*,h.room_no,f.name AS fee_name,b.period FROM refunds r JOIN bills b ON b.property_id=r.property_id AND b.id=r.bill_id JOIN houses h ON h.property_id=b.property_id AND h.id=b.house_id JOIN fee_items f ON f.property_id=b.property_id AND f.id=b.fee_item_id WHERE r.property_id=?${a.kind==='owner'?' AND r.applicant_id=?':''}${a.residence_house_id?' AND b.house_id=?':''} ORDER BY r.created_at DESC`,[a.property_id,...(a.kind==='owner'?[a.id]:[]),...(a.residence_house_id?[a.residence_house_id]:[])]);
  }
  async requestRefund(a: Actor,input: unknown) {
    if(a.kind!=='owner') allow(a,'refund:apply');
    const d=parse(z.object({paymentId:str,billId:str,amountCents:cents,reason:z.string().trim().min(2).max(500)}).strict(),input);
    return this.db.transaction(async tx=>{
      const p=await get(tx,'payments',a.property_id,d.paymentId,true);
      if(p.status!=='paid') throw new BadRequestException('只能对已支付订单申请退费');
      // 业主必须同时拥有原支付单和当前房屋，不允许退款他人支付。
      const b=await get(tx,'bills',a.property_id,d.billId,true);
      if(a.kind==='owner') { if(p.user_id!==a.id) throw new ForbiddenException(); await owns(tx,a,b.house_id); }
      const [item]=await tx.query('SELECT * FROM payment_items WHERE property_id=? AND payment_id=? AND bill_id=?',[a.property_id,p.id,b.id]);
      if(!item) throw new BadRequestException('账单不属于该支付单');
      const [reserved]=await tx.query("SELECT COALESCE(SUM(amount_cents),0) AS amount FROM refunds WHERE property_id=? AND payment_id=? AND bill_id=? AND status IN ('pending','processing','success')",[a.property_id,p.id,b.id]);
      if(d.amountCents>item.amount_cents-Number(reserved.amount) || d.amountCents>b.paid_cents) throw new ConflictException('超出可退金额（含审核中和退款中的占用）');
      const key=id();
      await tx.run('INSERT INTO refunds (property_id,id,payment_id,bill_id,applicant_id,amount_cents,reason,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',[a.property_id,key,p.id,b.id,a.id,d.amountCents,d.reason,'pending',now()]);
      await audit(tx,a,'refund.apply',key,null,d); return {id:key,status:'pending'};
    });
  }
  async review(a: Actor,key: string,input: unknown) {
    allow(a,'refund:review');
    const d=parse(z.object({approve:z.boolean(),note:z.string().trim().min(2).max(500)}).strict(),input);
    if(d.approve) this.demo();
    return this.db.transaction(async tx=>{
      // 先统一锁原支付单，再锁退款/账单；与申请和完成退款保持相同锁顺序。
      const initial=await get(tx,'refunds',a.property_id,key);
      await get(tx,'payments',a.property_id,initial.payment_id,true);
      const r=await get(tx,'refunds',a.property_id,key,true);
      if(r.status!=='pending') throw new ConflictException('此申请已审核');
      const status=d.approve?'processing':'rejected';
      await tx.run('UPDATE refunds SET status=?,reviewer_id=?,review_note=? WHERE property_id=? AND id=?',[status,a.id,d.note,a.property_id,key]);
      await audit(tx,a,'refund.review',key,{status:r.status},{status,reviewer:a.id,note:d.note});
      // 审核通过不扣实缴；只有渠道确认退款成功后才回写。
      return {id:key,status,demo:process.env.DEMO_MODE==='true'};
    });
  }
  async finishRefund(a: Actor,key: string,input: unknown) {
    allow(a,'refund:review'); this.demo();
    const d=parse(z.object({success:z.boolean(),refundNo:str}).strict(),input);
    return this.db.transaction(async tx=>{
      const initial=await get(tx,'refunds',a.property_id,key);
      await get(tx,'payments',a.property_id,initial.payment_id,true);
      const r=await get(tx,'refunds',a.property_id,key,true);
      if(r.status==='success' && d.success) {
        if(r.provider_refund_no!==d.refundNo) throw new ConflictException('退款流水不匹配');
        return {id:key,status:'success',duplicate:true};
      }
      if(r.status!=='processing') throw new ConflictException('仅退款中可接收退款结果');
      const b=await get(tx,'bills',a.property_id,r.bill_id,true);
      if(d.success) {
        if(b.paid_cents<r.amount_cents) throw new ConflictException('账单可退余额不足');
        const paid=b.paid_cents-r.amount_cents,refunded=b.refunded_cents+r.amount_cents;
        await tx.run('UPDATE bills SET paid_cents=?,refunded_cents=?,status=? WHERE property_id=? AND id=?',[paid,refunded,billStatus(b.amount_cents+b.late_fee_cents,paid,refunded),a.property_id,b.id]);
      }
      const status=d.success?'success':'failed';
      await tx.run('UPDATE refunds SET status=?,provider_refund_no=?,completed_at=? WHERE property_id=? AND id=?',[status,d.refundNo,now(),a.property_id,key]);
      await audit(tx,a,'refund.demo.complete',key,{status:r.status,billPaidCents:b.paid_cents},{status,refundNo:d.refundNo,billPaidCents:d.success?b.paid_cents-r.amount_cents:b.paid_cents});
      return {id:key,status};
    });
  }
}
