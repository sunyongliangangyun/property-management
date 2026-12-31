import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createPool, Pool, PoolConnection } from 'mysql2/promise';

export type Row = Record<string, any>;
export interface Sql { query(sql: string, args?: any[]): Promise<Row[]>; run(sql: string, args?: any[]): Promise<void>; lock: string }

@Injectable()
export class Db implements Sql, OnModuleDestroy {
  private sqlite?: DatabaseSync;
  private mysql?: Pool;
  private queue: Promise<unknown> = Promise.resolve();
  readonly lock: string;
  constructor() {
    const mode = process.env.DATABASE_MODE || 'sqlite';
    if (mode === 'mysql') {
      if (!process.env.MYSQL_URL) throw new Error('MySQL 模式需要 MYSQL_URL');
      this.mysql = createPool({ uri: process.env.MYSQL_URL, connectionLimit: 10, supportBigNumbers: true });
      this.lock = ' FOR UPDATE';
    } else {
      // SQLite 仅供单进程本地演示；生产明确要求 MySQL 和 Redis。
      if (process.env.DEMO_MODE !== 'true') throw new Error('SQLite 只允许 DEMO_MODE=true');
      const path = resolve(process.env.SQLITE_PATH || './data/demo.sqlite');
      mkdirSync(dirname(path), { recursive: true });
      this.sqlite = new DatabaseSync(path);
      this.sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
      if (!(this.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='properties'").get())) {
        this.sqlite.exec(readFileSync(resolve(__dirname, '../schema.sql'), 'utf8'));
      }
      this.sqlite.exec(readFileSync(resolve(__dirname, '../migrations/001-owner-residences.sql'), 'utf8'));
      this.sqlite.exec(readFileSync(resolve(__dirname, '../migrations/002-community-fees.sql'), 'utf8'));
      this.sqlite.exec(readFileSync(resolve(__dirname, '../migrations/003-cash-receipts.sql'), 'utf8'));
      this.lock = '';
    }
  }
  async query(sql: string, args: any[] = []): Promise<Row[]> {
    if (this.sqlite) return this.queue.then(() => this.sqlite!.prepare(sql).all(...args) as Row[]);
    const [rows] = await this.mysql!.execute(sql, args); return rows as Row[];
  }
  async run(sql: string, args: any[] = []): Promise<void> {
    if (this.sqlite) { this.sqlite.prepare(sql).run(...args); return; }
    await this.mysql!.execute(sql, args);
  }
  async transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T> {
    if (this.mysql) {
      const conn: PoolConnection = await this.mysql.getConnection();
      try {
        await conn.beginTransaction();
        const result = await work({
          lock: this.lock,
          query: async (sql, args = []) => { const [rows] = await conn.execute(sql, args); return rows as Row[]; },
          run: async (sql, args = []) => { await conn.execute(sql, args); }
        });
        await conn.commit(); return result;
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    }
    // 序列化整笔演示事务，避免 await 期间另一请求插入同一 SQLite 连接。
    const job = this.queue.then(async () => {
      this.sqlite!.exec('BEGIN IMMEDIATE');
      const tx: Sql = {
        lock: '',
        query: async (sql, args = []) => this.sqlite!.prepare(sql).all(...args) as Row[],
        run: async (sql, args = []) => { this.sqlite!.prepare(sql).run(...args); }
      };
      try { const result = await work(tx); this.sqlite!.exec('COMMIT'); return result; }
      catch (e) { this.sqlite!.exec('ROLLBACK'); throw e; }
    });
    this.queue = job.catch(() => undefined); return job;
  }
  async onModuleDestroy() { this.sqlite?.close(); await this.mysql?.end(); }
}
