import { Db } from './db';
import { now, permissions } from './common';
import { passwordHash } from './auth';
export async function seed(db: Db) {
  if(process.env.DEMO_MODE!=='true') return;
  if((await db.query('SELECT id FROM properties WHERE property_id=?',['platform'])).length) return;
  const hash=await passwordHash('DemoPass123!');
  await db.transaction(async tx=>{
    for(const [p,name,phone] of [['platform','平台管理','13800000000'],['demo-a','绿城物业','13800000001'],['demo-b','安居物业','13800000002']]) {
      await tx.run('INSERT INTO properties (property_id,id,name,contact,phone,enabled,created_at) VALUES (?,?,?,?,?,1,?)',[p,p,name,'管理员',phone,now()]);
      const platform=p==='platform';
      await tx.run('INSERT INTO roles (property_id,id,name,permissions) VALUES (?,?,?,?)',[p,'admin',platform?'平台超级管理员':'物业管理员',JSON.stringify(platform?['platform:read','merchant:manage','platform:account']:permissions)]);
      await tx.run('INSERT INTO users (property_id,id,username,name,phone,password_hash,kind,role_id) VALUES (?,?,?,?,?,?,?,?)',[p,`${p}-admin`,'admin',`${name}管理员`,phone,hash,platform?'platform':'admin','admin']);
      if(platform) continue;
      await tx.run('INSERT INTO roles (property_id,id,name,permissions) VALUES (?,?,?,?)',[p,'owner','业主','[]']);
      await tx.run('INSERT INTO roles (property_id,id,name,permissions) VALUES (?,?,?,?)',[p,'viewer','档案只读',JSON.stringify(['inventory:read'])]);
      await tx.run('INSERT INTO users (property_id,id,username,name,phone,password_hash,kind,role_id) VALUES (?,?,?,?,?,?,?,?)',[p,`${p}-owner`,'owner','陈业主',p==='demo-a'?'13900000001':'13900000002',hash,'owner','owner']);
      await tx.run('INSERT INTO users (property_id,id,username,name,phone,password_hash,kind,role_id) VALUES (?,?,?,?,?,?,?,?)',[p,`${p}-viewer`,'viewer','档案专员',p==='demo-a'?'13700000001':'13700000002',hash,'admin','viewer']);
      await tx.run('INSERT INTO communities (property_id,id,name,address) VALUES (?,?,?,?)',[p,`${p}-community`,p==='demo-a'?'云栖花园':'锦绣家园',p==='demo-a'?'杭州市西湖区文一路168号':'杭州市余杭区良睦路88号']);
      await tx.run('INSERT INTO buildings (property_id,id,community_id,name,unit_count) VALUES (?,?,?,?,?)',[p,`${p}-building`,`${p}-community`,'1幢',2]);
      for(let n=1;n<=2;n++) await tx.run('INSERT INTO units (property_id,id,building_id,name) VALUES (?,?,?,?)',[p,`${p}-unit-${n}`,`${p}-building`,`${n}单元`]);
      const fees=[['property','物业管理费','year','area',360],['public','公摊水电费','quarter','flat',18000],['parking','车位管理费','month','flat',12000]];
      for(const [key,name,cycle,basis,price] of fees) await tx.run('INSERT INTO fee_items (property_id,id,name,cycle,basis,unit_price_cents) VALUES (?,?,?,?,?,?)',[p,`${p}-${key}`,name,cycle,basis,price]);
      for(let n=1;n<=8;n++) {
        const house=`${p}-house-${n}`,room=`${Math.ceil(n/2)}0${n%2===1?1:2}`,area=8800+n*450;
        const ownerPhone=n<=2?(p==='demo-a'?'13900000001':'13900000002'):`13600000${String(n).padStart(3,'0')}`;
        await tx.run('INSERT INTO houses (property_id,id,unit_id,room_no,area_hundredths,status) VALUES (?,?,?,?,?,?)',[p,house,`${p}-unit-${n<=4?1:2}`,room,area,n===8?'vacant':'normal']);
        await tx.run('INSERT INTO house_owners (property_id,id,house_id,name,phone) VALUES (?,?,?,?,?)',[p,`${house}-owner`,house,n<=2?'陈业主':`业主${n}`,ownerPhone]);
        await tx.run('INSERT INTO bills (property_id,id,house_id,fee_item_id,period,area_hundredths,unit_price_cents,owner_snapshot,amount_cents,status,due_date,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',[p,`${p}-bill-${n}`,house,`${p}-property`,'2026',area,360,JSON.stringify([{name:n<=2?'陈业主':`业主${n}`,phone:ownerPhone}]),Math.round(area*360/100),'unpaid','2026-12-31',now()]);
      }
      for(const channel of ['wechat','alipay']) await tx.run('INSERT INTO merchant_accounts (property_id,id,channel,merchant_no,app_id,credential_ref) VALUES (?,?,?,?,?,?)',[p,`${p}-${channel}`,channel,`DEMO-${p}-${channel}`,'DEMO-APP','demo-only']);
    }
  });
}
