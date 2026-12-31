import { BadGatewayException, Injectable, NotImplementedException, UnauthorizedException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { AlipaySdk } from 'alipay-sdk';

type OAuthClient={exec:(method:string,params:Record<string,any>,options:Record<string,any>)=>Promise<Record<string,any>>};
export async function exchangeAlipayAuthorization(appId:string,code:string,client:OAuthClient) {
  let result:Record<string,any>;
  try{result=await client.exec('alipay.system.oauth.token',{grantType:'authorization_code',code},{validateSign:true});}
  catch{throw new BadGatewayException('支付宝授权校验失败，请重新授权或联系物业');}
  if((result.code&&result.code!=='10000')||typeof result.openId!=='string'&&typeof result.userId!=='string')throw new UnauthorizedException('支付宝登录凭证无效，请重新授权');
  const openId=result.openId||result.userId;
  if(!openId)throw new UnauthorizedException('支付宝未返回有效身份');
  // 基础授权不能证明手机号；支付宝住户通过物业人工核验住宅归属。
  return {provider:'alipay',appId,openId,phone:'',name:'支付宝住户'};
}

@Injectable()
export class AlipayLogin {
  async exchange(code:string) {
    const appId=process.env.ALIPAY_MINI_APP_ID,privatePath=process.env.ALIPAY_MINI_PRIVATE_KEY_PATH,publicPath=process.env.ALIPAY_PUBLIC_KEY_PATH;
    if(!appId||!privatePath||!publicPath)throw new NotImplementedException('请先配置支付宝应用 AppID、应用私钥文件及支付宝公钥文件');
    const keyType=process.env.ALIPAY_MINI_KEY_TYPE||'PKCS8';
    if(keyType!=='PKCS1'&&keyType!=='PKCS8')throw new NotImplementedException('支付宝密钥格式配置无效');
    let sdk:AlipaySdk;
    try{
      const privateKey=readFileSync(privatePath,'utf8'),alipayPublicKey=readFileSync(publicPath,'utf8');
      if(!privateKey.trim()||!alipayPublicKey.trim())throw new Error();
      sdk=new AlipaySdk({appId,privateKey,alipayPublicKey,keyType,signType:'RSA2',timeout:10000});
    }catch{throw new NotImplementedException('支付宝密钥文件配置无效，请联系管理员');}
    return exchangeAlipayAuthorization(appId,code,sdk);
  }
}
