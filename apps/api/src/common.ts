import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Sql } from './db';
export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const permissions = ['dashboard:read','inventory:read','inventory:write','billing:read','billing:write','payment:read','refund:read','refund:apply','refund:review','report:read','audit:read','account:manage'] as const;
export type Actor = { property_id: string; id: string; kind: 'platform'|'admin'|'owner'; name: string; phone: string; permissions: string[]; identity_id?: string; residence_house_id?: string; resident_session?: boolean };
export const str = z.string().trim().min(1).max(120);
export const cents = z.number().int().positive().max(1_000_000_000);
export const phone = z.string().regex(/^1\d{10}$/, '请输入11位手机号');
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException(result.error.issues.map(x => `${x.path.join('.')}: ${x.message}`).join('；'));
  return result.data;
}
export function allow(a: Actor, permission: string) {
  if (a.kind !== 'admin' || !a.permissions.includes(permission)) throw new ForbiddenException('没有此操作权限');
}
export function owner(a: Actor) { if (a.kind !== 'owner') throw new ForbiddenException('仅业主可操作'); }
export async function get(tx: Sql, table: string, property: string, key: string, lock = false) {
  // table 只能由服务端固定字符串传入，不能使用请求参数作为表名。
  const [row] = await tx.query(`SELECT * FROM ${table} WHERE property_id=? AND id=?${lock ? tx.lock : ''}`, [property, key]);
  if (!row) throw new NotFoundException('记录不存在'); return row;
}
export async function audit(tx: Sql, a: Actor, action: string, entity: string, before: unknown, after: unknown, tenant = a.property_id) {
  await tx.run('INSERT INTO audit_logs (property_id,id,actor_id,action,entity_id,before_json,after_json,created_at) VALUES (?,?,?,?,?,?,?,?)',
    [tenant,id(),a.id,action,entity,JSON.stringify(before),JSON.stringify(after),now()]);
}
export async function owns(tx: Sql, a: Actor, house: string) {
  if (a.kind !== 'owner') throw new ForbiddenException('仅业主可操作');
  if(a.resident_session || (a.residence_house_id && a.residence_house_id!==house))throw new NotFoundException('请先选择已认证的住宅');
  const rows = a.identity_id
    ? await tx.query('SELECT id FROM residence_bindings WHERE property_id=? AND house_id=? AND identity_id=? AND user_id=? AND status=?',[a.property_id,house,a.identity_id,a.id,'approved'])
    : await tx.query('SELECT id FROM house_owners WHERE property_id=? AND house_id=? AND phone=?', [a.property_id,house,a.phone]);
  if (!rows.length) throw new NotFoundException('记录不存在');
}
export function billStatus(total: number, paid: number, refunded: number) {
  return paid >= total ? 'paid' : paid > 0 ? 'partial' : refunded > 0 ? 'refunded' : 'unpaid';
}
