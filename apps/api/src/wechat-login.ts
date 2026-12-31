import { BadGatewayException, Inject, Injectable, NotImplementedException, UnauthorizedException } from '@nestjs/common';
import { Auth } from './auth';
import { phone } from './common';

type Json=Record<string,any>;
export async function wechatJson(url:URL,body?:Json):Promise<Json> {
  try {
    const response=await fetch(url,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error();
    const data=await response.json() as Json;
    if(!data||typeof data!=='object')throw new Error();
    return data;
  }catch{throw new BadGatewayException('微信授权服务暂时不可用，请稍后重试');}
}

// 只信任服务端向微信交换的身份和手机号，不接受客户端提交 openid 或手机号。
export async function exchangeWechatAuthorization(
  config:{appId:string;secret:string},code:string,phoneCode:string,
  transport=wechatJson,cache=<T>(_key:string,_ttl:number,load:()=>Promise<T>)=>load()
) {
  const sessionUrl=new URL('https://api.weixin.qq.com/sns/jscode2session');
  sessionUrl.search=new URLSearchParams({appid:config.appId,secret:config.secret,js_code:code,grant_type:'authorization_code'}).toString();
  const session=await transport(sessionUrl);
  if(session.errcode||typeof session.openid!=='string'||!session.openid)throw new UnauthorizedException('微信登录凭证无效，请重新授权');
  const token=await cache<string>(`wechat:mini-token:${config.appId}`,6600,async()=>{
    const url=new URL('https://api.weixin.qq.com/cgi-bin/token');
    url.search=new URLSearchParams({grant_type:'client_credential',appid:config.appId,secret:config.secret}).toString();
    const result=await transport(url);
    if(result.errcode||typeof result.access_token!=='string')throw new BadGatewayException('微信手机号授权服务尚不可用，请联系物业');
    return result.access_token;
  });
  const phoneUrl=new URL('https://api.weixin.qq.com/wxa/business/getuserphonenumber');
  phoneUrl.searchParams.set('access_token',token);
  const result=await transport(phoneUrl,{code:phoneCode});
  const info=result.phone_info;
  if(result.errcode||!info||info.countryCode!=='86'||!phone.safeParse(info.purePhoneNumber).success)throw new UnauthorizedException('手机号授权失败，请重新授权中国大陆手机号');
  if(info.watermark?.appid&&info.watermark.appid!==config.appId)throw new UnauthorizedException('手机号授权应用不匹配');
  return {provider:'wechat',appId:config.appId,openId:session.openid,phone:info.purePhoneNumber as string,name:'微信住户'};
}

@Injectable()
export class WechatLogin {
  constructor(@Inject(Auth)private auth:Auth){}
  async exchange(code:string,phoneCode:string) {
    const appId=process.env.WECHAT_MINI_APP_ID,secret=process.env.WECHAT_MINI_APP_SECRET;
    if(!appId||!secret)throw new NotImplementedException('请先配置微信小程序 AppID、AppSecret 和手机号授权能力');
    return exchangeWechatAuthorization({appId,secret},code,phoneCode,wechatJson,this.auth.cached.bind(this.auth));
  }
}
