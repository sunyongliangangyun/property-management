import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';

let server,folder,base,dbPath,admin,other,viewer,owner,platform,fee,community,house;
const standard={cycle:'year',basis:'area',unitPriceCents:360,enabled:true};
async function request(path,token,method='GET',body,expected=200) {
  const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();assert.equal(response.status,expected,JSON.stringify(data));return data;
}
const config=(communityId=community)=>`/inventory/fees/${fee}/communities/${communityId}`;
const generate=(houseIds,period,expected=201)=>request('/bills/generate',admin,'POST',{feeItemId:fee,houseIds,period,dueDate:'2030-12-31'},expected);
before(async()=>{
  folder=await mkdtemp(join(tmpdir(),'community-fees-'));dbPath=join(folder,'test.sqlite');
  // 模拟升级前已有的数据库：启动后应补表，并保留已有档案。
  const db=new DatabaseSync(dbPath);
  db.exec((await readFile('schema.sql','utf8')).replace(/CREATE TABLE IF NOT EXISTS community_fee_settings \([\s\S]*?\);/,''));
  db.prepare('INSERT INTO properties (property_id,id,name,contact,phone,created_at) VALUES (?,?,?,?,?,?)').run('legacy','legacy','既有物业','管理员','13899990000','2026-01-01');
  db.prepare('INSERT INTO fee_items (property_id,id,name,cycle,basis,unit_price_cents) VALUES (?,?,?,?,?,?)').run('legacy','old-fee','原收费项目','year','flat',500);
  db.close();
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  base=`http://127.0.0.1:${port}/api`;let output='';
  server=spawn(process.execPath,['dist/main.js'],{env:{...process.env,PORT:String(port),DATABASE_MODE:'sqlite',SQLITE_PATH:dbPath,DEMO_MODE:'true',NODE_ENV:'test',JWT_SECRET:'community-fee-tests-secret-1234567890',REDIS_URL:''},stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',c=>output+=c);server.stderr.on('data',c=>output+=c);
  let ready=false;
  for(let i=0;i<200;i++){try{if((await fetch(base+'/health')).ok){ready=true;break;}}catch{}if(server.exitCode!==null)throw new Error(output);await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,output);
  const login=(propertyId,username)=>request('/auth/login',null,'POST',{propertyId,username,password:'DemoPass123!'},201).then(r=>r.token);
  [admin,other,viewer,owner,platform]=await Promise.all([login('demo-a','admin'),login('demo-b','admin'),login('demo-a','viewer'),login('demo-a','owner'),login('platform','admin')]);
  fee=(await request('/inventory/fees',admin,'POST',{name:'小区收费测试',...standard},201)).id;
  community=(await request('/inventory/communities',admin,'POST',{name:'个性化小区',address:'测试地址'},201)).id;
  const building=(await request('/inventory/buildings',admin,'POST',{communityId:community,name:'测试楼',unitCount:1},201)).id;
  const unit=(await request('/inventory',admin)).units.find(u=>u.building_id===building).id;
  house=(await request('/inventory/houses',admin,'POST',{unitId:unit,roomNo:'101',areaHundredths:12345,status:'normal',owners:[{name:'业主',phone:'13999990000'}]},201)).id;
});
after(async()=>{if(server&&server.exitCode===null)await new Promise(resolve=>{server.once('exit',resolve);server.kill();});if(folder)await rm(folder,{recursive:true,force:true});});

test('既有 SQLite 自动补表且不更改原收费项目',()=>{
  const db=new DatabaseSync(dbPath);
  assert.equal(db.prepare("SELECT unit_price_cents FROM fee_items WHERE property_id='legacy' AND id='old-fee'").get().unit_price_cents,500);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='community_fee_settings'").get());db.close();
});

test('统一继承、小区覆盖、修改后快照及恢复统一',async()=>{
  await generate(['demo-a-house-3',house],'2030');
  let bills=await request('/bills',admin);
  const original=bills.find(b=>b.fee_item_id===fee&&b.house_id===house&&b.period==='2030');
  assert.equal(original.amount_cents,44442);
  await request(config(),admin,'PATCH',{mode:'custom',cycle:'month',basis:'flat',unitPriceCents:8800,enabled:true});
  await generate([house],'2031',400);
  const customBill=(await generate([house],'2030-11')).ids[0];
  await request(`/inventory/fees/${fee}`,admin,'PATCH',{name:'小区收费测试',...standard,unitPriceCents:500});
  assert.equal((await request('/inventory',admin)).communityFees.find(f=>f.fee_item_id===fee).unit_price_cents,8800);
  await generate(['demo-a-house-3'],'2031');
  bills=await request('/bills',admin);
  assert.equal(bills.find(b=>b.id===customBill).amount_cents,8800);
  assert.equal(bills.find(b=>b.id===original.id).amount_cents,44442);
  assert.equal(bills.find(b=>b.fee_item_id===fee&&b.house_id==='demo-a-house-3'&&b.period==='2031').unit_price_cents,500);
  await request(config(),admin,'PATCH',{mode:'inherit'});
  await generate([house],'2032');
  assert.equal((await request('/bills',admin)).find(b=>b.fee_item_id===fee&&b.house_id===house&&b.period==='2032').amount_cents,61725);
  const log=(await request('/audit',admin)).find(l=>l.entity_id===customBill&&l.action==='bill.create');
  assert.equal(JSON.parse(log.after_json).standardSource,'custom');
  assert.equal(JSON.parse(log.after_json).basis,'flat');
});

test('停用仅影响对应标准，跨小区混合开单失败整批回滚',async()=>{
  await request(config(),admin,'PATCH',{mode:'custom',...standard,enabled:false});
  await generate(['demo-a-house-3',house],'2033',400);
  assert.equal((await request('/bills',admin)).filter(b=>b.fee_item_id===fee&&b.period==='2033').length,0);
  await request(`/inventory/fees/${fee}`,admin,'PATCH',{name:'小区收费测试',...standard,enabled:false});
  await request(config(),admin,'PATCH',{mode:'custom',...standard,enabled:true});
  await generate([house],'2034');
  await generate(['demo-a-house-3'],'2034',400);
});

test('配置接口校验权限、参数、租户及复合外键',async()=>{
  for(const token of [viewer,owner,platform])await request(config(),token,'PATCH',{mode:'inherit'},403);
  await request(config(),null,'PATCH',{mode:'inherit'},401);
  await request(config(),other,'PATCH',{mode:'inherit'},404);
  await request(config('demo-b-community'),admin,'PATCH',{mode:'custom',...standard},404);
  await request(config(),admin,'PATCH',{mode:'custom',...standard,unitPriceCents:0},400);
  await request(config(),admin,'PATCH',{mode:'inherit',property_id:'demo-b'},400);
  await request(`/inventory/fees/${fee}`,viewer,'PATCH',{name:'篡改',...standard},403);
  await request(`/inventory/fees/${fee}`,other,'PATCH',{name:'篡改',...standard},404);
  const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON');
  assert.throws(()=>db.prepare('INSERT INTO community_fee_settings (property_id,fee_item_id,community_id,cycle,basis,unit_price_cents,enabled) VALUES (?,?,?,?,?,?,?)').run('demo-a',fee,'demo-b-community','year','flat',100,1),/FOREIGN KEY/);db.close();
});

test('空收费项目和小区删除时清理个性化配置，历史账单仍阻止删除',async()=>{
  const emptyFee=(await request('/inventory/fees',admin,'POST',{name:'待删除项目',...standard},201)).id;
  await request(`/inventory/fees/${emptyFee}/communities/${community}`,admin,'PATCH',{mode:'custom',...standard});
  await request(`/inventory/fees/${emptyFee}`,admin,'DELETE');
  const emptyCommunity=(await request('/inventory/communities',admin,'POST',{name:'待删除小区',address:'测试'},201)).id;
  await request(config(emptyCommunity),admin,'PATCH',{mode:'custom',...standard});
  await request(`/inventory/communities/${emptyCommunity}`,admin,'DELETE');
  await request(`/inventory/fees/${fee}`,admin,'DELETE',undefined,409);
  const inv=await request('/inventory',admin);
  assert.ok(!inv.communityFees.some(s=>s.fee_item_id===emptyFee||s.community_id===emptyCommunity));
});
