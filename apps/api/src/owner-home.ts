import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Db,Row } from './db';
import { Actor,owner } from './common';

export function reminderLevel(dueDate:string,today:string) {
  const days=Math.round((Date.parse(`${dueDate}T00:00:00Z`)-Date.parse(`${today}T00:00:00Z`))/86400000);
  return {level:days<0?'overdue':days<=7?'due_soon':'unpaid',days_until_due:days};
}
export function shanghaiDate(time=new Date()) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(time);
}

@Injectable()
export class OwnerHome {
  constructor(@Inject(Db)private db:Db){}
  private check(a:Actor){owner(a);if(!a.resident_session||!a.identity_id)throw new ForbiddenException('请使用业主授权身份查看');}
  async overview(a:Actor) {
    this.check(a);
    const tenants=await this.db.query('SELECT property_id,name FROM properties WHERE property_id=id AND property_id<>? AND enabled=1',['platform']);
    const reminders:Row[]=[],orders:Row[]=[];
    const today=shanghaiDate();
    for(const tenant of tenants) {
      const property=tenant.property_id;
      // 提醒只来自本人已通过的关联，停用房屋、账号和作废账单均排除。
      const bills=await this.db.query("SELECT b.id AS bill_id,b.house_id,b.period,b.due_date,b.amount_cents+b.late_fee_cents-b.paid_cents AS outstanding_cents,f.name AS fee_name,r.id AS residence_id,c.name AS community_name,bd.name AS building_name,u.name AS unit_name,h.room_no FROM bills b JOIN houses h ON h.property_id=b.property_id AND h.id=b.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings bd ON bd.property_id=u.property_id AND bd.id=u.building_id JOIN communities c ON c.property_id=bd.property_id AND c.id=bd.community_id JOIN fee_items f ON f.property_id=b.property_id AND f.id=b.fee_item_id JOIN residence_bindings r ON r.property_id=b.property_id AND r.house_id=b.house_id JOIN users usr ON usr.property_id=r.property_id AND usr.id=r.user_id WHERE b.property_id=? AND r.identity_id=? AND r.status='approved' AND usr.enabled=1 AND h.status<>'disabled' AND b.deleted_at IS NULL AND b.amount_cents+b.late_fee_cents>b.paid_cents",[property,a.identity_id]);
      reminders.push(...bills.map(b=>({...b,property_id:property,property_name:tenant.name,...reminderLevel(b.due_date,today)})));
      // 已付订单按原支付人查询，不要求先选住宅，也不展示同房屋其他人的交易。
      // 已支付后认证被退回审核，仍可查看本人订单，但不会继续暴露房屋待缴账单。
      const paid=await this.db.query("SELECT p.id,p.channel,p.amount_cents,p.status,p.created_at,p.paid_at,p.provider_trade_no,COALESCE((SELECT SUM(rf.amount_cents) FROM refunds rf WHERE rf.property_id=p.property_id AND rf.payment_id=p.id AND rf.status='success'),0) AS refunded_cents FROM payments p JOIN users usr ON usr.property_id=p.property_id AND usr.id=p.user_id WHERE p.property_id=? AND p.status='paid' AND usr.enabled=1 AND EXISTS (SELECT 1 FROM residence_bindings rb WHERE rb.property_id=p.property_id AND rb.user_id=p.user_id AND rb.identity_id=?) ORDER BY p.paid_at DESC,p.id",[property,a.identity_id]);
      for(const p of paid) {
        const items=await this.db.query('SELECT pi.bill_id,pi.amount_cents,b.house_id,b.period,f.name AS fee_name,h.room_no,c.name AS community_name,bd.name AS building_name,u.name AS unit_name FROM payment_items pi JOIN bills b ON b.property_id=pi.property_id AND b.id=pi.bill_id JOIN fee_items f ON f.property_id=b.property_id AND f.id=b.fee_item_id JOIN houses h ON h.property_id=b.property_id AND h.id=b.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings bd ON bd.property_id=u.property_id AND bd.id=u.building_id JOIN communities c ON c.property_id=bd.property_id AND c.id=bd.community_id WHERE pi.property_id=? AND pi.payment_id=? ORDER BY pi.bill_id',[property,p.id]);
        orders.push({...p,property_id:property,property_name:tenant.name,net_paid_cents:Number(p.amount_cents)-Number(p.refunded_cents),items});
      }
    }
    reminders.sort((a,b)=>a.due_date.localeCompare(b.due_date)||a.bill_id.localeCompare(b.bill_id));
    orders.sort((a,b)=>(b.paid_at||'').localeCompare(a.paid_at||'')||a.id.localeCompare(b.id));
    const summary={bill_count:reminders.length,outstanding_cents:reminders.reduce((s,r)=>s+Number(r.outstanding_cents),0),overdue_count:reminders.filter(r=>r.level==='overdue').length,due_soon_count:reminders.filter(r=>r.level==='due_soon').length,paid_order_count:orders.length};
    return {today,summary,reminders,orders};
  }
}
