import { Inject, Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Db } from './db';
import { Actor, allow } from './common';
import { billPaymentMethods } from './cash-receipts';
@Injectable()
export class Reports {
  constructor(@Inject(Db) private db: Db) {}
  async dashboard(a: Actor) {
    allow(a,'dashboard:read');
    const [money]=await this.db.query('SELECT COUNT(*) AS bill_count,COALESCE(SUM(amount_cents+late_fee_cents),0) AS receivable_cents,COALESCE(SUM(paid_cents),0) AS paid_cents,COALESCE(SUM(refunded_cents),0) AS refunded_cents FROM bills WHERE property_id=? AND deleted_at IS NULL',[a.property_id]);
    const [house]=await this.db.query('SELECT COUNT(*) AS house_count FROM houses WHERE property_id=?',[a.property_id]);
    const [refund]=await this.db.query('SELECT COUNT(*) AS pending_refunds FROM refunds WHERE property_id=? AND status=?',[a.property_id,'pending']);
    return {...money,...house,...refund,outstanding_cents:Number(money.receivable_cents)-Number(money.paid_cents)};
  }
  async summary(a: Actor) {
    allow(a,'report:read');
    return this.db.query('SELECT c.id AS community_id,c.name AS community_name,bd.id AS building_id,bd.name AS building_name,COUNT(b.id) AS bill_count,COALESCE(SUM(b.amount_cents+b.late_fee_cents),0) AS receivable_cents,COALESCE(SUM(b.paid_cents),0) AS paid_cents,COALESCE(SUM(b.refunded_cents),0) AS refunded_cents,COALESCE(SUM(b.amount_cents+b.late_fee_cents-b.paid_cents),0) AS outstanding_cents FROM communities c LEFT JOIN buildings bd ON bd.property_id=c.property_id AND bd.community_id=c.id LEFT JOIN units u ON u.property_id=bd.property_id AND u.building_id=bd.id LEFT JOIN houses h ON h.property_id=u.property_id AND h.unit_id=u.id LEFT JOIN bills b ON b.property_id=h.property_id AND b.house_id=h.id AND b.deleted_at IS NULL WHERE c.property_id=? GROUP BY c.id,c.name,bd.id,bd.name ORDER BY c.name,bd.name',[a.property_id]);
  }
  async audit(a: Actor) {
    allow(a,'audit:read');
    return this.db.query('SELECT * FROM audit_logs WHERE property_id=? ORDER BY created_at DESC LIMIT 500',[a.property_id]);
  }
  async export(a: Actor,kind: string) {
    allow(a,'report:read');
    const workbook=new ExcelJS.Workbook(); workbook.creator='物业收费平台';
    const sheet=workbook.addWorksheet(kind==='paid'?'已缴费':kind==='refunds'?'退费记录':'欠费清单');
    let rows;
    if(kind==='refunds') {
      rows=await this.db.query('SELECT id,payment_id,bill_id,amount_cents,reason,status,created_at FROM refunds WHERE property_id=? ORDER BY created_at DESC',[a.property_id]);
      sheet.columns=[{header:'退费单号',key:'id',width:40},{header:'支付单号',key:'payment_id',width:40},{header:'账单号',key:'bill_id',width:40},{header:'退费金额（元）',key:'amount',width:20},{header:'原因',key:'reason',width:30},{header:'状态',key:'status',width:16},{header:'申请时间',key:'created_at',width:28}];
      rows=rows.map(r=>({...r,amount:r.amount_cents/100}));
    } else {
      rows=await this.db.query(`SELECT b.id,c.name AS community,h.room_no,f.name AS fee,b.period,b.amount_cents+b.late_fee_cents AS total,b.paid_cents,b.amount_cents+b.late_fee_cents-b.paid_cents AS outstanding FROM bills b JOIN houses h ON h.property_id=b.property_id AND h.id=b.house_id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings bd ON bd.property_id=u.property_id AND bd.id=u.building_id JOIN communities c ON c.property_id=bd.property_id AND c.id=bd.community_id JOIN fee_items f ON f.property_id=b.property_id AND f.id=b.fee_item_id WHERE b.property_id=? AND b.deleted_at IS NULL AND ${kind==='paid'?'b.paid_cents>0':'b.amount_cents+b.late_fee_cents>b.paid_cents'} ORDER BY c.name,h.room_no`,[a.property_id]);
      sheet.columns=[{header:'账单号',key:'id',width:40},{header:'小区',key:'community',width:22},{header:'房号',key:'room_no',width:14},{header:'项目',key:'fee',width:20},{header:'周期',key:'period',width:16},{header:'应收（元）',key:'total',width:18},{header:'实缴（元）',key:'paid_cents',width:18},{header:'欠费（元）',key:'outstanding',width:18}];
      const methods=await billPaymentMethods(this.db,a.property_id,rows.map(r=>r.id));
      const labels:Record<string,string>={cash:'现金',wechat:'微信支付',alipay:'支付宝'};
      sheet.columns=[...sheet.columns.map(c=>({header:c.header,key:c.key,width:c.width})),{header:'缴费方式（历史收款）',key:'payment_methods',width:26}];
      rows=rows.map(r=>({...r,total:r.total/100,paid_cents:r.paid_cents/100,outstanding:r.outstanding/100,payment_methods:[...(methods.get(r.id)||[])].sort().map(m=>labels[m]||m).join('、')||'未收款'}));
    }
    for(const r of rows) sheet.addRow(r);
    sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
    sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF176B58'}};
    sheet.views=[{state:'frozen',ySplit:1}];
    return workbook.xlsx.writeBuffer();
  }
}
