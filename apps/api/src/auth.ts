import { Inject, Injectable, UnauthorizedException, ForbiddenException, OnModuleDestroy } from '@nestjs/common';
import { compare, hash } from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from 'redis';
import { z } from 'zod';
import { Db } from './db';
import { Actor, parse, str, get } from './common';

@Injectable()
export class Auth implements OnModuleDestroy {
  private redis?: ReturnType<typeof createClient>;
  private attempts = new Map<string, { count: number; expires: number }>();
  readonly secret: string;
  constructor(@Inject(Db) private db: Db) {
    this.secret = process.env.JWT_SECRET || '';
    if (this.secret.length < 32) throw new Error('JWT_SECRET 至少32位，请配置 apps/api/.env');
    if (process.env.NODE_ENV === 'production' && (process.env.DEMO_MODE === 'true' || process.env.DATABASE_MODE !== 'mysql')) {
      throw new Error('生产环境必须关闭 DEMO_MODE 并使用 MySQL');
    }
  }
  async init() {
    if (process.env.REDIS_URL) {
      this.redis = createClient({ url: process.env.REDIS_URL });
      this.redis.on('error', e => console.error('Redis connection error:', e.message));
      await this.redis.connect();
    } else if (process.env.DEMO_MODE !== 'true') throw new Error('非演示环境必须配置 REDIS_URL');
  }
  async close() { if (this.redis?.isOpen) await this.redis.quit(); }
  async onModuleDestroy() { await this.close(); }
  async cached<T>(key:string,seconds:number,load:()=>Promise<T>):Promise<T> {
    const cached=await this.redis?.get(key);
    if(cached)return JSON.parse(cached) as T;
    const result=await load();
    if(this.redis)await this.redis.set(key,JSON.stringify(result),{EX:seconds});
    return result;
  }
  async limit(key:string,max=20) {
    let count:number;
    if(this.redis){count=await this.redis.incr(key);if(count===1)await this.redis.expire(key,900);}
    else{const previous=this.attempts.get(key);const value=previous&&previous.expires>Date.now()?previous:{count:0,expires:Date.now()+900000};count=++value.count;this.attempts.set(key,value);}
    if(count>max)throw new UnauthorizedException('操作过于频繁，请稍后重试');
  }
  issue(actor:Actor) {
    const token=jwt.sign({sub:actor.id,property_id:actor.property_id,...(actor.identity_id?{identity_id:actor.identity_id}:{}),...(actor.resident_session?{resident_session:true}:{}),...(actor.residence_house_id?{residence_house_id:actor.residence_house_id}:{})},this.secret,{expiresIn:'2h',issuer:'property-billing',audience:'property-clients'});
    return {token,user:actor,demo:process.env.DEMO_MODE==='true'};
  }
  async login(input: unknown, ip: string) {
    const data = parse(z.object({
      propertyId:z.string().trim().min(1,'请输入物业编号').max(120,'物业编号不能超过120个字符'),
      username:z.string().trim().min(1,'请输入账号').max(120,'账号不能超过120个字符'),
      password:z.string().min(1,'请输入密码').max(128,'密码不能超过128个字符')
    }).strict(), input);
    const key = `login:${ip}:${data.propertyId}:${data.username}`;
    // 非演示环境使用 Redis 限制登录频率；密码和令牌均不记录日志。
    let count: number;
    if (this.redis) { count = await this.redis.incr(key); if (count === 1) await this.redis.expire(key, 900); }
    else {
      const previous = this.attempts.get(key);
      const value = previous && previous.expires > Date.now() ? previous : { count: 0, expires: Date.now()+900000 };
      count = ++value.count; this.attempts.set(key, value);
      if (this.attempts.size > 10000) for (const [k,v] of this.attempts) if (v.expires <= Date.now()) this.attempts.delete(k);
    }
    if (count > 20) throw new UnauthorizedException('尝试次数过多，请15分钟后再试');
    const [user] = await this.db.query('SELECT * FROM users WHERE property_id=? AND username=? AND enabled=1', [data.propertyId,data.username]);
    if (!user || !(await compare(data.password, user.password_hash))) throw new UnauthorizedException('物业编号、账号或密码错误');
    const actor = await this.resolve(user.property_id, user.id);
    return this.issue(actor);
  }
  async authenticate(header?: string): Promise<Actor> {
    try {
      if (!header?.startsWith('Bearer ')) throw new Error();
      const claims = jwt.verify(header.slice(7), this.secret, { algorithms:['HS256'],issuer:'property-billing',audience:'property-clients' }) as jwt.JwtPayload;
      if (typeof claims.property_id !== 'string' || typeof claims.sub !== 'string') throw new Error();
      if(claims.resident_session===true) {
        if(claims.property_id!=='platform'||claims.identity_id!==claims.sub)throw new Error();
        const identity=await get(this.db,'owner_identities','platform',claims.sub);
        if(!identity.enabled)throw new Error();
        return {property_id:'platform',id:identity.id,kind:'owner',name:identity.name,phone:identity.verified_phone,permissions:[],identity_id:identity.id,resident_session:true};
      }
      const actor=await this.resolve(claims.property_id,claims.sub);
      if(claims.identity_id) {
        if(actor.kind!=='owner'||typeof claims.identity_id!=='string'||typeof claims.residence_house_id!=='string')throw new Error();
        const identity=await get(this.db,'owner_identities','platform',claims.identity_id);
        if(!identity.enabled)throw new Error();
        const bindings=await this.db.query('SELECT id FROM residence_bindings WHERE property_id=? AND identity_id=? AND house_id=? AND user_id=? AND status=?',[actor.property_id,identity.id,claims.residence_house_id,actor.id,'approved']);
        if(!bindings.length)throw new Error();
        const house=await get(this.db,'houses',actor.property_id,claims.residence_house_id);
        if(house.status==='disabled')throw new Error();
        return {...actor,identity_id:identity.id,residence_house_id:claims.residence_house_id};
      }
      return actor;
    } catch { throw new UnauthorizedException('登录已失效，请重新登录'); }
  }
  private async resolve(property: string, userId: string): Promise<Actor> {
    const user = await get(this.db,'users',property,userId);
    const tenant = await get(this.db,'properties',property,property);
    if (!user.enabled || !tenant.enabled) throw new ForbiddenException('账号或物业已停用');
    const role = await get(this.db,'roles',property,user.role_id);
    return { property_id:property,id:user.id,kind:user.kind,name:user.name,phone:user.phone,permissions:JSON.parse(role.permissions) };
  }
}
export const passwordHash = (value: string) => hash(value, 12);
