<script setup lang="ts">
defineProps<{rules:Record<string,any>}>();
</script>

<template>
  <div class="room-rule-grid">
    <el-form-item label="生成方式" class="full-width"><el-radio-group v-model="rules.mode"><el-radio-button value="range">按楼层范围</el-radio-button><el-radio-button value="custom">指定房号</el-radio-button></el-radio-group></el-form-item>
    <template v-if="rules.mode==='range'"><el-form-item label="楼层范围" required><div class="number-range"><el-input-number v-model="rules.floorStart" :min="1" :max="200" :precision="0" aria-label="起始楼层"/><span>至</span><el-input-number v-model="rules.floorEnd" :min="1" :max="200" :precision="0" aria-label="结束楼层"/></div></el-form-item>
    <el-form-item label="每单元每层户数" required><el-input-number v-model="rules.homesPerFloor" :min="1" :max="999" :precision="0" controls-position="right" aria-label="每单元每层户数"/><small class="room-input-hint">多单元会自动按单元顺延户号，例如 1 单元 01–02、2 单元 03–04。</small></el-form-item>
    <el-form-item label="户号位数"><el-select v-model="rules.digits"><el-option :value="1" label="1 位 · 101、102、111"/><el-option :value="2" label="2 位 · 1001、1002、1101"/><el-option :value="3" label="3 位 · 10001、10002、11001"/></el-select></el-form-item></template>
    <el-form-item v-else label="指定房号" required class="full-width"><el-input v-model="rules.customRoomText" type="textarea" :rows="3" placeholder="每行或用逗号分隔，如：101、102、201、202"/><small class="room-input-hint">多单元批量建房时按单元顺序顺延户号，同一楼层不会重复。</small></el-form-item>
    <el-form-item label="统一建筑面积（㎡）" required><el-input-number v-model="rules.area" :min="0.01" :max="1000000" :precision="2" :step="1"/></el-form-item>
    <el-form-item label="初始房屋状态"><el-select v-model="rules.status"><el-option label="空置" value="vacant"/><el-option label="正常" value="normal"/><el-option label="停用" value="disabled"/></el-select></el-form-item>
  </div>
  <p class="rule-help">{{rules.mode==='custom'?'指定房号作为每个单元的起始房号段，多单元按顺序顺延；不同面积的房号请分批录入。':'按楼层范围和每单元每层户数生成；房号 = 楼层 + 补零后的户号，多单元自动分配连续户号段。' }}业主信息可在建档后逐户补充。</p>
</template>

<style scoped>
.room-rule-grid {display:grid;grid-template-columns:1fr 1fr;gap:0 24px;}
.room-rule-grid :deep(.full-width){grid-column:1/-1;}
.number-range {display:flex;align-items:center;gap:8px;width:100%;}
.number-range :deep(.el-input-number) {width:calc((100% - 30px) / 2);}
.room-rule-grid :deep(.el-select),.room-rule-grid :deep(.el-input-number) {max-width:100%;}
.room-input-hint{font-size:12px;color:#8b97a8;line-height:1.7;margin-top:6px;}
.rule-help {color:#7d8a9d;font-size:12px;line-height:1.8;margin:0 0 16px;}
@media(max-width:680px){.room-rule-grid{grid-template-columns:1fr;}}
</style>
