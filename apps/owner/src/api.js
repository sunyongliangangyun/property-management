// 真机需要改成自己的 HTTPS 域名，并在微信/支付宝后台配置请求域名白名单。
export const baseUrl=import.meta.env.VITE_API_BASE_URL||'http://127.0.0.1:3000/api';
export function request(path,method='GET',data,tokenKey='token') {
  return new Promise((resolve,reject)=>uni.request({url:baseUrl+path,method,data,header:{'Content-Type':'application/json',Authorization:`Bearer ${uni.getStorageSync(tokenKey)||''}`},success(res){if(res.statusCode>=200&&res.statusCode<300)resolve(res.data);else{if(res.statusCode===401)uni.removeStorageSync(tokenKey);reject(new Error(res.data?.message||'请求失败'));}},fail(){reject(new Error('网络连接失败，请检查服务地址'));}}));
}
// 住宅访问凭证与授权身份分别保存，切换物业不会覆盖统一业主身份。
export const residenceRequest=(path,method='GET',data)=>request(path,method,data,'residenceToken');
export const money=value=>(Number(value||0)/100).toFixed(2);
