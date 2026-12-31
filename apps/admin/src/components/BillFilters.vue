<script setup lang="ts">
import { computed } from 'vue';
import { Search,RefreshLeft } from '@element-plus/icons-vue';
import { statuses } from '../api';
type Row=Record<string,any>;
type Node={value:string;label:string;children?:Node[]};
const props=defineProps<{bills:Row[];houseNode:string;period:string;fee:string;status:string;search:string}>();
const emit=defineEmits(['update:houseNode','update:period','update:fee','update:status','update:search','reset']);
const periods=computed(()=>[...new Set(props.bills.map(b=>b.period as string))].sort().reverse());
const fees=computed(()=>[...new Map(props.bills.map(b=>[b.fee_item_id,{id:b.fee_item_id,name:b.fee_name}])).values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN')));
const tree=computed(()=>{
  const roots:Node[]=[],nodes=new Map<string,Node>();
  for(const b of props.bills){
    let siblings=roots;
    for(const [type,id,label] of [['community',b.community_id,b.community_name],['building',b.building_id,b.building_name],['unit',b.unit_id,b.unit_name],['house',b.house_id,b.room_no]]){
      const key=`${type}:${id}`;let n=nodes.get(key);
      if(!n){n={value:key,label,children:type==='house'?undefined:[]};siblings.push(n);nodes.set(key,n);}
      siblings=n.children||[];
    }
  }
  const sort=(list:Node[])=>{list.sort((a,b)=>a.label.localeCompare(b.label,'zh-CN',{numeric:true}));for(const n of list)if(n.children)sort(n.children);};sort(roots);return roots;
});
</script>
<template>
  <div class="bill-filter-grid">
    <label><span>房屋范围</span><el-tree-select :model-value="houseNode||undefined" :data="tree" check-strictly filterable clearable :render-after-expand="false" placeholder="小区 / 楼栋 / 单元 / 房屋" aria-label="账单房屋范围" @update:model-value="emit('update:houseNode',$event||'')"/></label>
    <label><span>收费周期</span><el-select :model-value="period||undefined" filterable clearable placeholder="全部周期" aria-label="账单收费周期" @update:model-value="emit('update:period',$event||'')"><el-option v-for="p in periods" :key="p" :label="p" :value="p"/></el-select></label>
    <label><span>收费项目</span><el-select :model-value="fee||undefined" filterable clearable placeholder="全部项目" aria-label="账单收费项目" @update:model-value="emit('update:fee',$event||'')"><el-option v-for="f in fees" :key="f.id" :label="f.name" :value="f.id"/></el-select></label>
    <label><span>缴费状态</span><el-select :model-value="status||undefined" clearable placeholder="全部状态" aria-label="账单缴费状态" @update:model-value="emit('update:status',$event||'')"><el-option v-for="s in ['unpaid','paid','partial','refunded']" :key="s" :label="statuses[s]" :value="s"/></el-select></label>
    <label><span>关键词</span><el-input :model-value="search" clearable :prefix-icon="Search" placeholder="搜索房号、业主或账单号" aria-label="账单关键词" @update:model-value="emit('update:search',$event)"/></label>
    <el-button :icon="RefreshLeft" @click="emit('reset')">重置筛选</el-button>
  </div>
</template>
<style scoped>
.bill-filter-grid{display:grid;grid-template-columns:minmax(240px,1.5fr) repeat(3,minmax(125px,1fr));gap:17px;padding:22px 24px;border-bottom:1px solid #edf1f6;background:#fbfcfe}.bill-filter-grid>label{display:flex;flex-direction:column;gap:8px;min-width:0}.bill-filter-grid>label>span{color:#7e8ea3;font-size:12px}.bill-filter-grid .el-select,.bill-filter-grid .el-tree-select{width:100%}.bill-filter-grid>label:nth-child(5){grid-column:span 2}.bill-filter-grid>.el-button{align-self:end;justify-self:start;margin:0}@media(max-width:1100px){.bill-filter-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:650px){.bill-filter-grid{grid-template-columns:1fr;padding:16px}.bill-filter-grid>label:nth-child(5){grid-column:auto}}
</style>
