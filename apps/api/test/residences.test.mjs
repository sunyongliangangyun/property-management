import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { exchangeWechatAuthorization } from '../dist/wechat-login.js';
import { exchangeAlipayAuthorization } from '../dist/alipay-login.js';
import { reminderLevel,shanghaiDate } from '../dist/owner-home.js';

let service,folder,base,adminA,adminB,viewer,platform,resident,newResident,home1,home2,scope1,scope2,payment,foreignScope;
async function api(path,token,method='GET',body,status=200){
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;
}
const login=(propertyId,username)=>api('/auth/login',null,'POST',{propertyId,username,password:'DemoPass123!'},201).then(r=>r.token);
const bind=(houseId,propertyId='demo-a',token=resident)=>api('/owner/residences',token,'POST',{propertyId,houseId,applicantName:'陈业主'},201);
const select=(r,propertyId='demo-a',token=resident,status=201)=>api(`/owner/residences/${r.id}/select`,token,'POST',{propertyId},status);
before(async()=>{
 folder=await mkdtemp(join(tmpdir(),'residence-test-'));
 const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
 base=`http://127.0.0.1:${port}/api`;
 service=spawn(process.execPath,['dist/main.js'],{env:{...process.env,PORT:String(port),NODE_ENV:'test',DEMO_MODE:'true',DATABASE_MODE:'sqlite',SQLITE_PATH:join(folder,'residences.sqlite'),JWT_SECRET:'residence-regression-secret-1234567890',REDIS_URL:'',WECHAT_MINI_APP_ID:'',WECHAT_MINI_APP_SECRET:''},stdio:['ignore','pipe','pipe']});
 let output='';service.stdout.on('data',c=>output+=c);service.stderr.on('data',c=>output+=c);
 let started=false;for(let i=0;i<200;i++){try{if((await fetch(base+'/health')).ok){started=true;break;}}catch{}if(service.exitCode!==null)throw new Error(output);await new Promise(r=>setTimeout(r,100));}assert.ok(started,output);
 [adminA,adminB,viewer,platform]=await Promise.all([login('demo-a','admin'),login('demo-b','admin'),login('demo-a','viewer'),login('platform','admin')]);
 resident=(await api('/auth/mini/demo-login',null,'POST',{},201)).token;
 newResident=(await api('/auth/mini/demo-login',null,'POST',{profile:'new'},201)).token;
});
after(async()=>{if(service?.exitCode===null)await new Promise(resolve=>{service.once('exit',resolve);service.kill();});await rm(folder,{recursive:true,force:true});});

test('授权身份不再依赖物业账号，登录不自动认领住宅或授予账单权限',async()=>{
 const me=await api('/auth/me',resident);assert.equal(me.resident_session,true);assert.equal(me.phone,'13900000001');
 const repeated=await api('/auth/mini/demo-login',null,'POST',{},201);assert.equal(repeated.user.id,me.id);
 assert.deepEqual(await api('/owner/residences',resident),[]);
 await api('/bills',resident,'GET',undefined,400);await api('/inventory',resident,'GET',undefined,403);
 await api('/payments',resident,'POST',{billIds:['demo-a-bill-1'],channel:'wechat',idempotencyKey:'unselected-house'},400);
 await api('/owner/communities',adminA,'GET',undefined,403);
 await api('/auth/mini/login',null,'POST',{provider:'wechat',code:'test',phoneCode:'test'},501);
 await api('/auth/mini/demo-login',null,'POST',{phone:'13900000002'},400);
 await api('/auth/mini/login',null,'POST',{provider:'wechat',code:'test',phoneCode:'test',openid:'forged'},400);
});
test('级联地址目录校验父子关系，不暴露未认证住宅的业主、面积或账单',async()=>{
 const communities=await api('/owner/communities',resident);assert.equal(communities.length,2);
 assert.deepEqual(Object.keys(communities[0]).sort(),['address','id','name','property_id','property_name']);
 const query='propertyId=demo-a&communityId=demo-a-community';
 assert.equal((await api(`/owner/address-options?${query}`,resident)).buildings.length,1);
 assert.equal((await api(`/owner/address-options?${query}&buildingId=demo-a-building`,resident)).units.length,2);
 const rooms=(await api(`/owner/address-options?${query}&buildingId=demo-a-building&unitId=demo-a-unit-1`,resident)).houses;
 assert.equal(rooms.length,4);assert.deepEqual(Object.keys(rooms[0]).sort(),['id','room_no']);
 await api(`/owner/address-options?${query}&buildingId=demo-b-building`,resident,'GET',undefined,404);
 await api(`/owner/address-options?${query}&unitId=demo-a-unit-1`,resident,'GET',undefined,400);
});
test('姓名匹配后自动认证，多套住宅重复和并发添加保持单条绑定',async()=>{
 const results=await Promise.all([bind('demo-a-house-1'),bind('demo-a-house-1')]);
 assert.equal(results[0].id,results[1].id);home1=results[0];assert.equal(home1.status,'approved');
 home2=await bind('demo-a-house-2');assert.equal(home2.status,'approved');
 const homes=await api('/owner/residences',resident);assert.equal(homes.length,2);assert.ok(homes.every(h=>h.status==='approved'&&h.area_hundredths>0));
 scope1=(await select(home1)).token;scope2=(await select(home2)).token;
 const first=await api('/bills',scope1);assert.equal(first.length,1);assert.equal(first[0].house_id,'demo-a-house-1');
 assert.equal((await api('/bills',scope2))[0].house_id,'demo-a-house-2');
 assert.equal((await api('/owner/houses',scope1)).length,1);
 await api('/bills?houseId=demo-a-house-2',scope1,'GET',undefined,404);
 await select(home1,'demo-a',newResident,403);
 await api('/payments',scope1,'POST',{billIds:['demo-a-bill-1','demo-a-bill-2'],channel:'wechat',idempotencyKey:'mixed-residence'},404);
});
test('微信和支付宝分别绑定同一房屋时共用房屋档案，支付宝按姓名自动认证',async()=>{
 const alipay=(await api('/auth/mini/demo-login',null,'POST',{provider:'alipay'},201)).token;
 const application=await api('/owner/residences',alipay,'POST',{propertyId:'demo-a',houseId:'demo-a-house-1',applicantName:'陈业主'},201);
 assert.equal(application.status,'approved');assert.notEqual(application.id,home1.id);
 const wechatHomes=await api('/owner/residences',resident),alipayHomes=await api('/owner/residences',alipay);
 assert.equal(wechatHomes.find(h=>h.id===home1.id).house_id,'demo-a-house-1');
 assert.equal(alipayHomes.find(h=>h.id===application.id).house_id,'demo-a-house-1');
 const alipayScope=(await select(application,'demo-a',alipay)).token;
 assert.ok((await api('/bills',alipayScope)).every(b=>b.house_id==='demo-a-house-1'));
 const mismatch=await api('/owner/residences',alipay,'POST',{propertyId:'demo-a',houseId:'demo-a-house-2',applicantName:'姓名不匹配'},201);
 assert.equal(mismatch.status,'pending');
});
test('所选住宅的支付、历史、退费均受服务器范围限制，切换住宅不混账',async()=>{
 payment=await api('/payments',scope1,'POST',{billIds:['demo-a-bill-1'],channel:'wechat',idempotencyKey:'selected-residence'},201);
 await api(`/payments/${payment.id}/close`,scope2,'POST',undefined,403);
 const completion={amountCents:payment.amount_cents,merchantNo:payment.merchant_no,tradeNo:`RES-${payment.id}`};
 await api(`/payments/${payment.id}/demo-complete`,scope2,'POST',completion,403);
 await api(`/payments/${payment.id}/demo-complete`,scope1,'POST',completion,201);
 assert.equal((await api('/payments',scope1)).length,1);assert.deepEqual(await api('/payments',scope2),[]);
 assert.deepEqual(await api(`/payments/${payment.id}/items`,scope2),[]);
 await api('/refunds',scope2,'POST',{paymentId:payment.id,billId:'demo-a-bill-1',amountCents:100,reason:'跨住宅申请'},404);
 const r=await api('/refunds',scope1,'POST',{paymentId:payment.id,billId:'demo-a-bill-1',amountCents:100,reason:'正常申请'},201);
 assert.equal((await api('/refunds',scope1))[0].id,r.id);assert.deepEqual(await api('/refunds',scope2),[]);
});
test('未匹配的住宅先审核，其他物业和只读账号不能处理；驳回后可重提',async()=>{
 const pending=await bind('demo-a-house-3');assert.equal(pending.status,'pending');
 const h=(await api('/owner/residences',resident)).find(h=>h.id===pending.id);assert.equal(h.area_hundredths,null);
 await select(pending,'demo-a',resident,403);
 await api(`/residence-requests/${pending.id}/review`,adminB,'POST',{approve:true,note:'跨物业'},404);
 await api(`/residence-requests/${pending.id}/review`,viewer,'POST',{approve:true,note:'无权限'},403);
 await api('/residence-requests',resident,'GET',undefined,403);
 await api(`/residence-requests/${pending.id}/review`,adminA,'POST',{approve:true,note:'核验住户关系通过'},201);
 const approved=(await select(pending)).token;assert.equal((await api('/bills',approved))[0].house_id,'demo-a-house-3');
 const another=await api('/owner/residences',newResident,'POST',{propertyId:'demo-a',houseId:'demo-a-house-2',applicantName:'张住户'},201);assert.equal(another.status,'pending');
 await api(`/residence-requests/${another.id}/review`,adminA,'POST',{approve:false,note:'请核实房屋信息'},201);
 const retry=await api('/owner/residences',newResident,'POST',{propertyId:'demo-a',houseId:'demo-a-house-2',applicantName:'张住户'},201);assert.equal(retry.id,another.id);assert.equal(retry.status,'pending');
 assert.equal((await api('/owner/residences',newResident)).length,1);
});
test('同一授权身份可管理不同物业住宅，各自审核、各自账单和收款账户',async()=>{
 const r=await api('/owner/residences',resident,'POST',{propertyId:'demo-b',houseId:'demo-b-house-1',applicantName:'张住户'},201);assert.equal(r.status,'pending');
 await api(`/residence-requests/${r.id}/review`,adminB,'POST',{approve:true,note:'已线下核对住户关系'},201);
 foreignScope=(await select(r,'demo-b')).token;
 assert.ok((await api('/bills',foreignScope)).every(b=>b.property_id==='demo-b'&&b.house_id==='demo-b-house-1'));
 assert.ok((await api('/bills',scope1)).every(b=>b.property_id==='demo-a'));
 const p=await api('/payments',foreignScope,'POST',{billIds:['demo-b-bill-1'],channel:'wechat',idempotencyKey:'other-property-order'},201);
 assert.equal(p.merchant_no,'DEMO-demo-b-wechat');
 assert.equal((await api('/owner/residences',resident)).filter(h=>h.status==='approved').length,4);
 await api('/platform/properties/demo-b',platform,'PATCH',{enabled:false});
 await api('/bills',foreignScope,'GET',undefined,401);assert.ok((await api('/bills',scope1)).length);
 await api('/platform/properties/demo-b',platform,'PATCH',{enabled:true});
});
test('授权首页汇总本人跨住宅已付订单和提醒，无需住宅凭证且不包含他人订单',async()=>{
 const db=new DatabaseSync(join(folder,'residences.sqlite'));
 const today=shanghaiDate(),tomorrow=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10);
 db.prepare('UPDATE bills SET due_date=? WHERE property_id=? AND id=?').run('2000-01-01','demo-a','demo-a-bill-2');
 db.prepare('UPDATE bills SET due_date=? WHERE property_id=? AND id=?').run(tomorrow,'demo-a','demo-a-bill-3');db.close();
 const overview=await api('/owner/overview',resident);
 assert.equal(overview.today,today);assert.equal(overview.orders.length,1);assert.equal(overview.orders[0].id,payment.id);
 assert.equal(overview.orders[0].items[0].house_id,'demo-a-house-1');assert.equal(overview.summary.paid_order_count,1);
 assert.equal(overview.reminders.find(r=>r.house_id==='demo-a-house-2').level,'overdue');
 assert.equal(overview.reminders.find(r=>r.house_id==='demo-a-house-3').level,'due_soon');
 assert.equal(overview.reminders[0].house_id,'demo-a-house-2');
 assert.equal(overview.summary.outstanding_cents,overview.reminders.reduce((s,r)=>s+r.outstanding_cents,0));
 assert.ok(overview.reminders.some(r=>r.property_id==='demo-b'));
 const other=await api('/owner/overview',newResident);assert.deepEqual(other.orders,[]);assert.deepEqual(other.reminders,[]);
 await api('/owner/overview',adminA,'GET',undefined,403);await api('/owner/overview',scope1,'GET',undefined,403);await api('/owner/overview',null,'GET',undefined,401);
 // 支付后立即消除提醒；同物业其他住宅仍保留，其他身份也不能看到新增订单。
 const p=await api('/payments',scope2,'POST',{billIds:['demo-a-bill-2'],channel:'wechat',idempotencyKey:'home-overview-pay'},201);
 await api(`/payments/${p.id}/demo-complete`,scope2,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:`HOME-${p.id}`},201);
 const after=await api('/owner/overview',resident);assert.ok(!after.reminders.some(r=>r.house_id==='demo-a-house-2'));assert.equal(after.orders.length,2);
 assert.deepEqual((await api('/owner/overview',newResident)).orders,[]);
 // 成功退款后订单仍在，显示已退/净额，并恢复待缴提醒。
 const r=await api('/refunds',scope2,'POST',{paymentId:p.id,billId:'demo-a-bill-2',amountCents:100,reason:'首页退款核对'},201);
 await api(`/refunds/${r.id}/review`,adminA,'POST',{approve:true,note:'核对通过'},201);
 await api(`/refunds/${r.id}/demo-complete`,adminA,'POST',{success:true,refundNo:'HOME-REFUND'},201);
 const refunded=await api('/owner/overview',resident),order=refunded.orders.find(o=>o.id===p.id);
 assert.equal(order.refunded_cents,100);assert.equal(order.net_paid_cents,p.amount_cents-100);
 assert.equal(refunded.reminders.find(r=>r.house_id==='demo-a-house-2').outstanding_cents,100);
});

test('支付宝无手机号身份按登记姓名自动认证，不匹配时审核且不共享账务用户',async()=>{
 await api('/auth/mini/login',null,'POST',{provider:'alipay',code:'unconfigured'},501);
 const one=await api('/auth/mini/demo-login',null,'POST',{provider:'alipay'},201),two=await api('/auth/mini/demo-login',null,'POST',{provider:'alipay',profile:'new'},201);
 assert.notEqual(one.user.id,two.user.id);assert.equal(one.user.phone,'');
 const a=await bind('demo-a-house-4','demo-a',one.token),b=await bind('demo-a-house-4','demo-a',two.token);
 assert.equal(a.status,'pending');assert.equal(b.status,'pending');
 await select(a,'demo-a',one.token,403);
 await api(`/residence-requests/${a.id}/review`,adminA,'POST',{approve:true,note:'人工核验支付宝住户一'},201);
 await api(`/residence-requests/${b.id}/review`,adminA,'POST',{approve:true,note:'人工核验支付宝住户二'},201);
 const scopeA=await select(a,'demo-a',one.token),scopeB=await select(b,'demo-a',two.token);assert.notEqual(scopeA.user.id,scopeB.user.id);
 const p=await api('/payments',scopeA.token,'POST',{billIds:['demo-a-bill-4'],channel:'alipay',idempotencyKey:'ali-owner-payment'},201);
 await api(`/payments/${p.id}/demo-complete`,scopeA.token,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:'ALIPAY-OWN-ORDER'},201);
 assert.equal((await api('/owner/overview',one.token)).orders.length,1);assert.deepEqual((await api('/owner/overview',two.token)).orders,[]);
 assert.ok((await api('/owner/overview',two.token)).reminders.every(r=>r.house_id==='demo-a-house-4'));
 // 已有微信身份和支付宝身份不凭未核验手机号静默合并。
 assert.ok(!(await api('/owner/residences',resident)).some(r=>r.id===a.id));
});

test('提醒日期按北京时间和自然日边界计算，到期当天不算逾期',()=>{
 assert.equal(shanghaiDate(new Date('2026-11-19T16:00:00Z')),'2026-11-20');
 assert.deepEqual(reminderLevel('2026-11-19','2026-11-20'),{level:'overdue',days_until_due:-1});
 assert.equal(reminderLevel('2026-11-20','2026-11-20').level,'due_soon');
 assert.equal(reminderLevel('2026-11-27','2026-11-20').level,'due_soon');
 assert.equal(reminderLevel('2026-11-28','2026-11-20').level,'unpaid');
});

test('支付宝授权使用服务端换取身份并强制验签，拒绝失败或空身份',async()=>{
 let request;
 const identity=await exchangeAlipayAuthorization('ali-app','auth-code',{exec:async(method,params,options)=>{request={method,params,options};return {userId:'2088-trusted',accessToken:'not-for-client'};}});
 assert.deepEqual(request,{method:'alipay.system.oauth.token',params:{grantType:'authorization_code',code:'auth-code'},options:{validateSign:true}});
 assert.equal(identity.openId,'2088-trusted');assert.equal(identity.phone,'');assert.equal('accessToken' in identity,false);
 await assert.rejects(()=>exchangeAlipayAuthorization('a','c',{exec:async()=>({code:'40004',msg:'bad'})}),/登录凭证无效/);
 await assert.rejects(()=>exchangeAlipayAuthorization('a','c',{exec:async()=>({openId:''})}),/未返回有效身份/);
 await assert.rejects(()=>exchangeAlipayAuthorization('a','c',{exec:async()=>{throw new Error('signature invalid');}}),/授权校验失败/);
});

test('房屋登记姓名变更后自动认证撤回，旧住宅凭证立即失效并保留审计',async()=>{
 await api('/houses/demo-a-house-2',adminA,'PATCH',{unitId:'demo-a-unit-1',roomNo:'102',areaHundredths:9700,status:'normal',owners:[{name:'新业主',phone:'13988889999'}]});
 await api('/bills',scope2,'GET',undefined,401);
 const h=(await api('/owner/residences',resident)).find(h=>h.id===home2.id);assert.equal(h.status,'pending');
 const revoked=await api('/owner/overview',resident);assert.ok(!revoked.reminders.some(r=>r.house_id==='demo-a-house-2'));assert.ok(revoked.orders.some(o=>o.items.some(i=>i.house_id==='demo-a-house-2')));
 assert.ok((await api('/audit',adminA)).some(l=>l.action==='residence.recheck'&&l.entity_id===home2.id));
 const house=await api('/inventory/houses',adminA,'POST',{unitId:'demo-a-unit-1',roomNo:'9901',areaHundredths:10000,status:'normal',owners:[{name:'陈业主',phone:'13900000001'}]},201);
 await bind(house.id);
 await api(`/inventory/houses/${house.id}`,adminA,'DELETE');
 assert.ok(!(await api('/owner/residences',resident)).some(r=>r.house_id===house.id));
 const first=(await api('/owner/residences',resident)).find(h=>h.id===home1.id);
 const inv=await api('/inventory',adminA),original=inv.houses.find(h=>h.id==='demo-a-house-1');
 await api('/houses/demo-a-house-1',adminA,'PATCH',{unitId:original.unit_id,roomNo:original.room_no,areaHundredths:original.area_hundredths,status:'disabled',owners:original.owners.map(o=>({name:o.name,phone:o.phone}))});
 await api('/bills',scope1,'GET',undefined,401);await select(first,'demo-a',resident,400);
});
test('现有 SQLite 升级仅新增表，原档案保留且迁移可重复执行',async()=>{
 const path=join(folder,'old.sqlite');const db=new DatabaseSync(path);db.exec(await readFile('schema.sql','utf8'));
 db.prepare('INSERT INTO properties (property_id,id,name,contact,phone,created_at) VALUES (?,?,?,?,?,?)').run('retained','retained','保留物业','旧联系人','13800000000',new Date().toISOString());
 db.prepare('INSERT INTO communities (property_id,id,name,address) VALUES (?,?,?,?)').run('retained','old-community','旧小区','原地址');db.close();
 for(let n=0;n<2;n++)await new Promise((resolve,reject)=>{const child=spawn(process.execPath,['dist/migrate-owner.js'],{env:{...process.env,DATABASE_MODE:'sqlite',DEMO_MODE:'true',SQLITE_PATH:path},stdio:'pipe'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(`迁移退出码 ${code}`)));});
 const upgraded=new DatabaseSync(path);assert.equal(upgraded.prepare('SELECT name FROM communities WHERE property_id=? AND id=?').get('retained','old-community').name,'旧小区');assert.equal(upgraded.prepare('SELECT COUNT(*) AS count FROM residence_bindings WHERE property_id=?').get('retained').count,0);upgraded.close();
});
test('微信凭证交换校验服务端身份、手机号和应用，不信任客户端身份字段',async()=>{
 const calls=[];const transport=async(url,body)=>{calls.push({path:url.pathname,query:Object.fromEntries(url.searchParams),body});if(url.pathname==='/sns/jscode2session')return {openid:'trusted-open-id',session_key:'server-only'};if(url.pathname==='/cgi-bin/token')return {access_token:'server-token',expires_in:7200};return {errcode:0,phone_info:{purePhoneNumber:'13912345678',countryCode:'86',watermark:{appid:'test-app'}}};};
 const result=await exchangeWechatAuthorization({appId:'test-app',secret:'test-secret'},'login-code','phone-code',transport);
 assert.equal(result.openId,'trusted-open-id');assert.equal(result.phone,'13912345678');assert.equal('session_key' in result,false);
 assert.deepEqual(calls[0].query,{appid:'test-app',secret:'test-secret',js_code:'login-code',grant_type:'authorization_code'});assert.deepEqual(calls[2].body,{code:'phone-code'});
 await assert.rejects(()=>exchangeWechatAuthorization({appId:'test-app',secret:'test-secret'},'bad','bad',async()=>({errcode:40029})),/登录凭证无效/);
 const wrongApp=async(url,body)=>url.pathname==='/wxa/business/getuserphonenumber'?{phone_info:{purePhoneNumber:'13912345678',countryCode:'86',watermark:{appid:'other'}}}:transport(url,body);
 await assert.rejects(()=>exchangeWechatAuthorization({appId:'test-app',secret:'test-secret'},'code','phone',wrongApp),/授权应用不匹配/);
});
