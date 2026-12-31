import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Db } from './db';
async function migrate() {
  const db=new Db();
  try {
    const sql=readFileSync(resolve(__dirname,'../migrations/001-owner-residences.sql'),'utf8').replace(/^--.*$/gm,'');
    for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await db.run(statement);
    console.log('业主授权与住宅绑定表已就绪；原有数据未清空。');
  }finally{await db.onModuleDestroy();}
}
migrate().catch(()=>{console.error('迁移失败，请检查数据库权限和现有表结构。');process.exitCode=1;});
