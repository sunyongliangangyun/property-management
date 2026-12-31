<script setup>
import { ref,reactive,computed } from 'vue';
import { onLoad,onPullDownRefresh,onShow } from '@dcloudio/uni-app';
import { request,residenceRequest,money } from '../../api';

const user=ref(null),demo=ref(false),ready=ref(false),busy=ref(false),tab=ref('houses');
const houses=ref([]),activeHouse=ref(null),bills=ref([]),payments=ref([]),refunds=ref([]),selected=ref([]);
const refund=reactive({open:false,paymentId:'',billId:'',amount:'',reason:''});
const address=reactive({open:false,loading:false,communities:[],buildings:[],units:[],houses:[],communityIndex:-1,buildingIndex:-1,unitIndex:-1,houseIndex:-1,applicantName:''});
let addressVersion=0,residenceVersion=0,homeVersion=0;
const overview=ref({summary:{bill_count:0,outstanding_cents:0,overdue_count:0,due_soon_count:0,paid_order_count:0},reminders:[],orders:[]});
const homeError=ref(''),refreshing=ref(false);
const reminders=computed(()=>overview.value.reminders);
const allOrders=computed(()=>overview.value.orders);
const community=computed(()=>address.communities[address.communityIndex]);
const building=computed(()=>address.buildings[address.buildingIndex]);
const unit=computed(()=>address.units[address.unitIndex]);
const room=computed(()=>address.houses[address.houseIndex]);
const approvedCount=computed(()=>houses.value.filter(h=>h.status==='approved').length);
const outstanding=computed(()=>bills.value.filter(b=>b.outstanding_cents>0));
const total=computed(()=>outstanding.value.filter(b=>selected.value.includes(b.id)).reduce((sum,b)=>sum+b.outstanding_cents,0));
const tabs=[{id:'houses',name:'我的住宅'},{id:'bills',name:'住宅缴费'},{id:'payments',name:'已付订单'},{id:'reminders',name:'缴费提醒'},{id:'refunds',name:'退费进度'}];
const statusNames={unpaid:'待缴费',partial:'部分缴费',paid:'已支付',refunded:'已退费',pending:'待处理',processing:'退款中',success:'退款成功',failed:'退款失败',rejected:'已驳回',closed:'已关闭'};
const bindingNames={approved:'已认证',pending:'待物业审核',rejected:'认证未通过'};
const toast=title=>uni.showToast({title,icon:'none',duration:3000});
const fullAddress=h=>`${h.building_name} · ${h.unit_name} · ${h.room_no}`;
const paidTime=value=>value?new Date(value).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'}):'—';
const reminderText=r=>r.level==='overdue'?`已逾期 ${Math.abs(r.days_until_due)} 天`:r.days_until_due===0?'今日到期':r.level==='due_soon'?`${r.days_until_due} 天后到期`:'待缴费';
const houseDue=h=>reminders.value.filter(r=>r.property_id===h.property_id&&r.house_id===h.house_id).reduce((sum,r)=>sum+Number(r.outstanding_cents),0);
async function loadOverview(){const version=++homeVersion;try{const result=await request('/owner/overview');if(version===homeVersion){overview.value=result;homeError.value='';}}catch(e){if(version===homeVersion)homeError.value=e.message;throw e;}}
async function loadHome(){await Promise.all([loadResidences(),loadOverview()]);}
async function goReminder(r){const h=houses.value.find(h=>h.id===r.residence_id&&h.property_id===r.property_id);if(!h){await refresh();return toast('住宅状态已变更，请刷新后重试');}await useResidence(h);}
async function refundOrder(p){
 const targets=houses.value.filter(h=>h.property_id===p.property_id&&h.status==='approved'&&h.house_status!=='disabled'&&p.items.some(i=>i.house_id===h.house_id));
 if(!targets.length)return toast('住宅认证已变更，请联系物业处理原订单退费');
 async function choose(h){await useResidence(h,false);if(activeHouse.value?.id===h.id)await openRefund(p);}
 if(targets.length===1)return choose(targets[0]);
 uni.showActionSheet({itemList:targets.map(h=>`${h.community_name} ${fullAddress(h)}`),success:r=>choose(targets[r.tapIndex])});
}

function clearResidence(){residenceVersion++;activeHouse.value=null;bills.value=[];payments.value=[];refunds.value=[];selected.value=[];refund.open=false;uni.removeStorageSync('residenceToken');uni.removeStorageSync('activeResidence');}
function logout(){if(busy.value)return;homeVersion++;overview.value={summary:{},reminders:[],orders:[]};homeError.value='';uni.removeStorageSync('token');user.value=null;houses.value=[];address.open=false;clearResidence();tab.value='houses';}
async function loadResidences(){const identity=user.value?.id;const result=await request('/owner/residences');if(identity&&identity===user.value?.id)houses.value=result;}
async function loadHouse(){
 if(!activeHouse.value)return;
 const version=++residenceVersion;
 try{
  const result=await Promise.all([residenceRequest('/bills'),residenceRequest('/payments'),residenceRequest('/refunds')]);
  if(version!==residenceVersion)return;
  [bills.value,payments.value,refunds.value]=result;selected.value=[];
 }catch(e){
  if(version!==residenceVersion)return;
  if(!uni.getStorageSync('residenceToken')){clearResidence();tab.value='houses';}
  throw e;
 }
}
async function refresh(){if(busy.value){uni.stopPullDownRefresh();return;}if(refreshing.value){uni.stopPullDownRefresh();return;}refreshing.value=true;try{if(!user.value)return;await loadHome();if(activeHouse.value){const current=houses.value.find(h=>h.id===activeHouse.value.id&&h.status==='approved'&&h.house_status!=='disabled');if(!current){clearResidence();tab.value='houses';}else await loadHouse();}}catch(e){if(!uni.getStorageSync('token'))logout();toast(e.message);}finally{refreshing.value=false;uni.stopPullDownRefresh();}}
async function acceptLogin(result){uni.setStorageSync('token',result.token);clearResidence();user.value=result.user;demo.value=result.demo;tab.value='houses';await loadHome();}
async function demoLogin(){if(busy.value)return;busy.value=true;try{await acceptLogin(await request('/auth/mini/demo-login','POST',{provider:channel()}));}catch(e){toast(e.message);}finally{busy.value=false;}}
async function authorizeWechat(event){
 if(busy.value)return;
 const phoneCode=event.detail?.code;
 if(!phoneCode)return toast('需要授权手机号，用于核验住宅归属');
 busy.value=true;
 try{
  const login=await new Promise((resolve,reject)=>uni.login({provider:'weixin',success:resolve,fail:reject}));
  await acceptLogin(await request('/auth/mini/login','POST',{provider:'wechat',code:login.code,phoneCode}));
 }catch(e){toast(e.message||'微信授权未完成，请重试');}finally{busy.value=false;}
}
async function authorizeAlipay(){
 if(busy.value)return;busy.value=true;
 try{const login=await new Promise((resolve,reject)=>uni.login({scopes:['auth_base'],success:resolve,fail:reject}));await acceptLogin(await request('/auth/mini/login','POST',{provider:'alipay',code:login.code}));}
 catch(e){toast(e.message||'支付宝授权未完成，请重试');}finally{busy.value=false;}
}
function changeTab(next){if(busy.value)return;if(['bills','refunds'].includes(next)&&!activeHouse.value){tab.value='houses';toast('请先选择一套已认证住宅');return;}tab.value=next;}
async function useResidence(h,showBills=true){
 if(busy.value)return;
 if(h.status!=='approved')return toast(h.status==='pending'?'住宅正在等待物业审核':'认证未通过，请重新提交');
 if(h.house_status==='disabled')return toast('该住宅已停用，请联系物业');
 busy.value=true;clearResidence();
 try{const result=await request(`/owner/residences/${h.id}/select`,'POST',{propertyId:h.property_id});uni.setStorageSync('residenceToken',result.token);uni.setStorageSync('activeResidence',h.id);activeHouse.value=h;await loadHouse();if(showBills)tab.value='bills';}catch(e){clearResidence();toast(e.message);}finally{busy.value=false;}
}
async function openAddress(){
 addressVersion++;Object.assign(address,{open:true,loading:true,buildings:[],units:[],houses:[],communityIndex:-1,buildingIndex:-1,unitIndex:-1,houseIndex:-1,applicantName:['微信住户','支付宝住户'].includes(user.value?.name)?'':user.value?.name||''});
 try{address.communities=(await request('/owner/communities')).map(c=>({...c,display_name:`${c.name} · ${c.property_name}`}));}catch(e){toast(e.message);}finally{address.loading=false;}
}
function optionsQuery(){return `propertyId=${encodeURIComponent(community.value.property_id)}&communityId=${encodeURIComponent(community.value.id)}`;}
async function chooseCommunity(e){
 const version=++addressVersion;Object.assign(address,{communityIndex:Number(e.detail.value),buildingIndex:-1,unitIndex:-1,houseIndex:-1,buildings:[],units:[],houses:[],loading:true});
 try{const result=await request(`/owner/address-options?${optionsQuery()}`);if(version===addressVersion)address.buildings=result.buildings;}catch(e){toast(e.message);}finally{if(version===addressVersion)address.loading=false;}
}
async function chooseBuilding(e){
 const version=++addressVersion;Object.assign(address,{buildingIndex:Number(e.detail.value),unitIndex:-1,houseIndex:-1,units:[],houses:[],loading:true});
 try{const result=await request(`/owner/address-options?${optionsQuery()}&buildingId=${encodeURIComponent(building.value.id)}`);if(version===addressVersion)address.units=result.units;}catch(e){toast(e.message);}finally{if(version===addressVersion)address.loading=false;}
}
async function chooseUnit(e){
 const version=++addressVersion;Object.assign(address,{unitIndex:Number(e.detail.value),houseIndex:-1,houses:[],loading:true});
 try{const result=await request(`/owner/address-options?${optionsQuery()}&buildingId=${encodeURIComponent(building.value.id)}&unitId=${encodeURIComponent(unit.value.id)}`);if(version===addressVersion)address.houses=result.houses;}catch(e){toast(e.message);}finally{if(version===addressVersion)address.loading=false;}
}
function closeAddress(){if(busy.value)return;addressVersion++;address.open=false;}
async function bindResidence(){
 if(busy.value)return;if(!room.value)return toast('请完整选择小区、楼栋、单元和门牌');if(!address.applicantName.trim())return toast('请填写住户姓名');
 busy.value=true;
 try{const result=await request('/owner/residences','POST',{propertyId:community.value.property_id,houseId:room.value.id,applicantName:address.applicantName.trim()});address.open=false;tab.value='houses';await loadHome();toast(result.status==='approved'?'住宅已添加，可以选择去缴费':result.status==='pending'?'已提交住宅认证，等待物业审核':'住宅已添加');}catch(e){toast(e.message);}finally{busy.value=false;}
}
function selectBill(key){if(busy.value)return;selected.value=selected.value.includes(key)?selected.value.filter(x=>x!==key):[...selected.value,key];}
function channel(){let result='wechat';
 // #ifdef MP-ALIPAY
 result='alipay';
 // #endif
 return result;
}
async function complete(p){if(!demo.value)throw new Error('真实支付尚未配置，请联系物业');await residenceRequest(`/payments/${p.id}/demo-complete`,'POST',{amountCents:p.amount_cents,merchantNo:p.merchant_no,tradeNo:`DEMO-${p.id}`});toast('演示缴费成功，无真实扣款');await Promise.all([loadHouse(),loadOverview()]);}
async function pay(){if(busy.value)return;if(!activeHouse.value||!selected.value.length)return toast('请选择当前住宅的待缴账单');busy.value=true;try{const p=await residenceRequest('/payments','POST',{billIds:selected.value,channel:channel(),idempotencyKey:`mini-${Date.now()}-${Math.random().toString(36).slice(2)}`});await complete(p);}catch(e){toast(e.message);}finally{busy.value=false;}}
async function continuePay(p){if(busy.value)return;busy.value=true;try{await complete(p);}catch(e){toast(e.message);}finally{busy.value=false;}}
async function closePayment(p){if(busy.value)return;busy.value=true;try{await residenceRequest(`/payments/${p.id}/close`,'POST');await loadHouse();}catch(e){toast(e.message);}finally{busy.value=false;}}
async function openRefund(p){try{const items=await residenceRequest(`/payments/${p.id}/items`);const available=items.map(i=>({...i,bill:bills.value.find(b=>b.id===i.bill_id)})).filter(i=>i.bill?.paid_cents>0);if(!available.length)return toast('当前住宅暂无可退账单');uni.showActionSheet({itemList:available.map(i=>`${i.bill.fee_name} ${i.bill.period}`),success(r){const i=available[r.tapIndex];Object.assign(refund,{open:true,paymentId:p.id,billId:i.bill_id,amount:money(Math.min(i.amount_cents,i.bill.paid_cents)),reason:''});}});}catch(e){toast(e.message);}}
async function submitRefund(){if(busy.value)return;busy.value=true;try{await residenceRequest('/refunds','POST',{paymentId:refund.paymentId,billId:refund.billId,amountCents:Math.round(Number(refund.amount)*100),reason:refund.reason});refund.open=false;tab.value='refunds';toast('已提交，等待物业审核');await Promise.all([loadHouse(),loadOverview()]);}catch(e){toast(e.message);}finally{busy.value=false;}}
onLoad(async()=>{
 try{
  demo.value=(await request('/health')).demo;
  if(uni.getStorageSync('token')){
   const me=await request('/auth/me');
   if(!me.resident_session){logout();return;}
   user.value=me;await loadHome();
   const saved=uni.getStorageSync('activeResidence'),h=houses.value.find(h=>h.id===saved&&h.status==='approved');
   if(h)await useResidence(h,false);else clearResidence();
  }
 }catch(e){if(!uni.getStorageSync('token'))logout();toast(e.message);}finally{ready.value=true;}
});
onShow(()=>{if(ready.value&&user.value&&!busy.value)refresh();});
onPullDownRefresh(refresh);
</script>

<template>
 <view v-if="!ready" class="empty">正在连接业主服务…</view>
 <view v-else-if="!user" class="section login">
   <view class="app-logo">栖云 <text>业主服务</text></view><view class="welcome">管理您的住宅与缴费</view><view class="sub">登录后可关联住宅、查询账单和缴费记录。</view>
   <view class="card login-card"><view class="title">登录业主账户</view><view class="sub">首次使用时，登录后添加您的住宅。</view>
   <button v-if="demo" class="primary demo-authorize" :disabled="busy" :loading="busy" @click="demoLogin">体验授权登录（演示）</button>
   <template v-else>
    <!-- #ifdef MP-WEIXIN -->
    <button class="primary wechat-authorize" open-type="getPhoneNumber" :disabled="busy" :loading="busy" @getphonenumber="authorizeWechat">微信授权登录</button>
    <!-- #endif -->
    <!-- #ifdef MP-ALIPAY -->
    <button class="primary alipay-authorize" :disabled="busy" :loading="busy" @click="authorizeAlipay">支付宝授权登录</button>
    <!-- #endif -->
   </template>
   <view class="privacy-note">登录后需单独添加住宅。房屋信息核验通过后即可查看账单。</view>
  </view>
 </view>
 <view v-else>
   <view class="hero"><view class="row"><view><view class="sub">业主服务</view><view class="welcome">{{user.name}}，您好</view></view><text class="logout" @click="logout">退出登录</text></view><view class="hero-note">{{approvedCount}} 套已认证住宅</view></view>
  <view class="tabs"><text v-for="t in tabs" :key="t.id" :class="{active:tab===t.id}" @click="changeTab(t.id)">{{t.name}}</text></view>
  <view class="section content">
   <view v-if="homeError" class="home-error" @click="refresh">数据刷新失败：{{homeError}} · 点击重试</view>
   <template v-if="tab==='houses'">
    <view class="home-summary"><view class="summary-top"><view><view class="current-label">我的缴费概况</view><view class="summary-amount">¥ {{money(overview.summary.outstanding_cents)}}</view><view class="sub">{{overview.summary.bill_count||0}} 笔待缴 · {{overview.summary.overdue_count||0}} 笔已逾期</view></view><button class="reminder-entry" @click="changeTab('reminders')">查看提醒 ›</button></view><view class="summary-bottom"><text @click="changeTab('payments')">已支付 {{overview.summary.paid_order_count||0}} 笔订单 ›</text><text>{{overview.summary.due_soon_count||0}} 笔 7 天内到期</text></view></view>
    <view class="row section-heading"><view class="title">我的住宅 <text class="small-count">{{houses.length}}</text></view><button class="add-residence" :disabled="busy" @click="openAddress">＋ 添加住宅</button></view>
    <view v-if="!houses.length" class="empty-home"><view class="empty-home-icon">⌂</view><view class="title">暂无关联住宅</view><view class="sub">添加住宅后，可查询对应账单和缴费记录。</view><button class="primary" :disabled="busy" @click="openAddress">添加住宅</button></view>
    <view v-for="h in houses" :key="h.id" class="card residence-card" :class="{selected:activeHouse?.id===h.id}">
     <view class="row residence-top"><view class="residence-property">{{h.property_name}}</view><text class="binding-status" :class="h.status">{{h.house_status==='disabled'?'房屋已停用':bindingNames[h.status]}}</text></view>
     <view class="title residence-title">{{h.community_name}}</view><view class="address-line residence-address">{{fullAddress(h)}}</view>
     <view v-if="h.status==='approved'&&h.house_status!=='disabled'" class="residence-balance"><view class="balance-label">{{homeError?'待缴金额暂不可用':'当前待缴'}}</view><view class="balance-value">{{homeError?'—':`¥ ${money(houseDue(h))}`}}</view></view>
     <view v-if="h.status==='approved'" class="row house-area"><text class="muted">建筑面积</text><text>{{(h.area_hundredths/100).toFixed(2)}} ㎡</text></view>
     <view v-else class="review-tip">{{h.status==='pending'?'住宅关系正在等待物业核验，通过后才可查看账单。':h.review_note||'请核对住宅信息后重新提交认证。'}}</view>
     <button v-if="h.status==='approved'" class="primary pay-residence" :disabled="busy||h.house_status==='disabled'" @click="useResidence(h)">{{activeHouse?.id===h.id?'查看账单':'进入住宅'}} <text>›</text></button>
     <button v-else-if="h.status==='rejected'" :disabled="busy" @click="openAddress">重新选择住宅</button>
    </view>
    <view class="recent-orders"><view class="row section-heading"><view class="title">最近支付订单</view><text class="order-more" @click="changeTab('payments')">全部订单 ›</text></view><view v-for="p in allOrders.slice(0,3)" :key="`${p.property_id}-${p.id}`" class="recent-order" @click="changeTab('payments')"><view><view>{{p.property_name}} · {{p.items[0]?.room_no||'物业缴费'}}</view><view class="sub">{{paidTime(p.paid_at)}}</view></view><view class="price">¥ {{money(p.amount_cents)}}</view></view><view v-if="!allOrders.length" class="sub">{{homeError?'订单暂不可用，请重试':'暂无本人已支付订单；认领房屋不会展示其他住户的支付记录。'}}</view></view>
   </template>
   <template v-else-if="tab==='payments'">
    <view class="row section-heading"><view class="title">全部已支付订单</view><text class="muted small">{{allOrders.length}} 笔</text></view><view class="sub">跨住宅汇总本人已支付记录，无需先选择房屋。</view>
    <view v-for="p in allOrders" :key="`${p.property_id}-${p.id}`" class="card paid-order"><view class="row"><view class="title">{{p.channel==='wechat'?'微信支付':'支付宝'}}</view><text class="binding-status approved">{{Number(p.refunded_cents)===Number(p.amount_cents)?'已全额退费':Number(p.refunded_cents)>0?'部分退费':'已支付'}}</text></view><view class="price bill-amount">¥ {{money(p.amount_cents)}}</view><view v-for="i in p.items" :key="i.bill_id" class="order-item"><view>{{i.community_name}} · {{i.room_no}}</view><view class="sub">{{i.building_name}} / {{i.unit_name}} · {{i.fee_name}} {{i.period}}</view></view><view class="sub">收款物业：{{p.property_name}}<br/>支付时间：{{paidTime(p.paid_at)}}<br/>订单号：{{p.id}}</view><view v-if="Number(p.refunded_cents)>0" class="sub">已退 ¥ {{money(p.refunded_cents)}} · 实付净额 ¥ {{money(p.net_paid_cents)}}</view><view class="button-row"><button :disabled="busy||Number(p.refunded_cents)>=Number(p.amount_cents)" @click="refundOrder(p)">申请退费</button></view></view>
    <view v-if="!allOrders.length" class="empty">{{homeError?'订单加载失败，请点击上方重试':'暂无本人已支付订单'}}</view>
    <template v-if="activeHouse&&payments.some(p=>p.status==='pending')"><view class="title section-heading">当前住宅待支付订单</view><view v-for="p in payments.filter(p=>p.status==='pending')" :key="p.id" class="card"><view>{{activeHouse.community_name}} · {{activeHouse.room_no}}</view><view class="price bill-amount">¥ {{money(p.amount_cents)}}</view><view class="button-row"><button :disabled="busy" @click="closePayment(p)">关闭订单</button><button class="primary" :disabled="!demo||busy" @click="continuePay(p)">继续演示支付</button></view></view></template>
   </template>
   <template v-else-if="tab==='reminders'">
    <view class="row section-heading"><view class="title">缴费提醒</view><text class="muted small">{{overview.summary.bill_count||0}} 笔待缴</text></view><view class="reminder-explanation">按北京时间判断到期日，已逾期优先显示；支付或退款后自动更新。提醒在小程序内展示。</view>
    <view v-for="r in reminders" :key="`${r.property_id}-${r.bill_id}`" class="card reminder-card"><view class="row"><view class="title">{{r.fee_name}}</view><text class="binding-status" :class="r.level">{{reminderText(r)}}</text></view><view class="address-line">{{r.community_name}} · {{r.room_no}}</view><view class="sub">{{r.building_name}} / {{r.unit_name}} · {{r.period}}<br/>截止 {{r.due_date}}</view><view class="row bill-amount"><text class="price">¥ {{money(r.outstanding_cents)}}</text><button class="primary go-reminder" :disabled="busy" @click="goReminder(r)">去缴费 →</button></view></view><view v-if="!reminders.length" class="empty">{{homeError?'提醒加载失败，请点击上方重试':approvedCount?'暂无待缴费用':'关联并认证房屋后，这里将显示缴费提醒'}}</view>
   </template>
   <template v-else>
    <view v-if="activeHouse" class="current-residence"><view class="row"><view><view class="current-label">当前住宅</view><view class="title">{{activeHouse.community_name}} · {{activeHouse.room_no}}</view><view class="sub">{{activeHouse.building_name}} · {{activeHouse.unit_name}}</view></view><button :disabled="busy" @click="changeTab('houses')">切换住宅 ›</button></view></view>
    <template v-if="tab==='bills'">
     <view class="row section-heading"><view class="title">待缴费用</view><text class="muted small">{{outstanding.length}} 笔账单</text></view>
     <view v-for="b in outstanding" :key="b.id" class="card bill" @click="selectBill(b.id)"><view class="row"><view class="title">{{b.fee_name}}</view><text class="check" :class="{checked:selected.includes(b.id)}">{{selected.includes(b.id)?'✓':''}}</text></view><view class="sub">收费周期 {{b.period}}<br/>缴费截止 {{b.due_date}}</view><view class="row bill-amount"><text class="muted">{{statusNames[b.status]}}</text><text class="price">¥ {{money(b.outstanding_cents)}}</text></view></view>
     <view v-if="!outstanding.length" class="empty">此住宅暂无待缴费用，感谢您的支持。</view>
     <view v-if="outstanding.length" class="pay-bar"><view><view class="sub">已选 {{selected.length}} 笔 · 当前住宅</view><text class="price">¥ {{money(total)}}</text></view><button class="primary" :disabled="!selected.length||busy||!demo" :loading="busy" @click="pay">{{demo?'演示缴费':'支付待配置'}}</button></view>
    </template>
    <template v-if="tab==='refunds'"><view v-for="r in refunds" :key="r.id" class="card"><view class="row"><view class="title">{{r.fee_name}}</view><text>{{r.status==='pending'?'待审核':statusNames[r.status]}}</text></view><view class="price bill-amount">¥ {{money(r.amount_cents)}}</view><view class="sub">申请原因：{{r.reason}}<br/>审核备注：{{r.review_note||'等待物业处理'}}</view></view><view v-if="!refunds.length" class="empty">此住宅暂无退费申请</view></template>
   </template>
  </view>
 </view>

 <view v-if="address.open" class="address-mask"><view class="address-panel"><view class="row address-heading"><view><view class="current-label">把家添加到栖云</view><view class="title">添加我的住宅</view></view><text class="close-address" @click="closeAddress">×</text></view><scroll-view scroll-y class="address-scroll"><view class="address-form"><view class="sub address-intro">请按实际居住地址选择，可重复添加多套住宅。</view>
  <text class="field-label">小区</text><picker class="community-picker" :range="address.communities" range-key="display_name" :value="Math.max(address.communityIndex,0)" :disabled="address.loading||busy" @change="chooseCommunity"><view class="picker-field" :class="{placeholder:!community}"><text>{{community?`${community.name} · ${community.property_name}`:'请选择小区'}}</text><text>⌄</text></view></picker><view v-if="community" class="picker-address">{{community.address}}</view><view v-if="!address.loading&&!address.communities.length" class="sub">暂无可选小区，请联系物业录入档案。</view>
  <view class="two-columns"><view><text class="field-label">楼栋</text><picker class="building-picker" :range="address.buildings" range-key="name" :value="Math.max(address.buildingIndex,0)" :disabled="!community||address.loading||busy" @change="chooseBuilding"><view class="picker-field" :class="{placeholder:!building}"><text>{{building?.name||'请选择楼栋'}}</text><text>⌄</text></view></picker></view><view><text class="field-label">单元</text><picker class="unit-picker" :range="address.units" range-key="name" :value="Math.max(address.unitIndex,0)" :disabled="!building||address.loading||busy" @change="chooseUnit"><view class="picker-field" :class="{placeholder:!unit}"><text>{{unit?.name||'请选择单元'}}</text><text>⌄</text></view></picker></view></view>
  <text class="field-label">门牌号</text><picker class="house-picker" :range="address.houses" range-key="room_no" :value="Math.max(address.houseIndex,0)" :disabled="!unit||address.loading||busy" @change="address.houseIndex=Number($event.detail.value)"><view class="picker-field" :class="{placeholder:!room}"><text>{{room?`${room.room_no} 室`:'请选择门牌号'}}</text><text>⌄</text></view></picker>
  <view v-if="unit&&!address.loading&&!address.houses.length" class="sub">此单元暂无可添加房屋，请联系物业。</view>
  <text class="field-label">住户姓名</text><input v-model="address.applicantName" class="applicant-input" placeholder="填写您的真实姓名" maxlength="80" :disabled="busy"/>
  <view class="verification-note"><text>住宅归属核验</text><view>申请姓名与房屋登记业主姓名一致时自动认证；不一致时由物业审核。微信和支付宝可分别申请同一套住宅，认证后共用该住宅的账单。认领不更改房屋产权资料。</view></view>
 </view></scroll-view><view class="address-bottom"><button class="primary bind-residence" :disabled="busy||address.loading||!room" :loading="busy" @click="bindResidence">确认添加住宅</button></view></view></view>
 <view v-if="refund.open" class="modal-mask"><view class="modal card"><view class="title">申请退费</view><view class="sub">审核通过后原路退回；退款后相应金额恢复为待缴。</view><text class="field-label">退款金额（元）</text><input v-model="refund.amount" type="digit"/><text class="field-label">退费原因</text><textarea v-model="refund.reason" placeholder="请说明退费原因，至少2个字" maxlength="500"/><view class="button-row"><button :disabled="busy" @click="refund.open=false">取消</button><button class="primary" :loading="busy" :disabled="busy" @click="submitRefund">提交申请</button></view></view></view>
</template>

<style scoped>
.login{padding:65rpx 38rpx}.app-logo{font-size:50rpx;color:#246b51;letter-spacing:8rpx}.welcome{font-size:44rpx;font-weight:600;margin:25rpx 0}.login>.sub{font-size:27rpx;line-height:1.9}.login-illustration{height:230rpx;position:relative;margin:20rpx auto 10rpx;width:330rpx}.roof{position:absolute;top:35rpx;left:55rpx;width:140rpx;height:140rpx;transform:rotate(45deg);background:#dfe8d4;border-radius:18rpx}.home-shape{position:absolute;top:100rpx;left:50rpx;height:115rpx;width:150rpx;background:#edf1e4;border-radius:0 0 8rpx 8rpx;border-bottom:5rpx solid #cdddc2}.window{position:absolute;top:20rpx;left:23rpx;background:#90ad83;width:32rpx;height:37rpx;border:5rpx solid white}.door{position:absolute;bottom:0;right:22rpx;width:41rpx;height:72rpx;background:#76976d;border-radius:4rpx 4rpx 0 0}.tree{position:absolute;right:30rpx;top:80rpx;width:80rpx;height:115rpx;border-radius:50%;background:#b8cdaa;border-bottom:22rpx solid #9db98b}.login-card{text-align:center;margin-top:15rpx}.login-card .primary{margin-top:35rpx}.privacy-note{font-size:21rpx;color:#97a68d;line-height:1.9;margin-top:25rpx}.hero{padding:35rpx 35rpx 43rpx;background:#163f36;color:#e2ebd4}.hero .sub{color:#a3bc99}.hero .welcome{font-size:40rpx;margin:22rpx 0 14rpx}.hero-note{font-size:24rpx;color:#a3bc99}.logout{color:#abc29e;font-size:24rpx}.tabs{display:flex;gap:28rpx;overflow-x:auto;justify-content:space-between;padding:24rpx 25rpx 0;background:white;font-size:26rpx;white-space:nowrap}.tabs text{padding:15rpx 0 25rpx;color:#96a489}.tabs .active{color:#246b51;font-weight:600;border-bottom:5rpx solid #246b51}.content{padding-top:0;padding-bottom:180rpx}.section-heading{padding:30rpx 0 5rpx}.section-heading .title{font-size:30rpx}.small-count{font-size:22rpx;background:#e8efdf;color:#7f9673;padding:3rpx 12rpx;border-radius:9rpx;margin-left:8rpx;font-weight:400}.add-residence{font-size:24rpx;color:#246b51;border:1rpx solid #b9cfab;background:transparent;border-radius:10rpx;margin:0;padding:0 16rpx;line-height:2.4}.residence-card{padding:30rpx}.residence-card.selected{border-color:#88aa75}.residence-eyebrow{font-size:23rpx;color:#98a78b}.binding-status{font-size:21rpx;border-radius:7rpx;padding:7rpx 12rpx;background:#f3efdf;color:#a48a4d}.binding-status.approved{background:#eaf2e2;color:#6a885a}.binding-status.rejected{background:#f4ece6;color:#ae8b75}.residence-title{margin-top:25rpx;font-size:33rpx}.address-line{margin-top:15rpx;font-size:28rpx;color:#728867}.house-area{border-top:1rpx solid #edf0e8;margin-top:25rpx;padding:25rpx 0;font-size:25rpx}.pay-residence text{margin-left:18rpx}.review-tip{font-size:24rpx;line-height:1.9;color:#a3946d;margin:25rpx 0 10rpx}.list-note{font-size:22rpx;color:#a0ac96;text-align:center;line-height:1.8;margin-top:30rpx}.empty-home{padding:55rpx 25rpx;background:white;border:1rpx dashed #ceddc1;border-radius:18rpx;text-align:center;margin-top:25rpx}.empty-home-icon{font-size:85rpx;line-height:1.2;color:#92ae80;margin-bottom:20rpx}.empty-home .primary{margin-top:35rpx}.current-residence{background:#eaf0e1;border:1rpx solid #dae6cf;border-radius:16rpx;padding:28rpx;margin-top:28rpx}.current-residence .title{font-size:29rpx;margin-top:13rpx}.current-residence .sub{font-size:22rpx;margin-top:8rpx}.current-residence button{margin:0;background:transparent;color:#53754b;font-size:23rpx;padding:0;white-space:nowrap}.current-label{font-size:21rpx;letter-spacing:2rpx;color:#91a27e}.bill-amount{margin-top:28rpx}.small{font-size:23rpx}.check{display:flex;align-items:center;justify-content:center;width:36rpx;height:36rpx;border:2rpx solid #cbd9be;border-radius:50%;color:white}.checked{background:#246b51;border-color:#246b51}.pay-bar{position:fixed;bottom:0;left:0;right:0;background:white;padding:20rpx 35rpx calc(20rpx + env(safe-area-inset-bottom));display:flex;justify-content:space-between;align-items:center;box-shadow:0 -6rpx 20rpx #173b2810}.pay-bar button{width:260rpx;margin:0}.pay-bar .sub{margin:0 0 6rpx}.address-mask,.modal-mask{position:fixed;inset:0;display:flex;align-items:flex-end;justify-content:center;background:#09271c99;z-index:20}.address-panel{background:#fff;width:100%;max-height:93vh;border-radius:30rpx 30rpx 0 0;display:flex;flex-direction:column;overflow:hidden}.address-heading{padding:32rpx 36rpx 27rpx;border-bottom:1rpx solid #edf1e8}.address-heading .title{font-size:35rpx;margin-top:10rpx}.close-address{font-size:50rpx;color:#8fa084;line-height:1;padding:10rpx}.address-scroll{height:900rpx;max-height:66vh}.address-form{padding:0 36rpx 30rpx}.address-intro{margin:22rpx 0 30rpx;font-size:24rpx}.field-label{display:block;font-size:25rpx;color:#6d8260;margin:25rpx 0 15rpx}.picker-field{display:flex;justify-content:space-between;align-items:center;gap:15rpx;padding:23rpx 22rpx;background:#f5f7f1;border:1rpx solid #e4ebdd;border-radius:10rpx;min-height:86rpx;font-size:27rpx;color:#4e7048}.picker-field.placeholder{color:#a9b49b}.picker-address{font-size:21rpx;color:#a2ae97;margin:10rpx 0;line-height:1.7}.two-columns{display:grid;grid-template-columns:1fr 1fr;gap:22rpx}.applicant-input,input,textarea{background:#f5f8f1;border:1rpx solid #e8edde;border-radius:10rpx;padding:22rpx;margin:15rpx 0 25rpx;box-sizing:border-box;width:100%;font-size:28rpx}input{height:88rpx}.verification-note{background:#f2f5ed;padding:23rpx;border-radius:12rpx;margin-top:28rpx}.verification-note>text{font-size:24rpx;color:#7a9169}.verification-note>view{font-size:21rpx;color:#a1ac95;line-height:1.9;margin-top:8rpx}.address-bottom{padding:23rpx 36rpx calc(23rpx + env(safe-area-inset-bottom));border-top:1rpx solid #edf1e8;background:white}.modal-mask{align-items:center}.modal{width:85%;max-height:85vh;overflow-y:auto;box-sizing:border-box}textarea{height:180rpx}
.home-summary{margin-top:24rpx;padding:28rpx;background:#fff;border:1rpx solid #e7ebe7;border-radius:16rpx}.summary-amount{font-size:46rpx;color:#253b32;margin-top:12rpx}.reminder-entry{color:#426a58}.summary-bottom{border-color:#edf0ed;color:#68766e}.claim-flow{color:#79857d}.claim-flow>text{color:#475b50}.house-reminder{color:#99743b}.recent-order{border-color:#edf0ed;border-radius:0}.order-more{color:#496c58}.home-error{border-radius:10rpx}
</style>
<style scoped>
.login{padding:105rpx 38rpx 60rpx;min-height:100vh;box-sizing:border-box;background:#f5f5f2}
.app-logo{display:flex;align-items:center;gap:16rpx;color:#244c42;font-size:38rpx;font-weight:600;letter-spacing:2rpx}
.app-logo text{font-size:23rpx;font-weight:400;letter-spacing:0;color:#87928a;border-left:1rpx solid #d7ddd8;padding-left:16rpx}
.welcome{font-size:40rpx;font-weight:600;letter-spacing:0;color:#202c28;margin:48rpx 0 14rpx}
.login>.sub{font-size:26rpx;color:#7b8780;line-height:1.7}
.login-card{margin-top:70rpx;padding:36rpx 30rpx;text-align:left;border:1rpx solid #e8ebe8;border-radius:18rpx;box-shadow:0 8rpx 28rpx #233b2d08}
.login-card .title{font-size:30rpx;color:#27342e}
.login-card .sub{font-size:23rpx;color:#87928a;margin-top:10rpx}
.login-card .primary{margin-top:34rpx}
.privacy-note{font-size:22rpx;color:#8b958e;margin-top:24rpx}
.hero{padding:34rpx 34rpx 30rpx;background:#21483e;color:#fff}
.hero .sub{font-size:22rpx;color:#bdcbc3;letter-spacing:1rpx}
.hero .welcome{font-size:38rpx;color:#fff;margin:12rpx 0}
.hero-note{font-size:23rpx;color:#c4d2ca}
.logout{color:#d3ded7;font-size:23rpx;padding:10rpx 0 10rpx 20rpx}
.tabs{position:sticky;top:0;z-index:5;justify-content:flex-start;gap:38rpx;overflow-x:auto;padding:0 30rpx;background:#fff;border-bottom:1rpx solid #e9ece9;font-size:25rpx}
.tabs text{flex:none;padding:23rpx 0 20rpx;color:#7e8982}
.tabs .active{color:#244c42;font-weight:600;border-bottom:4rpx solid #244c42}
.content{padding:0 28rpx 180rpx}
.current-label{font-size:22rpx;letter-spacing:0;color:#7d8981}
.section-heading{padding:28rpx 0 4rpx}
.section-heading .title{font-size:30rpx;color:#26352e}
.small-count{background:#eef2ee;color:#586d60}
.add-residence{color:#3e6653;border-color:#b9c9be;border-radius:8rpx}
.card{border:1rpx solid #e8ece8;border-radius:14rpx;padding:26rpx;margin:18rpx 0;box-shadow:0 4rpx 14rpx #1c332408}
.residence-card.selected{border-color:#9caf9f}
.residence-eyebrow,.muted{color:#829087}
.residence-title{margin-top:19rpx;color:#28372f}
.address-line{color:#566a5d}
.binding-status{border-radius:6rpx;background:#f3f0e7;color:#927b45}
.binding-status.approved{background:#edf3ee;color:#52745e}
.binding-status.rejected{background:#f5ece9;color:#a26c59}
.house-area{border-color:#edf0ed;padding:18rpx 0;margin-top:20rpx}
.primary{background:#315d4b!important;border-radius:10rpx}
.empty-home{border:1rpx solid #e4e9e4;border-radius:14rpx}
.empty-home-icon{color:#52745e}
.current-residence{background:#f0f4f0;border-color:#e2e9e3;border-radius:12rpx}
.current-residence .title{color:#293830}
.check{border-color:#c8d1ca}
.checked{background:#315d4b;border-color:#315d4b}
.price{color:#856637}
.recent-order{border-color:#edf0ed;border-radius:0;padding:20rpx 8rpx}
.order-more{color:#496c58}
.pay-bar{box-shadow:0 -5rpx 20rpx #1c332410}
.section-heading{margin-top:12rpx}
.residence-card{padding:0 28rpx 24rpx;overflow:hidden}
.residence-top{margin:0 -28rpx;padding:20rpx 28rpx;background:#f7f8f6;border-bottom:1rpx solid #edf0ed}
.residence-property{font-size:22rpx;color:#76837a}
.residence-title{font-size:32rpx;margin-top:25rpx}
.residence-address{margin-top:10rpx;font-size:25rpx;color:#68766d}
.residence-balance{display:flex;align-items:center;justify-content:space-between;margin-top:24rpx;padding:18rpx 20rpx;background:#f5f7f4;border-radius:9rpx}
.balance-label{font-size:23rpx;color:#7c8880}
.balance-value{font-size:30rpx;font-weight:600;color:#344b3e}
.house-area{font-size:23rpx;border-top:0;padding:18rpx 4rpx 0;margin-top:14rpx}
.pay-residence{margin:22rpx 0 0;width:100%;font-size:26rpx;line-height:2.7}
.review-tip{margin:20rpx 0 0;padding:16rpx;background:#f7f4ed;border-radius:8rpx;font-size:23rpx;color:#8b784e}
.empty-home{padding:45rpx 28rpx;border-style:solid}
.empty-home-icon{font-size:64rpx;color:#71877a}
.empty-home .title{font-size:29rpx;color:#2d3b33}
.empty-home .sub{font-size:23rpx}
</style>
