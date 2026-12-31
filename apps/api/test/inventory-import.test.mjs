import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import net from 'node:net';
import ExcelJS from 'exceljs';

let service,folder,base,admin,viewer;
async function request(path,token,method='GET',body,expected=200){
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json();assert.equal(response.status,expected,JSON.stringify(data));return data;
}
const login=(username)=>request('/auth/login',null,'POST',{propertyId:'demo-a',username,password:'DemoPass123!'},201).then(r=>r.token);
async function upload(token,workbook,expected=201){
 const body=await workbook.xlsx.writeBuffer();const response=await fetch(base+'/inventory/import',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},body});
 const result=await response.json();assert.equal(response.status,expected,JSON.stringify(result));return result;
}
function workbook(houseRows=[],ruleRows=[]){
 const book=new ExcelJS.Workbook();book.addWorksheet('房屋明细').addRows([
  ['小区名称','小区地址','楼栋名称','单元名称','房号','建筑面积(㎡)','房屋状态','业主姓名','业主手机号'],...houseRows
 ]);book.addWorksheet('房屋生成规则').addRows([
  ['小区名称','小区地址','楼栋名称','单元名称','楼层起','楼层止','每层户数','户号位数','默认面积(㎡)','默认状态'],...ruleRows
 ]);return book;
}
before(async()=>{
 folder=await mkdtemp(join(tmpdir(),'inventory-import-test-'));const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});base=`http://127.0.0.1:${port}/api`;
 service=spawn(process.execPath,['dist/main.js'],{env:{...process.env,PORT:String(port),NODE_ENV:'test',DEMO_MODE:'true',DATABASE_MODE:'sqlite',SQLITE_PATH:join(folder,'test.sqlite'),JWT_SECRET:'inventory-import-test-secret-1234567890',REDIS_URL:''},stdio:['ignore','pipe','pipe']});let output='';service.stdout.on('data',c=>output+=c);service.stderr.on('data',c=>output+=c);
 let started=false;for(let i=0;i<300;i++){try{if((await fetch(base+'/health')).ok){started=true;break;}}catch{}if(service.exitCode!==null)throw new Error(output);await new Promise(r=>setTimeout(r,100));}assert.ok(started,output);[admin,viewer]=await Promise.all([login('admin'),login('viewer')]);
});
after(async()=>{if(service?.exitCode===null)await new Promise(resolve=>{service.once('exit',resolve);service.kill();});await rm(folder,{recursive:true,force:true});});

test('模板下载、Excel 双工作表导入建档，按规则生成房屋并跳过重复项',async()=>{
 const template=await fetch(base+'/inventory/import-template',{headers:{Authorization:`Bearer ${admin}`}});assert.equal(template.status,200);assert.match(template.headers.get('content-type'),/spreadsheetml/);const parsed=new ExcelJS.Workbook();await parsed.xlsx.load(await template.arrayBuffer());assert.ok(parsed.getWorksheet('房屋明细'));assert.ok(parsed.getWorksheet('房屋生成规则'));assert.ok(parsed.getWorksheet('填写说明'));
 const direct=['导入小区','测试路1号','1栋','1单元','101',88.6,'正常','导入业主','13912345000'];
 const rule=['导入小区','测试路1号','1栋','1单元',1,2,2,2,88.6,'正常'];
 const result=await upload(admin,workbook([direct,direct],[rule]));assert.deepEqual([result.communities,result.buildings,result.units,result.houses,result.skipped],[1,1,1,4,2]);
 const inventory=await request('/inventory',admin);const houses=inventory.houses.filter(h=>h.community_name==='导入小区');assert.equal(houses.length,4);assert.deepEqual(houses.map(h=>h.room_no).sort(),['101','102','201','202']);assert.equal(houses.find(h=>h.room_no==='101').owners[0].phone,'13912345000');assert.equal(inventory.buildings.find(b=>b.name==='1栋'&&b.community_id===inventory.communities.find(c=>c.name==='导入小区').id).unit_count,1);
 const repeated=await upload(admin,workbook([direct],[rule]));assert.equal(repeated.houses,0);assert.equal(repeated.skipped,5);
});

test('权限、错误列和无效数据校验会阻止写入',async()=>{
 const template=await fetch(base+'/inventory/import-template',{headers:{Authorization:`Bearer ${admin}`}});assert.equal((await fetch(base+'/inventory/import-template')).status,401);
 const wrongHeader=workbook();wrongHeader.getWorksheet('房屋明细').getCell('A1').value='错误列';await upload(admin,wrongHeader,400);
 const book=workbook([['回滚小区','地址','楼栋','单元','101','', '空置','','']],[]);await upload(admin,book,400);
 const importResponse=await fetch(base+'/inventory/import',{method:'POST',headers:{Authorization:`Bearer ${viewer}`,'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},body:await workbook().xlsx.writeBuffer()});assert.equal(importResponse.status,403);
 const inventory=await request('/inventory',admin);assert.equal(inventory.communities.some(c=>c.name==='回滚小区'),false);
 assert.ok(template.ok);
});

test('Excel 规则按楼栋内单元顺序顺延每单元户号',async()=>{
 const rules=[
  ['分单元导入小区','测试地址','1栋','1单元',1,1,2,2,80,'空置'],
  ['分单元导入小区','测试地址','1栋','2单元',1,1,2,2,80,'空置']
 ];
 const result=await upload(admin,workbook([],rules));assert.equal(result.houses,4);
 const inventory=await request('/inventory',admin),building=inventory.buildings.find(b=>b.name==='1栋'&&b.community_id===inventory.communities.find(c=>c.name==='分单元导入小区').id),units=inventory.units.filter(u=>u.building_id===building.id).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
 assert.deepEqual(units.map(unit=>inventory.houses.filter(h=>h.unit_id===unit.id).map(h=>h.room_no).sort()),[['101','102'],['103','104']]);
});

test('Excel 导入不限制单次生成的房屋数量',async()=>{
 const rules=[['大批量导入小区','测试地址','1栋','1单元',1,200,11,2,80,'空置']];
 const result=await upload(admin,workbook([],rules));
 assert.equal(result.houses,2200);
});
