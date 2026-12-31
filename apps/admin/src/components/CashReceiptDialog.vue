<script setup lang="ts">
import { computed,reactive,ref,watch } from 'vue';
import { ElMessage } from 'element-plus';
import { api,money,statuses } from '../api';
const props=defineProps<{bill:Record<string,any>}>();
const emit=defineEmits(['close','saved']);
const saving=ref(false),idempotencyKey=crypto.randomUUID();
const form=reactive({settlement:'full',amount:props.bill.outstanding_cents/100,note:''});
const amountCents=computed(()=>Math.round(Number(form.amount)*100));
const afterStatus=computed(()=>props.bill.paid_cents+amountCents.value>=props.bill.amount_cents+props.bill.late_fee_cents?'paid':'partial');
watch(()=>form.settlement,value=>{if(value==='full')form.amount=props.bill.outstanding_cents/100;});
async function submit(){
 if(saving.value)return;
 if(!Number.isSafeInteger(amountCents.value)||amountCents.value<=0)return ElMessage.warning('请输入实际收到的现金金额');
 if(form.settlement==='partial'&&amountCents.value>=props.bill.outstanding_cents)return ElMessage.warning('部分缴费金额应小于待缴金额，请选择全部缴清');
 if(form.note.trim().length<2)return ElMessage.warning('请填写收款备注，至少2个字');
 saving.value=true;
 try{
  await api(`/bills/${props.bill.id}/cash-receipts`,'POST',{method:'cash',settlement:form.settlement,amountCents:amountCents.value,note:form.note.trim(),idempotencyKey});
  ElMessage.success('现金收款已登记，账单状态已更新');emit('saved');
 }catch(e){ElMessage.error(e instanceof Error?e.message:'登记失败');}finally{saving.value=false;}
}
</script>
<template>
 <el-dialog :model-value="true" title="登记现场现金缴费" width="600px" align-center :close-on-click-modal="false" :show-close="!saving" :close-on-press-escape="!saving" :before-close="(done:()=>void)=>{if(!saving){emit('close');done();}}">
  <div class="cash-bill"><b>{{bill.community_name}} · {{bill.building_name}} · {{bill.unit_name}} · {{bill.room_no}}</b><p>{{bill.fee_name}} · {{bill.period}}</p><div>当前状态：{{statuses[bill.status]}}<span>待缴：<strong>{{money(bill.outstanding_cents)}}</strong></span></div></div>
  <el-form label-position="top" :disabled="saving" class="cash-form" @submit.prevent="submit">
   <el-form-item label="本次缴费情况"><el-select v-model="form.settlement" aria-label="现场缴费情况"><el-option label="全部缴清" value="full"/><el-option label="部分缴费" value="partial"/></el-select></el-form-item>
   <el-form-item label="缴费方式"><el-select model-value="cash" disabled aria-label="现场缴费方式"><el-option label="现金（现场收款）" value="cash"/></el-select></el-form-item>
   <el-form-item label="本次实收金额（元）"><el-input-number v-model="form.amount" :precision="2" :min="0.01" :max="bill.outstanding_cents/100" :disabled="form.settlement==='full'" :controls="false" aria-label="现金实收金额" style="width:100%"/></el-form-item>
   <el-form-item label="登记后账单状态"><el-input :model-value="statuses[afterStatus]" disabled/></el-form-item>
   <el-form-item label="收款备注" class="cash-note"><el-input v-model="form.note" type="textarea" :rows="3" maxlength="500" show-word-limit placeholder="例如：业主到物业服务中心现金缴费，收据编号……" aria-label="现金收款备注"/></el-form-item>
  </el-form>
  <p class="cash-help">确认前请核对已实际收到的现金。登记后将保留经办人、时间、金额和备注，在线交易仍按微信／支付宝流水区分。</p>
  <template #footer><el-button :disabled="saving" @click="emit('close')">取消</el-button><el-button type="primary" :loading="saving" @click="submit">确认现金已收</el-button></template>
 </el-dialog>
</template>
<style scoped>
.cash-bill{border:1px solid #dce6f6;border-radius:8px;padding:17px;background:#f7faff;color:#506581}.cash-bill b{font-size:14px;font-weight:500}.cash-bill p{font-size:12px;margin:9px 0 16px;color:#8c9aad}.cash-bill>div{display:flex;justify-content:space-between;font-size:12px}.cash-bill strong{color:#a47d3e}.cash-form{display:grid;grid-template-columns:1fr 1fr;gap:0 20px;margin-top:24px}.cash-form .el-select{width:100%}.cash-note{grid-column:span 2}.cash-help{font-size:12px;color:#99a5b5;line-height:1.8;margin:0}@media(max-width:600px){.cash-form{grid-template-columns:1fr}.cash-note{grid-column:auto}}
</style>
