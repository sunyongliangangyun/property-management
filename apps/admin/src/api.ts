export async function api(path: string, method='GET', body?: unknown): Promise<any> {
  const response=await fetch(`/api${path}`,{method,headers:{'Content-Type':'application/json',Authorization:`Bearer ${sessionStorage.getItem('token')||''}`},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok) {if(response.status===401) {sessionStorage.removeItem('token');window.dispatchEvent(new Event('session-expired'));} throw new Error(data.message||'请求失败');}
  return data;
}
export async function downloadFile(path:string,filename:string){
  const response=await fetch(`/api${path}`,{headers:{Authorization:`Bearer ${sessionStorage.getItem('token')||''}`}});
  if(!response.ok){let message='下载失败';try{message=(await response.json()).message||message;}catch{}throw new Error(message);}
  const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download=filename;link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function uploadFile(path:string,file:File):Promise<any>{
  const response=await fetch(`/api${path}`,{method:'POST',headers:{Authorization:`Bearer ${sessionStorage.getItem('token')||''}`,'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},body:file});
  const data=await response.json();if(!response.ok){if(response.status===401){sessionStorage.removeItem('token');window.dispatchEvent(new Event('session-expired'));}throw new Error(data.message||'导入失败');}return data;
}
export const money=(value: number|string=0)=>new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY',minimumFractionDigits:2}).format(Number(value)/100);
export const date=(value: string)=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'—';
export const statuses: Record<string,string>={unpaid:'待缴费',paid:'已缴清',partial:'部分缴费',refunded:'已退费',void:'已作废',pending:'待处理',processing:'退款中',success:'退款成功',failed:'退款失败',rejected:'已驳回',closed:'已关闭',normal:'正常',vacant:'空置',disabled:'停用',cash:'现金',wechat:'微信支付',alipay:'支付宝',year:'年度',quarter:'季度',month:'月度',area:'按建筑面积',flat:'按户固定'};
