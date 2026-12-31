import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Db } from './db';
async function migrate() {
  const db=new Db();
  try {
    const sql=readFileSync(resolve(__dirname,'../migrations/002-community-fees.sql'),'utf8').replace(/^--.*$/gm,'');
    for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await db.run(statement);
    console.log('小区收费配置表已就绪；原有收费标准和账单未改变。');
  }finally{await db.onModuleDestroy();}
}
migrate().catch(()=>{console.error('迁移失败，请检查数据库权限和现有表结构。');process.exitCode=1;});
