import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import ExcelJS from 'exceljs';
import { DatabaseSync } from 'node:sqlite';

let processApi,folder,base,dbPath,output='',adminA,adminB,ownerA,ownerB,viewer,platform;
async function request(path,token,method='GET',body,expected=200) {
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json();assert.equal(response.status,expected,JSON.stringify(data));return data;
}
const login=(p,u)=>request('/auth/login',null,'POST',{propertyId:p,username:u,password:'DemoPass123!'},201).then(r=>r.token);
async function bill(key,token=adminA){return (await request('/bills',token)).find(b=>b.id===key);}
async function createPayment(billIds,key='test-'+crypto.randomUUID()) {return request('/payments',ownerA,'POST',{billIds,channel:'wechat',idempotencyKey:key},201);}
async function complete(p,expected=201,extra={}) {return request(`/payments/${p.id}/demo-complete`,ownerA,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:`T-${p.id}`,...extra},expected);}
before(async()=>{
 folder=await mkdtemp(join(tmpdir(),'property-test-'));dbPath=join(folder,'test.sqlite');
 const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
 base=`http://127.0.0.1:${port}/api`;
 processApi=spawn(process.execPath,['dist/main.js'],{cwd:process.cwd(),env:{...process.env,PORT:String(port),DATABASE_MODE:'sqlite',SQLITE_PATH:dbPath,DEMO_MODE:'true',NODE_ENV:'test',JWT_SECRET:'test-secret-for-business-checks-1234567890',REDIS_URL:''},stdio:['ignore','pipe','pipe']});
 processApi.stdout.on('data',c=>output+=c);processApi.stderr.on('data',c=>output+=c);
 let started=false;
 for(let i=0;i<300;i++){try{if((await fetch(base+'/health')).ok){started=true;break;}}catch{}if(processApi.exitCode!==null)throw new Error(output);await new Promise(r=>setTimeout(r,100));}
 assert.ok(started,output);
 [adminA,adminB,ownerA,ownerB,viewer,platform]=await Promise.all([login('demo-a','admin'),login('demo-b','admin'),login('demo-a','owner'),login('demo-b','owner'),login('demo-a','viewer'),login('platform','admin')]);
});
after(async()=>{if(processApi&&processApi.exitCode===null){await new Promise(resolve=>{processApi.once('exit',resolve);processApi.kill();});}await rm(folder,{recursive:true,force:true});});

test('登录鉴权、租户查询范围和平台操作边界',async()=>{
 const missing=await request('/auth/login',null,'POST',{propertyId:'',username:'',password:''},400);
 assert.match(missing.message,/请输入物业编号/);assert.match(missing.message,/请输入账号/);assert.match(missing.message,/请输入密码/);
 await request('/bills',null,'GET',undefined,401);
 assert.ok((await request('/bills',adminA)).every(b=>b.property_id==='demo-a'));
 assert.ok((await request('/bills',adminB)).every(b=>b.property_id==='demo-b'));
 await request('/bills',platform,'GET',undefined,403);
 await request('/inventory',ownerA,'GET',undefined,403);
 assert.equal((await request('/owner/houses',ownerA)).length,2);
 assert.equal((await request('/bills',ownerA)).length,2);
 assert.equal((await request('/platform/properties',platform)).length,2);
});
test('子账号不能越权，body 伪造物业不能改变服务端范围',async()=>{
 await request('/inventory/communities',viewer,'POST',{name:'不允许',address:'测试'},403);
 await request('/refunds',viewer,'POST',{},403);
 await request('/inventory/communities',adminA,'POST',{name:'伪造',address:'测试',property_id:'demo-b'},400);
 await request('/accounts',viewer,'POST',{},403);
 await request('/accounts',adminA,'POST',{username:'escape',name:'越权',phone:'13500000001',password:'SecurePass123!',kind:'admin',permissions:['merchant:manage']},400);
 const foreign=(await request('/inventory',adminB)).houses[0];
 await request(`/houses/${foreign.id}`,adminA,'PATCH',{unitId:foreign.unit_id,roomNo:'999',areaHundredths:10000,status:'normal',owners:[{name:'越权',phone:'13900000001'}]},404);
});
test('数据库复合外键从存储层拒绝跨租户房屋关联',()=>{
 const db=new DatabaseSync(dbPath);
 db.exec('PRAGMA foreign_keys=ON');
 assert.throws(()=>db.prepare('INSERT INTO houses (property_id,id,unit_id,room_no,area_hundredths,status) VALUES (?,?,?,?,?,?)').run('demo-a','illegal','demo-b-unit-1','9999',10000,'normal'),/FOREIGN KEY/);
 db.close();
});
test('批量账单校验周期、整数舍入、快照及整笔回滚',async()=>{
 await request('/bills/generate',adminA,'POST',{feeItemId:'demo-a-property',houseIds:['demo-a-house-1'],period:'2027Q1',dueDate:'2027-12-31'},400);
 await request('/bills/generate',adminA,'POST',{feeItemId:'demo-a-property',houseIds:['demo-a-house-3','demo-b-house-1'],period:'2027',dueDate:'2027-12-31'},404);
 assert.equal((await request('/bills',adminA)).filter(b=>b.period==='2027').length,0);
 const result=await request('/bills/generate',adminA,'POST',{feeItemId:'demo-a-property',houseIds:['demo-a-house-3','demo-a-house-4'],period:'2027',dueDate:'2027-12-31'},201);
 assert.equal(result.count,2);
 const b=await bill(result.ids[0]);assert.equal(b.amount_cents,Math.round(b.area_hundredths*b.unit_price_cents/100));assert.ok(JSON.parse(b.owner_snapshot)[0].phone);
 await request('/bills/generate',adminA,'POST',{feeItemId:'demo-a-property',houseIds:['demo-a-house-3'],period:'2027',dueDate:'2027-12-31'},409);
 const before=billsCount(await request('/bills',adminA));
 await request('/bills/generate',adminA,'POST',{feeItemId:'demo-a-property',houseIds:['demo-a-house-5','demo-a-house-3'],period:'2027',dueDate:'2027-12-31'},409);
 assert.equal(billsCount(await request('/bills',adminA)),before);
});
function billsCount(rows){return rows.length;}

const roomRules={floorStart:1,floorEnd:2,homesPerFloor:2,digits:2,areaHundredths:8860,status:'vacant'};
test('批量建档一次创建完整层级，复用上级、跳过重复房屋且失败整批回滚',async()=>{
 const body={community:{name:'批量建档验证小区',address:'测试地址'},buildingNames:['1栋','2栋'],unitNames:['1单元','2单元'],houses:roomRules,duplicatePolicy:'skip'};
 const result=await request('/inventory/setup',adminA,'POST',body,201);
 assert.deepEqual([result.communities,result.buildings,result.units,result.houses,result.skipped],[1,2,4,16,0]);
 let inv=await request('/inventory',adminA);
 const houses=inv.houses.filter(h=>h.community_id===result.communityId);
 assert.equal(houses.length,16);assert.ok(houses.every(h=>h.owners.length===0&&h.building_id&&h.area_hundredths===8860));
 assert.deepEqual([...new Set(houses.map(h=>h.room_no))].sort(),['101','102','103','104','201','202','203','204']);
 const {community,...repeat}=body;
 const repeated=await request('/inventory/setup',adminA,'POST',{...repeat,communityId:result.communityId},201);
 assert.deepEqual([repeated.buildings,repeated.units,repeated.houses,repeated.skipped],[0,0,0,16]);
 // 先写入新楼栋，后遇到已有房号，整个事务必须撤销。
 await request('/inventory/setup',adminA,'POST',{...repeat,communityId:result.communityId,buildingNames:['必须回滚栋','1栋'],duplicatePolicy:'error'},409);
 inv=await request('/inventory',adminA);
 assert.equal(inv.buildings.some(b=>b.name==='必须回滚栋'),false);
 assert.equal(inv.houses.filter(h=>h.community_id===result.communityId).length,16);
 const concurrent=await Promise.all([0,1].map(()=>request('/inventory/setup',adminA,'POST',{...repeat,communityId:result.communityId,houses:{...roomRules,floorStart:3,floorEnd:3}},201)));
 assert.equal(concurrent.reduce((n,r)=>n+r.houses,0),8);
 assert.equal(concurrent.reduce((n,r)=>n+r.skipped,0),8);
 assert.ok((await request('/audit',adminA)).some(l=>l.action==='inventory.batch.setup'&&l.entity_id===result.communityId));
});

test('批量建档校验权限、租户、编号范围和重复名称',async()=>{
 const body={communityId:'demo-a-community',buildingNames:['测试栋'],unitNames:['1单元'],houses:roomRules,duplicatePolicy:'skip'};
 for(const token of [viewer,ownerA,platform])await request('/inventory/setup',token,'POST',body,403);
 const foreign=(await request('/inventory',adminB)).communities[0].id;
 await request('/inventory/setup',adminA,'POST',{...body,communityId:foreign},404);
 await request('/inventory/setup',adminA,'POST',{...body,community:{name:'不应保存',address:'测试'}},400);
 await request('/inventory/setup',adminA,'POST',{...body,buildingNames:['1栋',' 1栋 ']},400);
 await request('/inventory/setup',adminA,'POST',{...body,houses:{...roomRules,floorStart:3}},400);
 await request('/inventory/setup',adminA,'POST',{...body,houses:{...roomRules,homesPerFloor:100,digits:2}},400);
 await request('/inventory/setup',adminA,'POST',{...body,property_id:'demo-b'},400);
});

test('批量生成房屋不限制单次房屋数量和指定房号数量',async()=>{
 const setup=await request('/inventory/setup',adminA,'POST',{community:{name:'大批量房屋小区',address:'测试地址'},buildingNames:['1栋'],unitNames:['1单元'],duplicatePolicy:'skip'},201);
 const inv=await request('/inventory',adminA),building=inv.buildings.find(b=>b.community_id===setup.communityId),unit=inv.units.find(u=>u.building_id===building?.id);
 assert.ok(unit);
 const range=await request('/inventory/batch/houses',adminA,'POST',{unitIds:[unit.id],rules:{floorStart:1,floorEnd:200,homesPerFloor:11,digits:2,areaHundredths:8000,status:'vacant'},duplicatePolicy:'skip'},201);
 assert.equal(range.houses,2200);
 const custom=await request('/inventory/batch/houses',adminA,'POST',{unitIds:[unit.id],rules:{mode:'custom',floorStart:1,floorEnd:1,homesPerFloor:1,digits:2,roomNos:Array.from({length:2001},(_,i)=>`房屋-${i+1}`),areaHundredths:8000,status:'vacant'},duplicatePolicy:'skip'},201);
 assert.equal(custom.houses,2001);
});

test('跨楼栋批量加单元、跨单元生成房屋，重复与跨租户操作不留下部分写入',async()=>{
 const result=await request('/inventory/setup',adminA,'POST',{community:{name:'补档测试小区',address:'测试地址'},buildingNames:['A栋','B栋'],unitNames:['1单元'],duplicatePolicy:'skip'},201);
 let inv=await request('/inventory',adminA);
 const buildingIds=inv.buildings.filter(b=>b.community_id===result.communityId).map(b=>b.id);
 let added=await request('/inventory/batch/units',adminA,'POST',{buildingIds,names:['2单元','3单元'],duplicatePolicy:'skip'},201);
 assert.deepEqual(added,{created:4,skipped:0});
 added=await request('/inventory/batch/units',adminA,'POST',{buildingIds,names:['2单元','3单元'],duplicatePolicy:'skip'},201);
 assert.deepEqual(added,{created:0,skipped:4});
 await request('/inventory/batch/units',adminA,'POST',{buildingIds,names:['回滚单元','1单元'],duplicatePolicy:'error'},409);
 inv=await request('/inventory',adminA);
 assert.equal(inv.units.some(u=>u.name==='回滚单元'),false);
 assert.ok(inv.buildings.filter(b=>buildingIds.includes(b.id)).every(b=>b.unit_count===3));
 const unitIds=inv.units.filter(u=>buildingIds.includes(u.building_id)).map(u=>u.id);
 const rooms=await request('/inventory/batch/houses',adminA,'POST',{unitIds,rules:roomRules,duplicatePolicy:'skip'},201);
 assert.deepEqual(rooms,{houses:24,skipped:0});
 const skipped=await request('/inventory/batch/houses',adminA,'POST',{unitIds,rules:{...roomRules,areaHundredths:9999},duplicatePolicy:'skip'},201);
 assert.deepEqual(skipped,{houses:0,skipped:24});
 const foreign=(await request('/inventory',adminB));
 await request('/inventory/batch/units',adminA,'POST',{buildingIds:[buildingIds[0],foreign.buildings[0].id],names:['越权回滚单元'],duplicatePolicy:'skip'},404);
 await request('/inventory/batch/houses',adminA,'POST',{unitIds:[unitIds[0],foreign.units[0].id],rules:{...roomRules,floorStart:9,floorEnd:9},duplicatePolicy:'skip'},404);
 await request('/inventory/batch/houses',viewer,'POST',{unitIds,rules:roomRules,duplicatePolicy:'skip'},403);
 inv=await request('/inventory',adminA);
 assert.equal(inv.units.some(u=>u.name==='越权回滚单元'),false);
 assert.equal(inv.houses.filter(h=>h.community_id===result.communityId&&h.room_no==='901').length,0);
 assert.ok(inv.houses.filter(h=>h.community_id===result.communityId).every(h=>h.area_hundredths===8860));
});

test('按指定房号批量建房并设置面积，重复时整批跳过或回滚',async()=>{
 const result=await request('/inventory/setup',adminA,'POST',{community:{name:'指定房号验证小区',address:'测试地址'},buildingNames:['1栋'],unitNames:['1单元','2单元'],duplicatePolicy:'skip'},201);
 const inventory=await request('/inventory',adminA),buildingId=inventory.buildings.find(b=>b.community_id===result.communityId)?.id;
 const unitIds=inventory.units.filter(u=>u.building_id===buildingId).map(u=>u.id);
 assert.equal(unitIds.length,2);
 const rules={...roomRules,mode:'custom',roomNos:['101','102','201'],areaHundredths:7800,status:'vacant'};
 assert.deepEqual(await request('/inventory/batch/houses',adminA,'POST',{unitIds:[unitIds[0]],rules,duplicatePolicy:'skip'},201),{houses:3,skipped:0});
 let houses=(await request('/inventory',adminA)).houses.filter(h=>h.unit_id===unitIds[0]);
 assert.deepEqual(houses.map(h=>h.room_no).sort(),['101','102','201']);
 assert.ok(houses.every(h=>h.area_hundredths===7800));
 assert.deepEqual(await request('/inventory/batch/houses',adminA,'POST',{unitIds:[unitIds[0]],rules:{...rules,areaHundredths:9999},duplicatePolicy:'skip'},201),{houses:0,skipped:3});
 await request('/inventory/batch/houses',adminA,'POST',{unitIds:[unitIds[0]],rules:{...rules,roomNos:['301','101']},duplicatePolicy:'error'},409);
 houses=(await request('/inventory',adminA)).houses.filter(h=>h.unit_id===unitIds[0]);
 assert.equal(houses.some(h=>h.room_no==='301'),false);
 assert.equal(houses.length,3);
 await request('/inventory/batch/houses',adminA,'POST',{unitIds:[unitIds[1]],rules:{...rules,roomNos:['501',' 501 ']},duplicatePolicy:'skip'},400);
 const setup=await request('/inventory/setup',adminA,'POST',{community:{name:'指定房号首次建档小区',address:'测试地址'},buildingNames:['A栋'],unitNames:['1单元'],houses:{...rules,roomNos:['501','703']},duplicatePolicy:'skip'},201);
 assert.deepEqual([setup.houses,setup.skipped],[2,0]);
 const setupHouses=(await request('/inventory',adminA)).houses.filter(h=>h.community_id===setup.communityId);
 assert.deepEqual(setupHouses.map(h=>h.room_no).sort(),['501','703']);
 assert.ok(setupHouses.every(h=>h.area_hundredths===7800));
});

test('多单元房号按单元顺序分配，每层房号连续且单独补建保持所属单元号段',async()=>{
 const created=await request('/inventory/setup',adminA,'POST',{community:{name:'单元房号分配测试小区',address:'测试地址'},buildingNames:['1栋'],unitNames:['1单元','2单元','3单元'],duplicatePolicy:'skip'},201);
 const inventory=await request('/inventory',adminA),building=inventory.buildings.find(b=>b.community_id===created.communityId),units=inventory.units.filter(u=>u.building_id===building.id).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
 await request('/inventory/batch/houses',adminA,'POST',{unitIds:units.map(u=>u.id),rules:{floorStart:1,floorEnd:2,homesPerFloor:2,digits:2,areaHundredths:8000,status:'vacant'},duplicatePolicy:'skip'},201);
 let houses=(await request('/inventory',adminA)).houses;
 assert.deepEqual(units.map(u=>houses.filter(h=>h.unit_id===u.id).map(h=>h.room_no).sort()),[['101','102','201','202'],['103','104','203','204'],['105','106','205','206']]);
 await request('/inventory/batch/houses',adminA,'POST',{unitIds:[units[2].id],rules:{floorStart:3,floorEnd:3,homesPerFloor:2,digits:2,areaHundredths:8000,status:'vacant'},duplicatePolicy:'skip'},201);
 houses=(await request('/inventory',adminA)).houses;
 assert.deepEqual(houses.filter(h=>h.unit_id===units[2].id).map(h=>h.room_no).sort(),['105','106','205','206','305','306']);
});

test('批量设置只改指定字段，保留业主及历史账单，越权和非法字段整批拒绝',async()=>{
 const inv=await request('/inventory',adminA),house=inv.houses.find(h=>h.id==='demo-a-house-1'),before=await bill('demo-a-bill-1');
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id],status:'vacant'},200);
 let changed=(await request('/inventory',adminA)).houses.find(h=>h.id===house.id);
 assert.equal(changed.area_hundredths,house.area_hundredths);assert.deepEqual(changed.owners,house.owners);assert.equal(changed.status,'vacant');
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id],areaHundredths:12345},200);
 changed=(await request('/inventory',adminA)).houses.find(h=>h.id===house.id);
 assert.equal(changed.status,'vacant');assert.equal(changed.area_hundredths,12345);
 const after=await bill('demo-a-bill-1');assert.equal(after.area_hundredths,before.area_hundredths);assert.equal(after.owner_snapshot,before.owner_snapshot);assert.equal(after.amount_cents,before.amount_cents);
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id,'demo-b-house-1'],status:'disabled'},404);
 assert.equal((await request('/inventory',adminA)).houses.find(h=>h.id===house.id).status,'vacant');
 await request('/inventory/batch/houses',viewer,'PATCH',{houseIds:[house.id],status:'normal'},403);
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id]},400);
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id,house.id],status:'normal'},400);
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id],areaHundredths:0},400);
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id],owners:[]},400);
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:Array.from({length:501},(_,i)=>String(i)),status:'normal'},400);
 const log=(await request('/audit',adminA)).find(l=>l.action==='inventory.batch.update.house'&&l.entity_id===house.id);assert.ok(JSON.parse(log.before_json).room_no);
 // 恢复本用例改变的演示档案，避免影响后续资金测试。
 await request('/inventory/batch/houses',adminA,'PATCH',{houseIds:[house.id],areaHundredths:house.area_hundredths,status:house.status},200);
});

test('小区楼栋单元可原位设置，房屋可先无业主建档再补充',async()=>{
 const c=await request('/inventory/communities',adminA,'POST',{name:'设置测试小区',address:'原地址'},201);
 const b=await request('/inventory/buildings',adminA,'POST',{communityId:c.id,name:'原楼栋',unitCount:1},201);
 const unit=(await request('/inventory',adminA)).units.find(u=>u.building_id===b.id);
 await request(`/inventory/communities/${c.id}`,adminA,'PATCH',{name:'新名称小区',address:'新地址'},200);
 await request(`/inventory/buildings/${b.id}`,adminA,'PATCH',{name:'新楼栋'},200);
 await request(`/inventory/units/${unit.id}`,adminA,'PATCH',{name:'东单元'},200);
 await request(`/inventory/units/${unit.id}`,adminB,'PATCH',{name:'越权'},404);
 await request(`/inventory/units/${unit.id}`,viewer,'PATCH',{name:'越权'},403);
 const h=await request('/inventory/houses',adminA,'POST',{unitId:unit.id,roomNo:'101',areaHundredths:10000,status:'vacant',owners:[]},201);
 await request(`/houses/${h.id}`,adminA,'PATCH',{unitId:unit.id,roomNo:'101',areaHundredths:10000,status:'normal',owners:[{name:'后补业主',phone:'13998765432'}]},200);
 const saved=(await request('/inventory',adminA)).houses.find(r=>r.id===h.id);
 assert.equal(saved.community_name,'新名称小区');assert.equal(saved.building_name,'新楼栋');assert.equal(saved.unit_name,'东单元');assert.equal(saved.owners[0].name,'后补业主');
});
test('跨物业及非名下账单不能支付；并发创建订单只能有一笔占款',async()=>{
 await createPayment(['demo-b-bill-1']).then(()=>assert.fail('不能创建跨租户支付'),e=>assert.match(e.message,/记录不存在|404/));
 await request('/payments',ownerA,'POST',{billIds:['demo-a-bill-3'],channel:'wechat',idempotencyKey:'not-my-house'},404);
 const results=await Promise.all([0,1].map(()=>fetch(base+'/payments',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${ownerA}`},body:JSON.stringify({billIds:['demo-a-bill-1'],channel:'wechat',idempotencyKey:crypto.randomUUID()})})));
 assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
 const payment=await results.find(r=>r.status===201).json();
 await request(`/payments/${payment.id}/close`,ownerA,'POST',undefined,201);
});
test('支付幂等键绑定请求，校验金额/商户，重复通知不会重复记账',async()=>{
 const p=await createPayment(['demo-a-bill-1'],'payment-unique-key');
 assert.equal((await createPayment(['demo-a-bill-1'],'payment-unique-key')).id,p.id);
 await request('/payments',ownerA,'POST',{billIds:['demo-a-bill-2'],channel:'wechat',idempotencyKey:'payment-unique-key'},409);
 await complete(p,400,{amountCents:p.amount_cents+1});
 await complete(p,400,{merchantNo:'DEMO-demo-b-wechat'});
 await request(`/payments/${p.id}/demo-complete`,ownerB,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:'foreign'},404);
 await Promise.all([complete(p),complete(p)]);
 assert.equal((await request(`/payments/${p.id}/items`,adminA)).length,1);
 assert.equal((await request(`/payments/${p.id}/items`,adminB)).length,0);
 assert.equal((await request(`/payments/${p.id}/items`,ownerB)).length,0);
 await request(`/payments/${p.id}/items`,viewer,'GET',undefined,403);
 const b=await bill('demo-a-bill-1');assert.equal(b.paid_cents,p.amount_cents);assert.equal(b.status,'paid');
 await request(`/bills/${b.id}/void`,adminA,'POST',{reason:'不允许作废'},400);
});
test('退款占额防超退；审核不扣钱，成功回调幂等回写；失败释放占额',async()=>{
 const p=(await request('/payments',ownerA)).find(p=>p.status==='paid');
 const amount=Math.floor(p.amount_cents/2);
 const body={paymentId:p.id,billId:'demo-a-bill-1',amountCents:amount,reason:'费用核对退回'};
 const r=await request('/refunds',ownerA,'POST',body,201);
 await request('/refunds',ownerA,'POST',{...body,amountCents:p.amount_cents},409);
 await request(`/refunds/${r.id}/review`,adminB,'POST',{approve:true,note:'跨租户审核'},404);
 await request(`/refunds/${r.id}/review`,viewer,'POST',{approve:true,note:'越权审核'},403);
 await request(`/refunds/${r.id}/review`,adminA,'POST',{approve:true,note:'核对通过'},201);
 assert.equal((await bill('demo-a-bill-1')).paid_cents,p.amount_cents);
 const completeBody={success:true,refundNo:`R-${r.id}`};
 await Promise.all([request(`/refunds/${r.id}/demo-complete`,adminA,'POST',completeBody,201),request(`/refunds/${r.id}/demo-complete`,adminA,'POST',completeBody,201)]);
 const b=await bill('demo-a-bill-1');assert.equal(b.paid_cents,p.amount_cents-amount);assert.equal(b.refunded_cents,amount);assert.equal(b.status,'partial');assert.equal(b.outstanding_cents,amount);
 const failed=await request('/refunds',ownerA,'POST',{...body,amountCents:b.paid_cents},201);
 await request(`/refunds/${failed.id}/review`,adminA,'POST',{approve:true,note:'审核通过'},201);
 await request(`/refunds/${failed.id}/demo-complete`,adminA,'POST',{success:false,refundNo:'FAIL'},201);
 assert.equal((await bill(b.id)).paid_cents,b.paid_cents);
 const last=await request('/refunds',ownerA,'POST',{...body,amountCents:b.paid_cents},201);
 await request(`/refunds/${last.id}/review`,adminA,'POST',{approve:true,note:'再次审核通过'},201);
 await request(`/refunds/${last.id}/demo-complete`,adminA,'POST',{success:true,refundNo:'FINAL'},201);
 assert.equal((await bill(b.id)).status,'refunded');assert.equal((await bill(b.id)).paid_cents,0);
});
test('关闭及超时支付不入账，作废仅逻辑删除并保留审计',async()=>{
 const p=await createPayment(['demo-a-bill-2']);
 const db=new DatabaseSync(dbPath);db.prepare('UPDATE payments SET expires_at=? WHERE property_id=? AND id=?').run('2000-01-01T00:00:00.000Z','demo-a',p.id);db.close();
 await complete(p,409);await request(`/payments/${p.id}/close`,ownerA,'POST',undefined,201);await complete(p,409);
 await request('/bills/demo-a-bill-8/void',adminA,'POST',{reason:'本期暂停收费'},201);
 assert.equal(await bill('demo-a-bill-8'),undefined);
 const logs=await request('/audit',adminA);assert.ok(logs.some(l=>l.action==='bill.void'&&l.entity_id==='demo-a-bill-8'));
 assert.ok(logs.every(l=>l.property_id==='demo-a'&&!l.after_json.includes('password')));
 const direct=new DatabaseSync(dbPath);assert.equal(direct.prepare('SELECT status FROM bills WHERE property_id=? AND id=?').get('demo-a','demo-a-bill-8').status,'void');direct.close();
});
test('房屋更新保存前后审计，历史账单快照保持不变',async()=>{
 const before=await bill('demo-a-bill-3');
 await request('/houses/demo-a-house-3',adminA,'PATCH',{unitId:'demo-a-unit-1',roomNo:'201',areaHundredths:12500,status:'normal',owners:[{name:'新业主',phone:'13912345678'},{name:'共同业主',phone:'13912345679'}]},200);
 const after=await bill('demo-a-bill-3');assert.equal(after.area_hundredths,before.area_hundredths);assert.equal(after.owner_snapshot,before.owner_snapshot);
 const log=(await request('/audit',adminA)).find(l=>l.action==='inventory.update.house');assert.ok(JSON.parse(log.before_json).owners.length);assert.equal(JSON.parse(log.after_json).owners.length,2);
});

test('房屋编辑仅按用户选择同步同单元和所选楼栋的同户号尾数面积',async()=>{
 const setup=await request('/inventory/setup',adminA,'POST',{community:{name:'面积同步验证小区',address:'测试地址'},buildingNames:['1栋','2栋'],unitNames:['1单元'],houses:{floorStart:1,floorEnd:2,homesPerFloor:1,digits:2,areaHundredths:8000,status:'vacant'},duplicatePolicy:'skip'},201);
 let inv=await request('/inventory',adminA);const building1=inv.buildings.find(b=>b.community_id===setup.communityId&&b.name==='1栋'),building2=inv.buildings.find(b=>b.community_id===setup.communityId&&b.name==='2栋'),unit1=inv.units.find(u=>u.building_id===building1.id),unit2=inv.units.find(u=>u.building_id===building2.id),source=inv.houses.find(h=>h.unit_id===unit1.id&&h.room_no==='101');
 await request(`/houses/${source.id}`,adminA,'PATCH',{unitId:unit1.id,roomNo:'101',areaHundredths:12345,status:'vacant',owners:[]},200);
 inv=await request('/inventory',adminA);assert.equal(inv.houses.find(h=>h.id===source.id).area_hundredths,12345);assert.equal(inv.houses.find(h=>h.unit_id===unit1.id&&h.room_no==='201').area_hundredths,8000);assert.equal(inv.houses.find(h=>h.unit_id===unit2.id&&h.room_no==='101').area_hundredths,8000);
 const synced=await request(`/houses/${source.id}`,adminA,'PATCH',{unitId:unit1.id,roomNo:'101',areaHundredths:15678,status:'vacant',owners:[],areaSync:{sameUnit:true,buildingIds:[building2.id]}},200);
 assert.equal(synced.syncedCount,3);inv=await request('/inventory',adminA);assert.ok(inv.houses.filter(h=>['101','201'].includes(h.room_no)&&[unit1.id,unit2.id].includes(h.unit_id)).every(h=>h.area_hundredths===15678));
});
test('报表金额口径一致，导出为可读取的 XLSX 且租户隔离',async()=>{
 const stats=await request('/dashboard',adminA);assert.equal(stats.receivable_cents-stats.paid_cents,stats.outstanding_cents);
 const rows=await request('/reports/summary',adminA);assert.equal(rows.reduce((s,r)=>s+Number(r.paid_cents),0),stats.paid_cents);
 const response=await fetch(base+'/reports/export?kind=arrears',{headers:{Authorization:`Bearer ${adminA}`}});assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/spreadsheetml/);
 const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
 const sheet=workbook.worksheets[0];assert.ok(sheet.rowCount>1);assert.equal(sheet.getCell('B2').value,'云栖花园');
 await request('/reports/export?kind=paid',viewer,'GET',undefined,403);
});
test('停用商户立即使旧令牌失效，恢复后可访问',async()=>{
 await request('/platform/properties/demo-b',platform,'PATCH',{enabled:false},200);
 await request('/bills',adminB,'GET',undefined,401);
 await request('/auth/login',null,'POST',{propertyId:'demo-b',username:'admin',password:'DemoPass123!'},403);
 await request('/platform/properties/demo-b',platform,'PATCH',{enabled:true},200);
 assert.ok((await request('/bills',adminB)).length);
});

test('档案删除校验权限、租户与历史关联，空档案删除后保留审计',async()=>{
 const community=await request('/inventory/communities',adminA,'POST',{name:'删除验证小区',address:'测试地址'},201);
 await request(`/inventory/communities/${community.id}`,null,'DELETE',undefined,401);
 await request(`/inventory/communities/${community.id}`,viewer,'DELETE',undefined,403);
 await request(`/inventory/communities/${community.id}`,ownerA,'DELETE',undefined,403);
 await request(`/inventory/communities/${community.id}`,platform,'DELETE',undefined,403);
 await request(`/inventory/communities/${community.id}`,adminB,'DELETE',undefined,404);
 await request(`/inventory/toString/${community.id}`,adminA,'DELETE',undefined,400);
 const building=await request('/inventory/buildings',adminA,'POST',{communityId:community.id,name:'测试楼栋',unitCount:1},201);
 const unit=(await request('/inventory',adminA)).units.find(u=>u.building_id===building.id);
 const house=await request('/inventory/houses',adminA,'POST',{unitId:unit.id,roomNo:'101',areaHundredths:10000,status:'normal',owners:[{name:'测试业主',phone:'13922223333'}]},201);
 await request('/inventory/houses/demo-a-house-1',adminA,'DELETE',undefined,409);
 await request('/inventory/houses/demo-a-house-8',adminA,'DELETE',undefined,409);
 await request('/inventory/fees/demo-a-property',adminA,'DELETE',undefined,409);
 const fee=await request('/inventory/fees',adminA,'POST',{name:'删除验证收费项目',cycle:'month',basis:'flat',unitPriceCents:100},201);
 await request(`/inventory/fees/${fee.id}`,adminA,'DELETE');
 await request(`/inventory/houses/${house.id}`,adminA,'DELETE');
 await request(`/inventory/houses/${house.id}`,adminA,'DELETE',undefined,404);
 const db=new DatabaseSync(dbPath);
 assert.equal(db.prepare('SELECT COUNT(*) AS count FROM house_owners WHERE property_id=? AND house_id=?').get('demo-a',house.id).count,0);
 db.close();
 await request(`/inventory/units/${unit.id}`,adminA,'DELETE');
 assert.equal((await request('/inventory',adminA)).buildings.find(b=>b.id===building.id).unit_count,0);
 await request(`/inventory/buildings/${building.id}`,adminA,'DELETE');
 await request(`/inventory/communities/${community.id}`,adminA,'DELETE');
 const inv=await request('/inventory',adminA);
 assert.ok(!inv.communities.some(c=>c.id===community.id));
 assert.ok(inv.houses.some(h=>h.id==='demo-a-house-1'));
 const log=(await request('/audit',adminA)).find(l=>l.action==='inventory.delete.houses'&&l.entity_id===house.id);
 assert.equal(JSON.parse(log.before_json).room_no,'101');
 assert.equal(JSON.parse(log.before_json).owners[0].name,'测试业主');
 assert.deepEqual(JSON.parse(log.before_json).bindings,[]);
 assert.equal(JSON.parse(log.after_json),null);
 const cascade=await request('/inventory/setup',adminA,'POST',{community:{name:'级联删除小区',address:'测试地址'},buildingNames:['1栋'],unitNames:['1单元'],houses:{floorStart:1,floorEnd:1,homesPerFloor:1,digits:2,areaHundredths:8000,status:'vacant'},duplicatePolicy:'skip'},201);
 const cascadeImpact=await request(`/inventory/communities/${cascade.communityId}/delete-impact`,adminA);
 assert.equal(cascadeImpact.canDelete,true);assert.equal(cascadeImpact.houses,1);assert.equal(cascadeImpact.bills,0);
 await request(`/inventory/communities/${cascade.communityId}`,adminA,'DELETE');
 const afterCascade=await request('/inventory',adminA);
 assert.ok(!afterCascade.communities.some(c=>c.id===cascade.communityId));assert.ok(!afterCascade.buildings.some(b=>b.community_id===cascade.communityId));assert.ok(!afterCascade.houses.some(h=>h.community_id===cascade.communityId));
});
test('结构树删除预检允许级联清理无历史账单档案，历史账单仍阻止删除',async()=>{
 const existing=await request('/inventory',adminA);
 const historical=await request(`/inventory/communities/demo-a-community/delete-impact`,adminA);
 assert.equal(historical.canDelete,false);
 assert.ok(historical.buildings>0&&historical.houses>0&&historical.bills>0);
 assert.match(historical.recommendation,/历史账单/);
 await request('/inventory/communities/demo-a-community/empty-tree',adminA,'DELETE',undefined,409);
 const empty=await request('/inventory/setup',adminA,'POST',{community:{name:'安全删除空结构小区',address:'测试地址'},buildingNames:['空楼栋'],unitNames:['空单元'],duplicatePolicy:'skip'},201);
 const emptyImpact=await request(`/inventory/communities/${empty.communityId}/delete-impact`,adminA);
 assert.equal(emptyImpact.canDelete,true);
 assert.deepEqual(await request(`/inventory/communities/${empty.communityId}/empty-tree`,adminA,'DELETE',undefined,200),{id:empty.communityId,buildings:1,units:1});
 assert.equal((await request('/inventory',adminA)).communities.some(c=>c.id===empty.communityId),false);
 const houseImpact=await request('/inventory/houses/demo-a-house-1/delete-impact',adminA);
 assert.equal(houseImpact.bills,1);assert.equal(houseImpact.canDelete,false);
 await request('/inventory/communities/demo-a-community/delete-impact',adminB,'GET',undefined,404);
 assert.ok(existing.communities.some(c=>c.id==='demo-a-community'));
});
test('生产环境拒绝启用演示模式，不允许暴露模拟交易',async()=>{
 const result=await new Promise((resolve,reject)=>{
   const child=spawn(process.execPath,['dist/main.js'],{env:{...process.env,NODE_ENV:'production',DEMO_MODE:'true',DATABASE_MODE:'sqlite',SQLITE_PATH:join(folder,'blocked.sqlite'),JWT_SECRET:'test-production-guard-secret-1234567890',REDIS_URL:''},stdio:['ignore','pipe','pipe']});
   let log='';child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
   const timer=setTimeout(()=>{child.kill();reject(new Error('生产模式拦截未及时退出'));},15000);
   child.on('error',reject);child.on('exit',code=>{clearTimeout(timer);resolve({code,log});});
 });
 assert.notEqual(result.code,0);assert.match(result.log,/生产环境必须关闭 DEMO_MODE/);
});
