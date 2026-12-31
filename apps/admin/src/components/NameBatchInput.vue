<script setup lang="ts">
import {ref} from 'vue';
import {ElMessage} from 'element-plus';
const props=defineProps<{label:string;suffix:string}>();
const model=defineModel<string>({required:true});
const start=ref(1),end=ref(3),suffixText=ref(props.suffix);
function fill(){
  if(!Number.isInteger(start.value)||!Number.isInteger(end.value)||end.value<start.value||end.value-start.value>=100||!suffixText.value.trim())return ElMessage.warning('请输入有效编号范围，一次最多100个名称');
  model.value=Array.from({length:end.value-start.value+1},(_,i)=>`${start.value+i}${suffixText.value.trim()}`).join('\n');
}
</script>
<template>
  <el-form-item :label="label" required>
    <div class="name-input">
      <div class="name-range"><el-input-number v-model="start" :min="1" :max="999" :precision="0" :aria-label="label+'起始编号'"/><span>至</span><el-input-number v-model="end" :min="1" :max="999" :precision="0" :aria-label="label+'结束编号'"/><el-input v-model="suffixText" maxlength="10" :aria-label="label+'名称后缀'"/><el-button @click="fill">填入连续编号</el-button></div>
      <el-input v-model="model" type="textarea" :rows="3" :placeholder="'每行一个名称，例如：1'+suffix+'、2'+suffix+'；也可用逗号分隔'" :aria-label="label"/>
      <small>可直接修改下方名称，支持中文、字母和不连续编号；每行一个，或用逗号分隔。</small>
    </div>
  </el-form-item>
</template>
<style scoped>
.name-input{width:100%;}.name-range{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;}.name-range :deep(.el-input-number){width:112px;}.name-range :deep(.el-input){width:80px;}.name-range :deep(.el-input-number .el-input){width:100%;}small{display:block;margin-top:7px;font-size:12px;color:#7d8a9d;line-height:1.6;}
</style>
