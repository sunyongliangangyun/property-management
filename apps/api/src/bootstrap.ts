import 'dotenv/config';
import { z } from 'zod';
import { Db } from './db';
import { id, now, phone, str } from './common';
import { passwordHash } from './auth';
async function bootstrap() {
  if(process.env.DATABASE_MODE!=='mysql'||process.env.DEMO_MODE==='true') throw new Error('初始化仅允许 MySQL 且必须关闭 DEMO_MODE');
  const d=z.object({username:str.max(80),name:str.max(80),phone,password:z.string().min(12).max(128).regex(/[a-zA-Z]/).regex(/\d/)}).parse({username:process.env.BOOTSTRAP_USERNAME,name:process.env.BOOTSTRAP_NAME,phone:process.env.BOOTSTRAP_PHONE,password:process.env.BOOTSTRAP_PASSWORD});
  const db=new Db();
  try {
    const hash=await passwordHash(d.password);
    await db.transaction(async tx=>{
      if((await tx.query('SELECT id FROM properties WHERE property_id=?',['platform'])).length) throw new Error('平台已初始化，拒绝覆盖');
      await tx.run('INSERT INTO properties (property_id,id,name,contact,phone,enabled,created_at) VALUES (?,?,?,?,?,1,?)',['platform','platform','平台管理',d.name,d.phone,now()]);
      await tx.run('INSERT INTO roles (property_id,id,name,permissions) VALUES (?,?,?,?)',['platform','admin','平台管理员',JSON.stringify(['platform:read','merchant:manage','platform:account'])]);
      await tx.run('INSERT INTO users (property_id,id,username,name,phone,password_hash,kind,role_id) VALUES (?,?,?,?,?,?,?,?)',['platform',id(),d.username,d.name,d.phone,hash,'platform','admin']);
    });
    console.log('平台初始化完成；使用物业编号 platform 登录。');
  } finally {await db.onModuleDestroy();}
}
bootstrap().catch(()=>{console.error('平台初始化失败：请检查数据库结构、环境参数及是否已初始化。');process.exitCode=1;});
