<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { House, Grid, OfficeBuilding, Document, CreditCard, RefreshLeft, DataAnalysis, User, Tickets, ArrowRight, Search, Plus, Refresh, SwitchButton, Download, Check, Wallet, Bell, ArrowDown, Delete } from '@element-plus/icons-vue';
import { api, money, date, statuses } from './api';
import InventoryManager from './components/InventoryManager.vue';
import BillFilters from './components/BillFilters.vue';
import CashReceiptDialog from './components/CashReceiptDialog.vue';
type Row=Record<string,any>;
type Field={key:string;label:string;type?:string;options?:{label:string;value:string}[];hint?:string};
const user=ref<Row|null>(null),ready=ref(false),busy=ref(false),saving=ref(false),demo=ref(false),page=ref('dashboard');
const login=reactive({propertyId:'',username:'',password:''});
const loginBusy=ref(false),search=ref(''),status=ref('');
const stats=ref<Row>({}),inventory=ref<Row>({houses:[],communities:[],buildings:[],units:[],fees:[]}),bills=ref<Row[]>([]),payments=ref<Row[]>([]),refunds=ref<Row[]>([]),summary=ref<Row[]>([]),logs=ref<Row[]>([]),properties=ref<Row[]>([]),accounts=ref<Row>({users:[],roles:[],availablePermissions:[]}),ownerHouses=ref<Row[]>([]);
const residenceRequests=ref<Row[]>([]);
const selected=ref<Row[]>([]);
const collectionQuery=ref(''),collectionPage=ref(1),collectionPageSize=ref(6);
const billHouseNode=ref(''),billPeriod=ref(''),billFee=ref(''),cashBill=ref<Row|null>(null),billsTable=ref<any>(null);
function resetBillFilters(){billHouseNode.value='';billPeriod.value='';billFee.value='';search.value='';status.value='';}
let loadVersion=0;
const dialog=reactive({open:false,title:'',fields:[] as Field[],data:{} as Row,submit:null as null|((d:Row)=>Promise<any>)});
const can=(p:string)=>Boolean(user.value?.permissions.includes(p));
const isOwner=computed(()=>user.value?.kind==='owner'),isPlatform=computed(()=>user.value?.kind==='platform');
const menu=computed(()=>isPlatform.value?[
  {id:'platform',label:'物业商户',icon:OfficeBuilding,show:can('platform:read')},
  {id:'accounts',label:'平台子账号',icon:User,show:can('platform:account')}
]:isOwner.value?[
  {id:'owner',label:'我的房屋',icon:House,show:true},{id:'bills',label:'待缴账单',icon:Document,show:true},{id:'payments',label:'缴费记录',icon:CreditCard,show:true},{id:'refunds',label:'退费进度',icon:RefreshLeft,show:true}
]:[
  {id:'dashboard',label:'工作概览',icon:Grid,show:can('dashboard:read')},
  {id:'inventory',label:'房屋与小区',icon:OfficeBuilding,show:can('inventory:read')},
  {id:'residences',label:'住宅认证',icon:House,show:can('inventory:write')},
  {id:'fees',label:'收费项目',icon:Wallet,show:can('inventory:read')},
  {id:'bills',label:'账单管理',icon:Document,show:can('billing:read')},
  {id:'payments',label:'支付流水',icon:CreditCard,show:can('payment:read')},
  {id:'refunds',label:'退费管理',icon:RefreshLeft,show:can('refund:read')},
  {id:'reports',label:'统计报表',icon:DataAnalysis,show:can('report:read')},
  {id:'accounts',label:'账号与权限',icon:User,show:can('account:manage')},
  {id:'audit',label:'操作日志',icon:Tickets,show:can('audit:read')}
].filter(m=>m.show));
const titles=computed<Record<string,string>>(()=>({dashboard:'工作概览',inventory:'房屋与小区',residences:'住宅认证',fees:'收费项目',bills:isOwner.value?'待缴账单':'账单管理',payments:isOwner.value?'缴费记录':'支付流水',refunds:isOwner.value?'退费进度':'退费管理',reports:'统计报表',accounts:'账号与权限',audit:'操作日志',platform:'物业商户',owner:'我的房屋'}));
const descriptions=computed<Record<string,string>>(()=>({dashboard:'每一笔收支，清晰可见。',inventory:'从小区到每一户，建立清晰的物业档案。',residences:'核验住户与住宅关系，处理小程序提交的认证申请。',fees:'统一管理收费标准，按小区设置个性化方案。',bills:isOwner.value?'查看名下房屋账单，选择需要缴纳的费用。':'按周期生成账单，跟进每一户缴费。',payments:'查看缴费结果与收款记录。',refunds:isOwner.value?'查看退费申请和物业审核进度。':'规范退费审核，跟踪原路退回进度。',reports:'按小区与楼栋核对收费，导出明细。',accounts:'按实际职责分配账号权限。',audit:'关键操作有记录，业务变更可追溯。',platform:'管理入驻物业与独立收款账户。',owner:'查看名下房屋，轻松办理缴费。'}));
const collectionRate=computed(()=>Number(stats.value.receivable_cents)?Math.round(Number(stats.value.paid_cents)/Number(stats.value.receivable_cents)*100):0);
const filteredCollectionRows=computed(()=>summary.value.filter(r=>`${r.community_name} ${r.building_name||''}`.toLowerCase().includes(collectionQuery.value.trim().toLowerCase())));
const pagedCollectionRows=computed(()=>filteredCollectionRows.value.slice((collectionPage.value-1)*collectionPageSize.value,collectionPage.value*collectionPageSize.value));
function collectionRateOf(row:Row){const received=Number(row.receivable_cents)||0;return received>0?Math.max(0,Math.min(100,Math.round((Number(row.paid_cents)||0)/received*100))):0;}
const filteredBills=computed(()=>filter(bills.value).filter(b=>{
  if(status.value&&b.status!==status.value||billPeriod.value&&b.period!==billPeriod.value||billFee.value&&b.fee_item_id!==billFee.value)return false;
  if(!billHouseNode.value)return true;
  const split=billHouseNode.value.indexOf(':'),scope=billHouseNode.value.slice(0,split),key=billHouseNode.value.slice(split+1);
  const field=({community:'community_id',building:'building_id',unit:'unit_id',house:'house_id'} as Record<string,string>)[scope];return !!field&&b[field]===key;
}));
const currentPage=ref(1),pageSize=ref(10),deleting=ref('');
const listRows=computed<Row[]>(()=>{
  if(page.value==='bills')return filteredBills.value;
  if(page.value==='fees')return filter(feeRows.value);
  return filter(({residences:residenceRequests.value,fees:inventory.value.fees,payments:payments.value,refunds:refunds.value,reports:summary.value,accounts:accounts.value.users,audit:logs.value,platform:properties.value} as Record<string,Row[]>)[page.value]||[]);
});
const pagedRows=computed(()=>listRows.value.slice((currentPage.value-1)*pageSize.value,currentPage.value*pageSize.value));
const isList=computed(()=>!['dashboard','owner','inventory'].includes(page.value));
watch([page,search,status,pageSize,billHouseNode,billPeriod,billFee],()=>{currentPage.value=1;});
watch([billHouseNode,billPeriod,billFee,status,search],()=>{if(page.value==='bills'){selected.value=[];billsTable.value?.clearSelection();}});
watch(()=>listRows.value.length,total=>{currentPage.value=Math.min(currentPage.value,Math.max(1,Math.ceil(total/pageSize.value)));});
watch([collectionQuery,()=>summary.value.length],()=>{collectionPage.value=1;});
watch(()=>filteredCollectionRows.value.length,total=>{collectionPage.value=Math.min(collectionPage.value,Math.max(1,Math.ceil(total/collectionPageSize.value)));});
const pendingAmount=computed(()=>selected.value.reduce((sum,b)=>sum+b.outstanding_cents,0));
const timestamp=ref('');
function filter(rows:Row[]) {const q=search.value.trim().toLowerCase();return rows.filter(row=>!q||JSON.stringify(row).toLowerCase().includes(q));}
function navigate(id:string) {resetBillFilters();page.value=id;search.value='';status.value='';selected.value=[];window.location.hash=id;}
function tag(status:string) {return ['paid','success','normal'].includes(status)?'success':['rejected','failed','void','disabled','closed'].includes(status)?'info':['processing','partial','refunded'].includes(status)?'warning':'';}
function error(e:unknown) {ElMessage.error(e instanceof Error?e.message:'操作失败');}
async function run(work:()=>Promise<any>,message='操作成功') {try {await work();ElMessage.success(message);await load();}catch(e){error(e);}}
async function signIn() {
  if(!login.propertyId.trim())return ElMessage.warning('请输入物业编号');
  if(!login.username.trim())return ElMessage.warning('请输入账号');
  if(!login.password)return ElMessage.warning('请输入密码');
  loginBusy.value=true;
  try {const result=await api('/auth/login','POST',login);sessionStorage.setItem('token',result.token);user.value=result.user;demo.value=result.demo;initialPage();await load();}catch(e){error(e);}finally{loginBusy.value=false;}
}
function initialPage() {const hash=window.location.hash.slice(1);page.value=menu.value.some(m=>m.id===hash)?hash:menu.value[0]?.id||'owner';}
function resetData() {resetBillFilters();cashBill.value=null;loadVersion++;busy.value=false;residenceRequests.value=[];stats.value={};inventory.value={houses:[],communities:[],buildings:[],units:[],fees:[]};bills.value=[];payments.value=[];refunds.value=[];summary.value=[];logs.value=[];properties.value=[];accounts.value={users:[],roles:[],availablePermissions:[]};ownerHouses.value=[];selected.value=[];}
function logout() {sessionStorage.removeItem('token');user.value=null;window.location.hash='';resetData();}
const expired=()=>{logout();ElMessage.warning('会话已失效，请重新登录');};
async function load() {
  busy.value=true;
  const version=++loadVersion;
  const fetchInto=(path:string,target:{value:any})=>api(path).then(r=>{if(version===loadVersion)target.value=r;});
  try {
    const tasks:Promise<any>[]=[];
    if(isPlatform.value) {if(can('platform:read')) tasks.push(fetchInto('/platform/properties',properties));}
    else if(isOwner.value) tasks.push(fetchInto('/owner/houses',ownerHouses));
    else {
      if(can('dashboard:read')) tasks.push(fetchInto('/dashboard',stats));
      if(can('inventory:read')) tasks.push(fetchInto('/inventory',inventory));
      if(can('inventory:write')) tasks.push(fetchInto('/residence-requests',residenceRequests));
      if(can('report:read')) tasks.push(fetchInto('/reports/summary',summary));
      if(can('audit:read')) tasks.push(fetchInto('/audit',logs));
    }
    if(!isPlatform.value) {
      if(isOwner.value||can('billing:read')) tasks.push(fetchInto('/bills',bills));
      if(isOwner.value||can('payment:read')) tasks.push(fetchInto('/payments',payments));
      if(isOwner.value||can('refund:read')) tasks.push(fetchInto('/refunds',refunds));
    }
    if(can('account:manage')||can('platform:account')) tasks.push(fetchInto('/accounts',accounts));
    await Promise.all(tasks);timestamp.value=new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  }catch(e){if(version===loadVersion)error(e);}finally{if(version===loadVersion)busy.value=false;}
}
function open(title:string,fields:Field[],data:Row,submit:(d:Row)=>Promise<any>) {Object.assign(dialog,{open:true,title,fields,data:structuredClone(data),submit});}
async function save() {if(saving.value)return;saving.value=true;try{await dialog.submit?.(dialog.data);dialog.open=false;ElMessage.success('保存成功');await load();}catch(e){error(e);}finally{saving.value=false;}}
async function deleteInventory(type:string,row:Row) {
  if(deleting.value)return;
  const label=({houses:'房屋',communities:'小区',buildings:'楼栋',units:'单元',fees:'收费项目'} as Row)[type];
  try {
    await ElMessageBox.confirm(`确定删除${label}「${row.room_no||row.name}」？删除后无法恢复，有关联档案或历史账单的记录不能删除。`,'删除确认',{type:'warning',confirmButtonText:'确认删除',cancelButtonText:'取消',confirmButtonClass:'el-button--danger'});
    deleting.value=row.id;
    await run(()=>api(`/inventory/${type}/${row.id}`,'DELETE'),'删除成功');
  }catch(e){if(e!=='cancel'&&e!=='close')error(e);}finally{deleting.value='';}
}
const opts=(rows:Row[],label='name')=>rows.map(x=>({label:x[label],value:x.id}));
const feeCommunity=ref('');
function effectiveFee(fee:Row,communityId:string) {
  const custom=inventory.value.communityFees?.find((s:Row)=>s.fee_item_id===fee.id&&s.community_id===communityId);
  return {...fee,...custom,custom:!!custom};
}
const feeRows=computed(()=>inventory.value.fees.map((f:Row)=>effectiveFee(f,feeCommunity.value)));
watch(feeCommunity,()=>{currentPage.value=1;});
const feeFields=():Field[]=>[
  {key:'cycle',label:'收费周期',options:['year','quarter','month'].map(value=>({value,label:statuses[value]}))},
  {key:'basis',label:'计费方式',options:['area','flat'].map(value=>({value,label:statuses[value]}))},
  {key:'price',label:'周期单价（元）',type:'decimal',hint:'按面积时为每平方米本周期价格，不再乘月份'},
  {key:'enabled',label:'启用状态',options:[{value:'enabled',label:'启用'},{value:'disabled',label:'停用'}]}
];
const feeData=(row?:Row)=>({cycle:row?.cycle||'year',basis:row?.basis||'area',price:row?row.unit_price_cents/100:3.6,enabled:!row||row.enabled?'enabled':'disabled'});
const feePayload=(d:Row)=>({cycle:d.cycle,basis:d.basis,unitPriceCents:Math.round(d.price*100),enabled:d.enabled==='enabled'});
function editFee(row?:Row) {
  open(row?'编辑统一收费标准':'新增统一收费项目',[{key:'name',label:'项目名称'},...feeFields()],{name:row?.name||'',...feeData(row)},d=>api(row?`/inventory/fees/${row.id}`:'/inventory/fees',row?'PATCH':'POST',{name:d.name,...feePayload(d)}));
}
function customizeFee(row:Row) {
  const communityId=feeCommunity.value,community=inventory.value.communities.find((c:Row)=>c.id===communityId);
  if(!community)return;
  open(`${community.name} · ${row.name}个性化设置`,feeFields(),feeData(row),d=>api(`/inventory/fees/${row.id}/communities/${communityId}`,'PATCH',{mode:'custom',...feePayload(d)}));
}
async function inheritFee(row:Row) {
  const communityId=feeCommunity.value;
  try {
    await ElMessageBox.confirm('恢复后，该小区将跟随此项目的统一周期、计费方式、单价和启用状态。已生成账单金额保持不变。','恢复统一标准',{confirmButtonText:'恢复统一',cancelButtonText:'取消'});
    await run(()=>api(`/inventory/fees/${row.id}/communities/${communityId}`,'PATCH',{mode:'inherit'}));
  }catch(e){if(e!=='cancel'&&e!=='close')error(e);}
}
function createInventory(type:string,row?:Row) {
  if(type==='fees') editFee();
}
function generate() {
  const communityId=inventory.value.communities.some((c:Row)=>c.id===feeCommunity.value)?feeCommunity.value:inventory.value.communities[0]?.id||'';
  open('生成收费账单',[{key:'communityId',label:'所属小区',options:opts(inventory.value.communities)},{key:'feeItemId',label:'收费项目',options:[]},{key:'period',label:'收费周期',hint:'年度 2026 / 季度 2026Q4 / 月度 2026-11'},{key:'dueDate',label:'缴费截止日',type:'date'},{key:'houseIds',label:'选择房屋',type:'multiple',options:[]}],{communityId,feeItemId:'',period:'',dueDate:`${new Date().getFullYear()}-12-31`,houseIds:[]},d=>api('/bills/generate','POST',{feeItemId:d.feeItemId,houseIds:d.houseIds,period:d.period,dueDate:d.dueDate}));
}
watch(()=>[dialog.open,dialog.title,dialog.data.communityId] as const,([isOpen,title,communityId])=>{
  if(!isOpen||title!=='生成收费账单')return;
  const fees=inventory.value.fees.map((f:Row)=>effectiveFee(f,communityId)).filter((f:Row)=>f.enabled);
  const feeField=dialog.fields.find(f=>f.key==='feeItemId')!,houseField=dialog.fields.find(f=>f.key==='houseIds')!;
  feeField.options=fees.map((f:Row)=>({value:f.id,label:`${f.name} · ${f.custom?'个性化':'统一'} · ${statuses[f.cycle]} · ${money(f.unit_price_cents)} / ${f.basis==='area'?'㎡':'户'}`}));
  if(!fees.some((f:Row)=>f.id===dialog.data.feeItemId))dialog.data.feeItemId=fees[0]?.id||'';
  houseField.options=inventory.value.houses.filter((h:Row)=>h.community_id===communityId&&h.status!=='disabled').map((h:Row)=>({value:h.id,label:`${h.building_name} / ${h.unit_name} / ${h.room_no}`}));
  dialog.data.houseIds=[];
});
watch(()=>[dialog.open,dialog.title,dialog.data.feeItemId,dialog.data.communityId] as const,([isOpen,title,key,communityId])=>{
  if(!isOpen||title!=='生成收费账单')return;
  const base=inventory.value.fees.find((f:Row)=>f.id===key),fee=base?effectiveFee(base,communityId):null,today=new Date(),year=today.getFullYear(),month=today.getMonth()+1;
  if(fee)dialog.data.period=fee.cycle==='year'?String(year):fee.cycle==='quarter'?`${year}Q${Math.ceil(month/3)}`:`${year}-${String(month).padStart(2,'0')}`;
});
async function voidBill(row:Row) {try{const {value}=await ElMessageBox.prompt('作废后保留记录，同一房屋同周期不能重新开单。','作废账单',{inputPlaceholder:'请填写作废原因',inputValidator:v=>!!v&&v.trim().length>=2||'至少填写2个字',confirmButtonText:'确认作废',cancelButtonText:'取消'});await run(()=>api(`/bills/${row.id}/void`,'POST',{reason:value}));}catch(e){if(e!=='cancel'&&e!=='close')error(e);}}
async function paySelected() {
  if(!selected.value.length) return ElMessage.warning('请先勾选待缴账单');
  open('确认演示缴费',[{key:'channel',label:'支付渠道',options:[{label:'微信支付',value:'wechat'},{label:'支付宝',value:'alipay'}]}],{channel:'wechat'},async d=>{
    const p=await api('/payments','POST',{billIds:selected.value.map(x=>x.id),channel:d.channel,idempotencyKey:crypto.randomUUID()});
    await api(`/payments/${p.id}/demo-complete`,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:`DEMO-${p.id}`});selected.value=[];
  });
}
async function completePayment(p:Row) {await run(()=>api(`/payments/${p.id}/demo-complete`,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:`DEMO-${p.id}`}),'演示支付成功');}
function requestRefund(p?:Row) {
  const paid=payments.value.filter(x=>x.status==='paid'&&x.channel!=='cash');
  open('申请退费',[{key:'paymentId',label:'原支付单',options:paid.map(x=>({value:x.id,label:`${x.id.slice(0,12)} · ${money(x.amount_cents)}`}))},{key:'billId',label:'原账单',options:bills.value.filter(x=>x.paid_cents>0).map(x=>({value:x.id,label:`${x.room_no} / ${x.fee_name} / ${x.period} · ${money(x.paid_cents)}`}))},{key:'amount',label:'申请金额（元）',type:'decimal'},{key:'reason',label:'退费原因',type:'textarea'}],{paymentId:p?.id||paid[0]?.id||'',billId:'',amount:1,reason:''},d=>api('/refunds','POST',{paymentId:d.paymentId,billId:d.billId,amountCents:Math.round(d.amount*100),reason:d.reason}));
}
watch(()=>[dialog.open,dialog.title,dialog.data.paymentId] as const,async ([isOpen,title,key])=>{
  if(!isOpen||title!=='申请退费'||!key)return;
  const field=dialog.fields.find(f=>f.key==='billId');if(!field)return;
  field.options=[];dialog.data.billId='';
  try{
    const items=await api(`/payments/${key}/items`);
    if(!dialog.open||dialog.title!=='申请退费'||dialog.data.paymentId!==key)return;
    const ids=new Set(items.map((i:Row)=>i.bill_id));
    field.options=bills.value.filter(b=>ids.has(b.id)&&b.paid_cents>0).map(b=>({value:b.id,label:`${b.room_no} / ${b.fee_name} / ${b.period} · ${money(b.paid_cents)}`}));
  }catch(e){error(e);}
});
async function reviewRefund(r:Row,approve:boolean) {try{const {value}=await ElMessageBox.prompt(approve?'审核通过后进入退款中，渠道确认成功才回写账单。':'请填写驳回理由。',approve?'同意退费':'驳回退费',{inputValidator:v=>!!v&&v.trim().length>=2||'至少填写2个字',confirmButtonText:'确认',cancelButtonText:'取消'});await run(()=>api(`/refunds/${r.id}/review`,'POST',{approve,note:value}));}catch(e){if(e!=='cancel'&&e!=='close')error(e);}}
async function reviewResidence(row:Row,approve:boolean) {
  try {
    const {value}=await ElMessageBox.prompt(approve?'请核验住户身份和住宅关系后填写审核说明。通过后该住户可查看此住宅账单并缴费。':'请填写未通过认证的原因，业主将在小程序中看到。',approve?'通过住宅认证':'驳回住宅认证',{inputValidator:v=>!!v&&v.trim().length>=2||'至少填写2个字',confirmButtonText:'确认',cancelButtonText:'取消'});
    await run(()=>api(`/residence-requests/${row.id}/review`,'POST',{approve,note:value}),'认证申请已处理');
  }catch(e){if(e!=='cancel'&&e!=='close')error(e);}
}
function createAccount() {
  open('新增账号',[{key:'name',label:'姓名'},{key:'username',label:'登录账号'},{key:'phone',label:'手机号'},{key:'password',label:'初始密码',type:'password',hint:'至少12位，包含字母和数字'},{key:'kind',label:'账号类型',options:isPlatform.value?[{value:'platform',label:'平台子账号'}]:[{value:'admin',label:'物业子账号'},{value:'owner',label:'业主账号'}]},{key:'permissions',label:'功能权限',type:'multiple',options:accounts.value.availablePermissions.map((p:string)=>({value:p,label:permissionNames[p]||p}))}],{name:'',username:'',phone:'',password:'',kind:isPlatform.value?'platform':'admin',permissions:[]},d=>api('/accounts','POST',d));
}
const permissionNames:Record<string,string>={'dashboard:read':'工作概览','inventory:read':'查看档案','inventory:write':'编辑档案','billing:read':'查看账单','billing:write':'生成/作废账单及现金收款','payment:read':'查看支付','refund:read':'查看退费','refund:apply':'申请退费','refund:review':'审核退费','report:read':'查看/导出报表','audit:read':'查看日志','account:manage':'管理子账号','platform:read':'查看商户','merchant:manage':'管理商户','platform:account':'管理平台子账号'};
function createProperty() {
  open('新增物业商户',[{key:'code',label:'物业编号',hint:'3–40位小写字母、数字、连字符，字母开头'},{key:'name',label:'物业名称'},{key:'contact',label:'联系人'},{key:'phone',label:'联系电话'},{key:'qualificationUrl',label:'资质文件地址',hint:'填写已上传至自有文件服务的 HTTPS 地址'},{key:'username',label:'管理员账号'},{key:'password',label:'管理员初始密码',type:'password',hint:'至少12位，包含字母和数字'}],{code:'',name:'',contact:'',phone:'',qualificationUrl:'',username:'admin',password:''},d=>api('/platform/properties','POST',d));
}
function merchantAccount(p:Row) {open('配置独立收款账户',[{key:'channel',label:'支付渠道',options:[{value:'wechat',label:'微信支付'},{value:'alipay',label:'支付宝'}]},{key:'merchantNo',label:'商户号'},{key:'appId',label:'应用 AppID'},{key:'credentialRef',label:'密钥服务引用',hint:'仅保存外部密钥引用，不在页面输入私钥；真实渠道尚待联调'}],{channel:'wechat',merchantNo:'',appId:'',credentialRef:''},d=>api(`/platform/properties/${p.id}/accounts`,'POST',d));}
async function exportFile(kind:string) {
  try{const response=await fetch(`/api/reports/export?kind=${kind}`,{headers:{Authorization:`Bearer ${sessionStorage.getItem('token')}`}});if(!response.ok)throw new Error((await response.json()).message);const url=URL.createObjectURL(await response.blob());const a=document.createElement('a');a.href=url;a.download=`${kind}-${new Date().toISOString().slice(0,10)}.xlsx`;a.click();URL.revokeObjectURL(url);}catch(e){error(e);}
}
onMounted(async()=>{
  window.addEventListener('session-expired',expired);
  try{demo.value=(await api('/health')).demo;if(demo.value)Object.assign(login,{propertyId:'demo-a',username:'admin',password:'DemoPass123!'});if(sessionStorage.getItem('token')){user.value=await api('/auth/me');initialPage();await load();}}catch(e){error(e);}finally{ready.value=true;}
});
onUnmounted(()=>window.removeEventListener('session-expired',expired));
</script>

<template>
  <div v-if="!ready" class="boot">正在连接物业服务…</div>
  <div v-else-if="!user" class="login-page">
    <section class="login-story"><div class="brand"><span class="brand-mark"><el-icon><House/></el-icon></span><div>栖云<span>PROPERTY CLOUD</span></div></div><div class="story-copy"><span class="eyebrow">让管理更从容</span><h1>好社区，<br>从每一笔清晰开始。</h1><p>房屋、账单、收支，一处有序管理。<br>为物业减负，让业主安心。</p></div><div class="building-art"><i v-for="n in 5" :key="n"><b v-for="w in 12" :key="w"></b></i></div><small>多物业独立管理 · 独立商户收款</small></section>
    <section class="login-form"><div><span class="eyebrow dark">欢迎使用栖云</span><h2>登录工作台</h2><p class="muted">输入物业编号和账号，开始今天的工作。</p><el-form label-position="top" @submit.prevent="signIn"><el-form-item label="物业编号"><el-input v-model="login.propertyId" size="large" autocomplete="organization" placeholder="请输入物业编号"/></el-form-item><el-form-item label="账号"><el-input v-model="login.username" size="large" autocomplete="username"/></el-form-item><el-form-item label="密码"><el-input v-model="login.password" type="password" show-password size="large" autocomplete="current-password"/></el-form-item><el-button type="primary" size="large" native-type="submit" :loading="loginBusy" class="login-submit">登录工作台 <el-icon><ArrowRight/></el-icon></el-button></el-form><div v-if="demo" class="demo-login"><b>本地演示账号</b><p>物业编号 demo-a / demo-b，账号 admin / owner / viewer<br>平台编号 platform，账号 admin<br>统一密码 DemoPass123!</p></div></div></section>
  </div>
  <div v-else class="app-shell">
    <aside class="sidebar"><a class="brand" href="#" @click.prevent="navigate(menu[0]?.id||'dashboard')"><span class="brand-mark"><el-icon><House/></el-icon></span><div>栖云<span>PROPERTY CLOUD</span></div></a><div class="workspace"><span class="workspace-icon"><el-icon><OfficeBuilding/></el-icon></span><div><b>{{isPlatform?'平台管理中心':isOwner?'业主服务中心':user.property_id==='demo-a'?'绿城物业':user.property_id==='demo-b'?'安居物业':user.property_id}}</b><small>{{isPlatform?'平台超级管理':isOwner?'我的社区生活':'物业管理工作台'}}</small></div><el-icon><ArrowDown/></el-icon></div><span class="nav-label">{{isOwner?'业主服务':'工作空间'}}</span><nav><button v-for="item in menu" :key="item.id" :class="{active:page===item.id}" :aria-label="item.label" :title="item.label" @click="navigate(item.id)"><el-icon><component :is="item.icon"/></el-icon><span>{{item.label}}</span><b v-if="item.id==='refunds'&&refunds.filter(r=>r.status==='pending').length">{{refunds.filter(r=>r.status==='pending').length}}</b></button></nav><div class="sidebar-bottom"><small>栖云 · 物业收费管理平台</small></div></aside>
    <div class="main-shell"><header class="topbar"><div class="breadcrumb">{{isPlatform?'平台管理':isOwner?'业主服务':'物业管理'}} <el-icon><ArrowRight/></el-icon><b>{{titles[page]}}</b></div><div class="topbar-right"><el-tooltip content="待审核退费"><button class="icon-button" @click="navigate('refunds')" v-if="can('refund:read')"><el-icon><Bell/></el-icon><i v-if="Number(stats.pending_refunds)>0"></i></button></el-tooltip><span class="topbar-divider"></span><span class="avatar">{{user.name.slice(0,1)}}</span><div class="profile"><b>{{user.name}}</b><small>{{isPlatform?'平台管理员':isOwner?'业主':can('account:manage')?'物业管理员':'物业子账号'}}</small></div><el-tooltip content="退出登录"><button class="icon-button" aria-label="退出登录" @click="logout"><el-icon><SwitchButton/></el-icon></button></el-tooltip></div></header>
      <main v-loading="busy" :class="{'list-page':isList}"><div class="page-heading"><div><div class="eyebrow dark">{{isPlatform?'平台管理中心':isOwner?'便民服务中心':'智慧物业 · 运营管理'}}</div><h1>{{titles[page]}}</h1><p>{{descriptions[page]}}</p></div><div class="heading-actions"><span class="sync-time">{{timestamp}} 已更新</span><el-button :icon="Refresh" @click="load" :loading="busy">刷新数据</el-button><el-button v-if="page==='dashboard'&&can('billing:write')" type="primary" :icon="Plus" @click="generate">生成账单</el-button></div></div>

      <section v-if="isList&&!['inventory','bills','audit'].includes(page)" class="list-filter"><span class="filter-label"><el-icon><Search/></el-icon> 快速筛选</span><el-input v-model="search" placeholder="输入名称、编号或关键词" :prefix-icon="Search" clearable/><el-button :disabled="!search" @click="search=''">重置</el-button></section><template v-if="page==='dashboard'">
        <section class="overview-banner"><div class="banner-icon"><el-icon><OfficeBuilding/></el-icon></div><div><b>社区运营，一屏掌握</b><p>当前管理 {{inventory.communities.length}} 个小区 · {{stats.house_count||0}} 户房屋 · {{stats.bill_count||0}} 笔有效账单</p></div><span class="banner-period">全周期收费概览 <el-icon><Check/></el-icon></span></section>
        <section class="metrics"><article><span>累计应收金额 <el-icon><Document/></el-icon></span><strong>{{money(stats.receivable_cents)}}</strong><small>有效账单应收，含已计入的滞纳金</small></article><article class="metric-paid"><span>累计实缴金额 <el-icon><Wallet/></el-icon></span><strong>{{money(stats.paid_cents)}}</strong><small><i class="dot green"></i> 扣除成功退款后的实缴金额</small></article><article><span>待收金额 <el-icon><CreditCard/></el-icon></span><strong>{{money(stats.outstanding_cents)}}</strong><small><i class="dot amber"></i> {{bills.filter(b=>b.outstanding_cents>0).length}} 笔账单待跟进</small></article><article><span>待审核退费 <el-icon><RefreshLeft/></el-icon></span><strong>{{stats.pending_refunds||0}}<em> 笔</em></strong><small>累计退款 {{money(stats.refunded_cents)}}</small></article></section>
        <div class="dashboard-grid"><section class="panel collection-panel"><div class="panel-heading collection-heading"><div><h2>收费情况</h2><p>按小区 / 楼栋查看实缴进度与收支金额</p></div><el-input v-model="collectionQuery" :prefix-icon="Search" clearable placeholder="搜索小区或楼栋" aria-label="搜索收费情况"/></div><div class="collection-legend"><span><i></i> 实缴收缴率</span><span>全周期</span></div><div v-if="pagedCollectionRows.length" class="collection-grid"><article v-for="r in pagedCollectionRows" :key="`${r.community_id}-${r.building_id||'all'}`" class="collection-card"><div class="collection-ring" :style="{background:`conic-gradient(#2eaa80 ${collectionRateOf(r)}%,#edf1f6 0)`}"><div><b>{{collectionRateOf(r)}}<small>%</small></b></div></div><div class="collection-card-info"><b :title="`${r.community_name}${r.building_name?' · '+r.building_name:''}`">{{r.community_name}}<span v-if="r.building_name"> · {{r.building_name}}</span></b><strong>{{money(r.paid_cents)}}</strong><small>实缴 / 应收 {{money(r.receivable_cents)}}</small><small>待收 {{money(r.outstanding_cents)}}</small></div></article></div><el-empty v-else description="暂无收费数据" :image-size="80"/><div class="collection-footer"><span>共 {{filteredCollectionRows.length}} 个小区 / 楼栋 · 每页 {{collectionPageSize}} 个</span><el-pagination v-if="filteredCollectionRows.length>collectionPageSize" v-model:current-page="collectionPage" :page-size="collectionPageSize" :total="filteredCollectionRows.length" :pager-count="5" layout="prev, pager, next" small background/></div><div class="chart-foot">统计口径：有效账单实缴金额，已扣除成功退费。</div></section><section class="panel rate-panel"><div class="panel-heading"><div><h2>整体收缴率</h2><p>实缴金额 / 应收金额</p></div></div><div class="rate-ring" :style="{background:`conic-gradient(#2468e8 ${collectionRate}%,#e8effc 0)`}"><div><strong>{{collectionRate}}<small>%</small></strong><span>当前收缴率</span></div></div><div class="rate-footer"><div><b>{{stats.house_count||0}}</b><span>管理房屋</span></div><div><b>{{stats.bill_count||0}}</b><span>有效账单</span></div></div></section></div>
        <section class="panel"><div class="panel-heading"><div><h2>待跟进账单 <span class="count-badge">{{bills.filter(b=>b.outstanding_cents>0).length}}</span></h2><p>及时跟进欠费，让社区服务持续运转</p></div><el-button text @click="navigate('bills')">全部账单 <el-icon><ArrowRight/></el-icon></el-button></div><el-table :data="bills.filter(b=>b.outstanding_cents>0).slice(0,5)" class="clean-table"><el-table-column label="房屋" min-width="200"><template #default="{row}"><b>{{row.community_name}}</b><span class="cell-sub">{{row.building_name}} / {{row.unit_name}} / {{row.room_no}}</span></template></el-table-column><el-table-column prop="fee_name" label="收费项目"/><el-table-column prop="period" label="收费周期"/><el-table-column label="待缴金额"><template #default="{row}"><span class="amount">{{money(row.outstanding_cents)}}</span></template></el-table-column><el-table-column prop="due_date" label="截止日期"/><el-table-column label="状态"><template #default="{row}"><el-tag :type="tag(row.status)" effect="light">{{statuses[row.status]}}</el-tag></template></el-table-column></el-table></section>
      </template>

      <InventoryManager v-if="page==='inventory'" :inventory="inventory" :writable="can('inventory:write')" @changed="load"/>

      <section v-if="page==='fees'" class="panel">
        <div class="table-toolbar"><div class="toolbar-actions"><h2>收费标准 <span class="count-badge">{{inventory.fees.length}}</span></h2><el-select v-model="feeCommunity" :empty-values="[null,undefined]" style="width:240px" filterable aria-label="收费标准适用小区"><el-option label="物业统一标准" value=""/><el-option v-for="c in inventory.communities" :key="c.id" :label="c.name" :value="c.id"/></el-select></div><el-button v-if="can('inventory:write')" type="primary" :icon="Plus" @click="createInventory('fees')">新增统一收费项目</el-button></div>
        <el-alert :title="feeCommunity?'当前显示该小区实际执行的标准；个性化设置仅影响本小区，恢复统一后跟随物业标准。':'统一标准适用于未设置个性化的小区。选择具体小区，可单独设置周期、计费方式、单价和启停。'" type="info" :closable="false"/>
        <el-table :data="pagedRows"><el-table-column prop="name" label="收费项目" min-width="140"/><el-table-column label="标准来源" min-width="120"><template #default="{row}"><el-tag :type="row.custom?'warning':'info'">{{row.custom?'小区个性化':'物业统一'}}</el-tag></template></el-table-column><el-table-column label="周期"><template #default="{row}">{{statuses[row.cycle]}}</template></el-table-column><el-table-column label="计费方式"><template #default="{row}">{{statuses[row.basis]}}</template></el-table-column><el-table-column label="本周期单价" min-width="140"><template #default="{row}">{{money(row.unit_price_cents)}}{{row.basis==='area'?' / ㎡':' / 户'}}</template></el-table-column><el-table-column label="状态"><template #default="{row}"><el-tag :type="row.enabled?'success':'info'">{{row.enabled?'启用':'停用'}}</el-tag></template></el-table-column><el-table-column v-if="can('inventory:write')" label="操作" width="210" fixed="right"><template #default="{row}"><template v-if="feeCommunity"><el-button link type="primary" @click="customizeFee(row)">个性化设置</el-button><el-button v-if="row.custom" link @click="inheritFee(row)">恢复统一</el-button></template><template v-else><el-button link type="primary" @click="editFee(row)">编辑统一标准</el-button><el-button link type="danger" :icon="Delete" :loading="deleting===row.id" :disabled="!!deleting&&deleting!==row.id" @click="deleteInventory('fees',row)">删除</el-button></template></template></el-table-column></el-table>
        <div class="table-foot">单价对应完整收费周期；配置仅用于后续开单，已生成账单的金额与单价快照不变。统一停用只影响沿用统一标准的小区。</div>
      </section>

      <section v-if="page==='bills'" class="panel"><div class="table-toolbar"><h2>收费账单 <span class="count-badge">{{filteredBills.length}}</span></h2><div><el-button v-if="can('report:read')" :icon="Download" @click="exportFile('arrears')">导出欠费</el-button><el-button v-if="can('billing:write')" type="primary" :icon="Plus" @click="generate">生成账单</el-button><el-button v-if="isOwner" type="primary" :disabled="!selected.length||!demo" @click="paySelected">演示缴费 {{selected.length?money(pendingAmount):''}}</el-button></div></div><BillFilters :bills="bills" v-model:house-node="billHouseNode" v-model:period="billPeriod" v-model:fee="billFee" v-model:status="status" v-model:search="search" @reset="resetBillFilters"/><el-table ref="billsTable" :data="pagedRows" row-key="id" @selection-change="(rows:Row[])=>selected=rows"><el-table-column v-if="isOwner" type="selection" reserve-selection :selectable="(r:Row)=>r.outstanding_cents>0" width="45"/><el-table-column label="房屋" min-width="180"><template #default="{row}"><b>{{row.community_name}} · {{row.room_no}}</b><span class="cell-sub">{{row.building_name}} / {{row.unit_name}}</span></template></el-table-column><el-table-column prop="fee_name" label="收费项目" min-width="120"/><el-table-column prop="period" label="周期" width="100"/><el-table-column label="应收金额" min-width="120"><template #default="{row}">{{money(row.amount_cents+row.late_fee_cents)}}</template></el-table-column><el-table-column label="实缴金额" min-width="120"><template #default="{row}">{{money(row.paid_cents)}}</template></el-table-column><el-table-column label="待缴金额" min-width="120"><template #default="{row}"><b class="amount">{{money(row.outstanding_cents)}}</b></template></el-table-column><el-table-column label="缴费方式" min-width="150"><template #default="{row}"><template v-if="row.payment_methods?.length"><el-tag v-for="m in row.payment_methods" :key="m" :type="m==='cash'?'warning':'success'" class="bill-method-tag">{{statuses[m]||m}}</el-tag></template><span v-else class="muted">未收款</span></template></el-table-column><el-table-column label="状态" width="110"><template #default="{row}"><el-tag :type="tag(row.status)">{{statuses[row.status]}}</el-tag></template></el-table-column><el-table-column v-if="can('billing:write')" label="操作" width="175" fixed="right"><template #default="{row}"><el-button link type="primary" :disabled="row.outstanding_cents<=0" @click="cashBill=row">现金缴费</el-button><el-button link type="danger" :disabled="row.paid_cents>0||row.refunded_cents>0" @click="voidBill(row)">作废</el-button></template></el-table-column></el-table><div class="table-foot">现金缴费根据实际收款更新状态并留痕；方式展示历史成功收款渠道，部分缴费可同时含现金、微信或支付宝。</div></section>

      <section v-if="page==='payments'" class="panel"><div class="table-toolbar"><h2>{{isOwner?'我的缴费记录':'交易流水'}}</h2><el-button v-if="can('refund:apply')" @click="requestRefund()">发起退费</el-button></div><el-table :data="pagedRows"><el-table-column label="支付单号" min-width="210"><template #default="{row}"><span class="mono">{{row.id}}</span><span class="cell-sub">{{date(row.created_at)}}</span></template></el-table-column><el-table-column label="支付渠道" width="110"><template #default="{row}">{{statuses[row.channel]}}</template></el-table-column><el-table-column label="收款商户 / 经办人" min-width="180"><template #default="{row}"><template v-if="row.channel==='cash'"><b>现场现金收款</b><span class="cell-sub">{{row.collector_name}} · {{row.note}}</span></template><span v-else>{{row.merchant_no}}</span></template></el-table-column><el-table-column label="支付金额" width="130"><template #default="{row}">{{money(row.amount_cents)}}</template></el-table-column><el-table-column label="状态" width="100"><template #default="{row}"><el-tag :type="tag(row.status)">{{row.status==='paid'?'支付成功':row.status==='pending'?'待支付':statuses[row.status]}}</el-tag></template></el-table-column><el-table-column v-if="isOwner" label="操作" width="200" fixed="right"><template #default="{row}"><template v-if="row.status==='pending'"><el-button link type="primary" :disabled="!demo" @click="completePayment(row)">演示支付</el-button><el-button link @click="run(()=>api(`/payments/${row.id}/close`,'POST'))">关闭</el-button></template><el-button v-if="row.status==='paid'" link type="primary" @click="requestRefund(row)">申请退费</el-button></template></el-table-column></el-table></section>

      <section v-if="page==='refunds'" class="panel"><div class="table-toolbar"><div><h2>退费记录 <span class="count-badge">{{refunds.length}}</span></h2><p class="muted">申请 → 物业审核 → 原渠道退款 → 账单回写</p></div><el-button v-if="can('refund:apply')" type="primary" :icon="Plus" @click="requestRefund()">发起退费</el-button></div><el-table :data="pagedRows"><el-table-column label="退费单号" min-width="200"><template #default="{row}"><span class="mono">{{row.id}}</span><span class="cell-sub">{{date(row.created_at)}}</span></template></el-table-column><el-table-column label="原账单" min-width="130"><template #default="{row}">{{row.room_no}} · {{row.fee_name}}<span class="cell-sub">{{row.period}}</span></template></el-table-column><el-table-column label="退费金额" width="120"><template #default="{row}">{{money(row.amount_cents)}}</template></el-table-column><el-table-column prop="reason" label="退费原因" min-width="130"/><el-table-column label="状态" width="110"><template #default="{row}"><el-tag :type="tag(row.status)">{{row.status==='pending'?'待审核':statuses[row.status]}}</el-tag></template></el-table-column><el-table-column prop="review_note" label="审核备注" min-width="120"/><el-table-column v-if="can('refund:review')" label="操作" width="220" fixed="right"><template #default="{row}"><template v-if="row.status==='pending'"><el-button link type="primary" @click="reviewRefund(row,true)">同意</el-button><el-button link type="danger" @click="reviewRefund(row,false)">驳回</el-button></template><template v-if="demo&&row.status==='processing'"><el-button link type="primary" @click="run(()=>api(`/refunds/${row.id}/demo-complete`,'POST',{success:true,refundNo:`DEMO-${row.id}`}))">模拟退款成功</el-button><el-button link type="danger" @click="run(()=>api(`/refunds/${row.id}/demo-complete`,'POST',{success:false,refundNo:`DEMO-${row.id}`}))">失败</el-button></template></template></el-table-column></el-table></section>

      <section v-if="page==='reports'" class="panel"><div class="table-toolbar"><h2>小区 / 楼栋收费汇总</h2><div><el-button :icon="Download" @click="exportFile('arrears')">欠费明细</el-button><el-button :icon="Download" @click="exportFile('paid')">已缴明细</el-button><el-button :icon="Download" @click="exportFile('refunds')">退费明细</el-button></div></div><el-table :data="pagedRows"><el-table-column prop="community_name" label="小区"/><el-table-column prop="building_name" label="楼栋"/><el-table-column prop="bill_count" label="账单数"/><el-table-column v-for="c in [{k:'receivable_cents',t:'应收金额'},{k:'paid_cents',t:'实缴金额'},{k:'outstanding_cents',t:'待收金额'},{k:'refunded_cents',t:'累计退费'}]" :key="c.k" :label="c.t"><template #default="{row}">{{money(row[c.k])}}</template></el-table-column></el-table></section>

      <section v-if="page==='residences'" class="panel">
        <div class="table-toolbar"><div><h2>住宅认证申请 <span class="count-badge">{{residenceRequests.filter(r=>r.status==='pending').length}} 待审核</span></h2><p class="muted">申请姓名与房屋登记业主姓名一致时自动认证；其他申请由物业核验后通过。</p></div><el-input v-model="search" placeholder="搜索住户、手机号、房号" :prefix-icon="Search" clearable style="max-width:260px"/></div>
        <el-table :data="pagedRows"><el-table-column label="住宅地址" min-width="210"><template #default="{row}"><b>{{row.community_name}} · {{row.room_no}}</b><span class="cell-sub">{{row.building_name}} / {{row.unit_name}}</span></template></el-table-column><el-table-column prop="applicant_name" label="申请住户" min-width="110"/><el-table-column prop="verified_phone" label="授权手机号" min-width="135"/><el-table-column label="认证方式" min-width="120"><template #default="{row}">{{row.verification_method==='owner_name_match'?'登记姓名匹配':row.verification_method==='phone_match'?'手机号匹配':'物业核验'}}</template></el-table-column><el-table-column label="申请时间" min-width="180"><template #default="{row}">{{date(row.created_at)}}</template></el-table-column><el-table-column label="状态" width="110"><template #default="{row}"><el-tag :type="row.status==='approved'?'success':row.status==='rejected'?'info':'warning'">{{row.status==='approved'?'已认证':row.status==='pending'?'待审核':'已驳回'}}</el-tag></template></el-table-column><el-table-column prop="review_note" label="审核备注" min-width="160"/><el-table-column label="操作" width="150" fixed="right"><template #default="{row}"><template v-if="row.status==='pending'"><el-button link type="primary" @click="reviewResidence(row,true)">通过认证</el-button><el-button link type="danger" @click="reviewResidence(row,false)">驳回</el-button></template><span v-else class="muted">已处理</span></template></el-table-column></el-table>
      </section>

      <section v-if="page==='accounts'" class="panel"><div class="table-toolbar"><h2>账号管理</h2><el-button type="primary" :icon="Plus" @click="createAccount">新增账号</el-button></div><el-table :data="pagedRows"><el-table-column prop="name" label="姓名"/><el-table-column prop="username" label="账号"/><el-table-column prop="phone" label="手机号"/><el-table-column label="权限" min-width="250"><template #default="{row}"><span class="permission-text">{{(accounts.roles.find((r:Row)=>r.id===row.role_id)?.permissions||[]).map((p:string)=>permissionNames[p]||p).join('、')||'业主本人数据'}}</span></template></el-table-column><el-table-column label="状态" width="85"><template #default="{row}"><el-tag :type="row.enabled?'success':'info'">{{row.enabled?'启用':'停用'}}</el-tag></template></el-table-column><el-table-column label="操作" width="90"><template #default="{row}"><el-button link type="primary" :disabled="row.id===user.id" @click="run(()=>api(`/accounts/${row.id}`,'PATCH',{enabled:!row.enabled}))">{{row.enabled?'停用':'启用'}}</el-button></template></el-table-column></el-table></section>

      <section v-if="page==='audit'" class="panel"><div class="table-toolbar"><h2>最近 500 条操作记录</h2><el-input v-model="search" placeholder="搜索操作类型、记录编号" :prefix-icon="Search" clearable style="max-width:280px"/></div><el-table :data="pagedRows"><el-table-column label="时间" width="180"><template #default="{row}">{{date(row.created_at)}}</template></el-table-column><el-table-column prop="action" label="操作类型" min-width="170"/><el-table-column prop="actor_id" label="操作人编号" min-width="180"/><el-table-column prop="entity_id" label="对象编号" min-width="180"/><el-table-column label="变更详情" width="100"><template #default="{row}"><el-popover trigger="click" width="480"><template #reference><el-button link type="primary">查看</el-button></template><div class="audit-content"><b>变更前</b><pre>{{JSON.stringify(JSON.parse(row.before_json),null,2)}}</pre><b>变更后</b><pre>{{JSON.stringify(JSON.parse(row.after_json),null,2)}}</pre></div></el-popover></template></el-table-column></el-table></section>

      <template v-if="page==='platform'"><section class="metrics platform-metrics"><article><span>入驻物业</span><strong>{{properties.length}}<em> 家</em></strong></article><article><span>全平台累计应收</span><strong>{{money(properties.reduce((s,p)=>s+Number(p.receivable_cents),0))}}</strong></article><article><span>全平台累计实缴</span><strong>{{money(properties.reduce((s,p)=>s+Number(p.paid_cents),0))}}</strong></article></section><section class="panel"><div class="table-toolbar"><h2>物业商户列表</h2><el-button v-if="can('merchant:manage')" type="primary" :icon="Plus" @click="createProperty">新增物业</el-button></div><el-table :data="pagedRows"><el-table-column label="物业" min-width="180"><template #default="{row}"><b>{{row.name}}</b><span class="cell-sub">{{row.id}}</span></template></el-table-column><el-table-column prop="contact" label="联系人"/><el-table-column prop="phone" label="联系电话" min-width="130"/><el-table-column label="收款账户" min-width="190"><template #default="{row}"><div v-for="a in row.accounts" :key="a.channel" class="cell-sub">{{statuses[a.channel]}}：{{a.merchant_no}}</div><span v-if="!row.accounts.length" class="muted">待配置</span></template></el-table-column><el-table-column label="状态" width="85"><template #default="{row}"><el-tag :type="row.enabled?'success':'info'">{{row.enabled?'启用':'停用'}}</el-tag></template></el-table-column><el-table-column v-if="can('merchant:manage')" label="操作" width="180" fixed="right"><template #default="{row}"><el-button link type="primary" @click="merchantAccount(row)">收款配置</el-button><el-button link @click="run(()=>api(`/platform/properties/${row.id}`,'PATCH',{enabled:!row.enabled}))">{{row.enabled?'停用':'启用'}}</el-button></template></el-table-column></el-table></section></template>

      <div v-if="page==='owner'" class="owner-grid"><article v-for="h in ownerHouses" :key="h.id" class="panel owner-house"><div class="house-icon"><el-icon><House/></el-icon></div><span class="eyebrow dark">我的家</span><h2>{{h.community_name}}</h2><p>{{h.building_name}} · {{h.unit_name}} · {{h.room_no}}</p><div><span>建筑面积</span><b>{{(h.area_hundredths/100).toFixed(2)}} ㎡</b></div><el-button type="primary" @click="navigate('bills')">查看待缴账单 <el-icon><ArrowRight/></el-icon></el-button></article></div>
      <div v-if="isList" class="list-pagination"><span>共 <b>{{listRows.length}}</b> 条记录</span><el-pagination :pager-count="5" v-model:current-page="currentPage" v-model:page-size="pageSize" :page-sizes="[10,20,50]" :total="listRows.length" layout="sizes, prev, pager, next" background/></div><footer class="page-footer"><span>栖云 · 让物业管理井然有序</span><span>{{isPlatform?'平台只查看汇总，不操作物业内部账单':'数据范围：'+user.property_id}}</span></footer>
      </main>
    </div>
    <CashReceiptDialog v-if="cashBill" :bill="cashBill" @close="cashBill=null" @saved="cashBill=null;load()"/>
    <el-dialog v-model="dialog.open" :title="dialog.title" width="640px" align-center class="business-dialog" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" :before-close="(done:()=>void)=>{if(!saving)done();}"><el-form label-position="top" :disabled="saving" @submit.prevent="save"><fieldset :disabled="saving" class="dialog-fields"><el-form-item v-for="f in dialog.fields" :key="f.key" :label="f.label" :class="{'full-width':f.type==='textarea'||f.type==='multiple'||f.key==='unitId'||f.key==='permissions'}"><el-select v-if="f.options" v-model="dialog.data[f.key]" :multiple="f.type==='multiple'" filterable style="width:100%" placeholder="请选择"><el-option v-for="o in f.options" :key="o.value" :label="o.label" :value="o.value"/></el-select><el-input-number v-else-if="f.type==='number'||f.type==='decimal'" v-model="dialog.data[f.key]" :min="f.type==='number'?1:0.01" :max="f.type==='number'?100:10000000" :precision="f.type==='number'?0:2" style="width:100%"/><el-input v-else-if="f.type==='textarea'" v-model="dialog.data[f.key]" type="textarea" :rows="4"/><el-input v-else v-model="dialog.data[f.key]" :type="f.type||'text'" :show-password="f.type==='password'" :maxlength="f.type==='password'?128:500"/><small v-if="f.hint" class="field-hint">{{f.hint}}</small></el-form-item></fieldset></el-form><template #footer><el-button :disabled="saving" @click="dialog.open=false">取消</el-button><el-button type="primary" :loading="saving" @click="save">确认保存</el-button></template></el-dialog>
  </div>
</template>
