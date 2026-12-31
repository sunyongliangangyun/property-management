import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Db } from './db';
async function migrate() {
  const db=new Db();
  try {
    const sql=readFileSync(resolve(__dirname,'../migrations/003-cash-receipts.sql'),'utf8').replace(/^--.*$/gm,'');
    for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await db.run(statement);
    console.log('现场现金收款台账已就绪；原账单及在线支付流水未修改。');
  }finally{await db.onModuleDestroy();}
}
migrate().catch(()=>{console.error('现金台账迁移失败，请检查数据库权限及表结构。');process.exitCode=1;});
