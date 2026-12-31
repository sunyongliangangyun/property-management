import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import ExcelJS from 'exceljs';
import { DatabaseSync } from 'node:sqlite';
let service,folder,base,admin,other,viewer,owner,platform,firstReceipt;
async function api(path,token,method='GET',body,status=200){
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;
}
const login=(propertyId,username)=>api('/auth/login',null,'POST',{propertyId,username,password:'DemoPass123!'},201).then(r=>r.token);
const bill=id=>api('/bills',admin).then(rows=>rows.find(b=>b.id===id));
const cash=(id,amount,settlement='full',key=crypto.randomUUID(),note='现场现金收款')=>api(`/bills/${id}/cash-receipts`,admin,'POST',{method:'cash',amountCents:amount,settlement,idempotencyKey:key,note},201);
before(async()=>{
 folder=await mkdtemp(join(tmpdir(),'cash-test-'));
 const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
 base=`http://127.0.0.1:${port}/api`;
 service=spawn(process.execPath,['dist/main.js'],{env:{...process.env,PORT:String(port),NODE_ENV:'test',DEMO_MODE:'true',DATABASE_MODE:'sqlite',SQLITE_PATH:join(folder,'test.sqlite'),JWT_SECRET:'cash-receipt-test-secret-1234567890123456',REDIS_URL:''},stdio:['ignore','pipe','pipe']});
 let output='';service.stdout.on('data',c=>output+=c);service.stderr.on('data',c=>output+=c);
 let started=false;for(let i=0;i<200;i++){try{if((await fetch(base+'/health')).ok){started=true;break;}}catch{}if(service.exitCode!==null)throw new Error(output);await new Promise(r=>setTimeout(r,100));}assert.ok(started,output);
 [admin,other,viewer,owner,platform]=await Promise.all([login('demo-a','admin'),login('demo-b','admin'),login('demo-a','viewer'),login('demo-a','owner'),login('platform','admin')]);
});
after(async()=>{if(service?.exitCode===null)await new Promise(resolve=>{service.once('exit',resolve);service.kill();});await rm(folder,{recursive:true,force:true});});

test('现金收款仅物业账单编辑权限可登记，拒绝跨物业和伪造渠道/状态',async()=>{
 const body={method:'cash',amountCents:100,settlement:'partial',idempotencyKey:crypto.randomUUID(),note:'现金测试'};
 for(const token of [viewer,owner,platform])await api('/bills/demo-a-bill-1/cash-receipts',token,'POST',body,403);
 await api('/bills/demo-a-bill-1/cash-receipts',null,'POST',body,401);
 await api('/bills/demo-a-bill-1/cash-receipts',other,'POST',body,404);
 await api('/bills/demo-b-bill-1/cash-receipts',admin,'POST',body,404);
 for(const extra of [{method:'wechat'},{method:'alipay'},{property_id:'demo-b'},{status:'paid'}])await api('/bills/demo-a-bill-1/cash-receipts',admin,'POST',{...body,...extra},400);
 assert.equal((await bill('demo-a-bill-1')).paid_cents,0);
});
test('部分收现和全部缴清按实际金额回写，保留台账、经办人和前后审计',async()=>{
 firstReceipt=await cash('demo-a-bill-1',10000,'partial','first-cash-receipt');
 let b=await bill('demo-a-bill-1');assert.equal(b.status,'partial');assert.equal(b.paid_cents,10000);assert.equal(b.outstanding_cents,b.amount_cents-10000);assert.deepEqual(b.payment_methods,['cash']);
 const duplicate=await cash('demo-a-bill-1',10000,'partial','first-cash-receipt');assert.equal(duplicate.id,firstReceipt.id);assert.equal(duplicate.duplicate,true);
 await api('/bills/demo-a-bill-1/cash-receipts',admin,'POST',{method:'cash',amountCents:9999,settlement:'partial',idempotencyKey:'first-cash-receipt',note:'现场现金收款'},409);
 const final=await cash('demo-a-bill-1',b.outstanding_cents);assert.equal(final.status,'paid');
 b=await bill(b.id);assert.equal(b.paid_cents,b.amount_cents);assert.equal(b.outstanding_cents,0);assert.deepEqual(b.payment_methods,['cash']);
 const receipts=(await api('/payments',admin)).filter(p=>p.channel==='cash');assert.equal(receipts.length,2);assert.ok(receipts.every(r=>r.collector_id==='demo-a-admin'&&r.note==='现场现金收款'&&r.status==='paid'));
 const log=(await api('/audit',admin)).filter(l=>l.action==='bill.cash.receive');assert.equal(log.length,2);assert.equal(JSON.parse(log.find(l=>JSON.parse(l.after_json).receiptId===firstReceipt.id).before_json).paid_cents,0);
 assert.deepEqual(await api('/payments',owner),[]);assert.deepEqual(await api('/payments',other),[]);
});
test('金额、状态和账单有效性校验失败时不留下现金流水',async()=>{
 const b=await bill('demo-a-bill-2'),body={method:'cash',amountCents:100,settlement:'partial',idempotencyKey:'invalid-cash-key',note:'登记说明'};
 for(const change of [{amountCents:0},{amountCents:-1},{amountCents:1.5},{amountCents:b.outstanding_cents+1},{amountCents:100,settlement:'full'},{amountCents:b.outstanding_cents,settlement:'partial'},{note:' '},{settlement:'unpaid'}])await api(`/bills/${b.id}/cash-receipts`,admin,'POST',{...body,...change},400);
 await api('/bills/demo-a-bill-1/cash-receipts',admin,'POST',body,409);
 await api('/bills/demo-a-bill-4/void',admin,'POST',{reason:'测试作废'},201);
 await api('/bills/demo-a-bill-4/cash-receipts',admin,'POST',body,400);
 assert.equal((await bill(b.id)).paid_cents,0);assert.equal((await api('/payments',admin)).filter(p=>p.channel==='cash').length,2);
});
test('待支付订单锁定账单不能再收现金，现金和微信可分笔缴清并区分渠道',async()=>{
 const p=await api('/payments',owner,'POST',{billIds:['demo-a-bill-2'],channel:'wechat',idempotencyKey:'pending-online-cash'},201);
 const body={method:'cash',amountCents:100,settlement:'partial',idempotencyKey:'pending-cash-key',note:'现金部分缴费'};
 await api('/bills/demo-a-bill-2/cash-receipts',admin,'POST',body,409);assert.equal((await bill('demo-a-bill-2')).paid_cents,0);
 await api(`/payments/${p.id}/close`,owner,'POST',undefined,201);
 await api('/bills/demo-a-bill-2/cash-receipts',admin,'POST',body,201);
 const remaining=(await bill('demo-a-bill-2')).outstanding_cents;
 const online=await api('/payments',owner,'POST',{billIds:['demo-a-bill-2'],channel:'wechat',idempotencyKey:'after-cash-online'},201);assert.equal(online.amount_cents,remaining);
 await api(`/payments/${online.id}/demo-complete`,owner,'POST',{amountCents:remaining,merchantNo:online.merchant_no,tradeNo:'WECHAT-AFTER-CASH'},201);
 const b=await bill('demo-a-bill-2');assert.equal(b.status,'paid');assert.deepEqual(b.payment_methods,['cash','wechat']);assert.equal(b.paid_cents,b.amount_cents);
 // 已退微信部分只退原微信分摊，不影响现金收据，也不把现金伪装为原路退款。
 const refund=await api('/refunds',admin,'POST',{paymentId:online.id,billId:b.id,amountCents:100,reason:'退款核验'},201);
 await api(`/refunds/${refund.id}/review`,admin,'POST',{approve:true,note:'核对通过'},201);
 await api(`/refunds/${refund.id}/demo-complete`,admin,'POST',{success:true,refundNo:'CASH-MIX-REFUND'},201);
 const after=await bill(b.id);assert.equal(after.paid_cents,b.amount_cents-100);assert.deepEqual(after.payment_methods,['cash','wechat']);
 await api('/refunds',admin,'POST',{paymentId:firstReceipt.id,billId:'demo-a-bill-1',amountCents:100,reason:'现金不能原路退'},404);
});
test('并发收款只入账一次，同幂等键重复提交只产生一张收据',async()=>{
 const b=await bill('demo-a-bill-3');
 const bodies=[0,1].map(()=>({method:'cash',amountCents:b.outstanding_cents,settlement:'full',idempotencyKey:crypto.randomUUID(),note:'并发现金收款'}));
 const results=await Promise.all(bodies.map(body=>fetch(base+`/bills/${b.id}/cash-receipts`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${admin}`},body:JSON.stringify(body)})));assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
 assert.equal((await bill(b.id)).paid_cents,b.outstanding_cents);
 const next=await bill('demo-a-bill-5'),key='concurrent-same-cash';const receipts=await Promise.all([cash(next.id,next.outstanding_cents,'full',key),cash(next.id,next.outstanding_cents,'full',key)]);assert.equal(receipts[0].id,receipts[1].id);
 const db=new DatabaseSync(join(folder,'test.sqlite'));assert.equal(db.prepare('SELECT COUNT(*) AS count FROM cash_receipts WHERE property_id=? AND bill_id=?').get('demo-a',next.id).count,1);db.close();
});
test('支付宝账单单独标示，树形查询关联ID正确，报表导出现金及混合方式',async()=>{
 // 另生成一笔业主房屋账单，验证支付宝成功渠道不会显示为微信或现金。
 const generated=await api('/bills/generate',admin,'POST',{feeItemId:'demo-a-public',houseIds:['demo-a-house-1'],period:'2026Q4',dueDate:'2026-12-31'},201);
 const p=await api('/payments',owner,'POST',{billIds:generated.ids,channel:'alipay',idempotencyKey:'distinct-alipay'},201);
 await api(`/payments/${p.id}/demo-complete`,owner,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:'ALIPAY-ONLY'},201);
 const b=await bill(generated.ids[0]);assert.deepEqual(b.payment_methods,['alipay']);assert.equal(b.community_id,'demo-a-community');assert.equal(b.building_id,'demo-a-building');assert.equal(b.unit_id,'demo-a-unit-1');
 const response=await fetch(base+'/reports/export?kind=paid',{headers:{Authorization:`Bearer ${admin}`}});assert.equal(response.status,200);
 const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));const sheet=workbook.worksheets[0];
 const headers=sheet.getRow(1).values,methodColumn=headers.indexOf('缴费方式（历史收款）');assert.ok(methodColumn>0);
 const methodByBill=new Map();sheet.eachRow((row,n)=>{if(n>1)methodByBill.set(row.getCell(1).value,row.getCell(methodColumn).value);});
 assert.equal(methodByBill.get('demo-a-bill-1'),'现金');assert.equal(methodByBill.get('demo-a-bill-2'),'现金、微信支付');assert.equal(methodByBill.get(b.id),'支付宝');
 const stats=await api('/dashboard',admin),summary=await api('/reports/summary',admin);assert.equal(stats.paid_cents,summary.reduce((sum,r)=>sum+Number(r.paid_cents),0));
});
