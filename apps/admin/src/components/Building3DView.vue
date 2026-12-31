<script setup lang="ts">
import {computed,nextTick,onMounted,onUnmounted,ref,watch} from 'vue';
import {ArrowDown,OfficeBuilding,House,Grid} from '@element-plus/icons-vue';

type Row=Record<string,any>;
const props=defineProps<{inventory:Row;scope:{type:string;id:string;path:string};writable:boolean}>();
const emit=defineEmits<{selectScope:[key:string];editHouse:[house:Row]}>();

function floorOf(roomNo:unknown){
  const match=String(roomNo??'').trim().match(/^(\d+)/);
  if(!match)return 1;
  const digits=match[1];
  if(digits.length===1)return 1;
  if(digits.length===2)return Number(digits[0])||1;
  // Four-or-more digits use a three-digit apartment suffix (e.g. 25001 = 25F / 001);
  // three-digit numbers use two (101 = 1F / 01), and two-digit numbers use one.
  const unitDigits=digits.length>=4?3:2;
  const floor=Number(digits.slice(0,-unitDigits));
  return floor>=1&&floor<=200?floor:Number(digits[0])||1;
}
function roomLabel(roomNo:unknown){
  const value=String(roomNo??'').trim(),match=value.match(/^(\d+)/);
  if(!match)return value;
  const digits=match[1],floor=floorOf(value),floorPrefix=String(floor);
  return digits.startsWith(floorPrefix)?digits.slice(floorPrefix.length)||digits.slice(-2):digits.slice(-2);
}

const availableBuildings=computed<Row[]>(()=>{
  if(props.scope.type==='buildings')return props.inventory.buildings.filter((b:Row)=>b.id===props.scope.id);
  if(props.scope.type==='units'){
    const unit=props.inventory.units.find((u:Row)=>u.id===props.scope.id);
    return props.inventory.buildings.filter((b:Row)=>b.id===unit?.building_id);
  }
  if(props.scope.type==='communities')return props.inventory.buildings.filter((b:Row)=>b.community_id===props.scope.id);
  return props.inventory.buildings;
});
const isMultiBuilding=computed(()=>props.scope.type==='communities'||props.scope.type==='all');
const buildingRoomCount=(buildingId:string)=>{
  const unitIds=props.inventory.units.filter((u:Row)=>u.building_id===buildingId).map((u:Row)=>u.id);
  return props.inventory.houses.filter((h:Row)=>unitIds.includes(h.unit_id)).length;
};
const buildingCommunity=(building:Row)=>props.inventory.communities.find((c:Row)=>c.id===building.community_id)?.name||'';

const buildingId=ref('');
const unitId=ref('');
const activeFloor=ref(0);
const hoveredFloor=ref(0);
const hoveredHouse=ref<Row|null>(null);
const largeStage=ref(false);
const closeLargeStage=(event:KeyboardEvent)=>{if(event.key==='Escape')largeStage.value=false;};
onMounted(()=>window.addEventListener('keydown',closeLargeStage));
onUnmounted(()=>window.removeEventListener('keydown',closeLargeStage));
const buildingView=ref<HTMLElement|null>(null);
watch(()=>[props.scope.type,props.scope.id],()=>{
  nextTick(()=>{if(buildingView.value)buildingView.value.scrollTop=0;});
},{flush:'post'});
watch(availableBuildings,buildings=>{
  if(!buildings.some(b=>b.id===buildingId.value))buildingId.value=buildings[0]?.id||'';
},{immediate:true});
const selectedBuilding=computed<Row|undefined>(()=>availableBuildings.value.find(b=>b.id===buildingId.value));
const buildingUnits=computed<Row[]>(()=>props.inventory.units.filter((u:Row)=>u.building_id===buildingId.value));
watch([buildingId,()=>props.scope.id,()=>props.scope.type],()=>{
  const scopeUnit=props.scope.type==='units'?props.scope.id:'';
  unitId.value=scopeUnit&&buildingUnits.value.some(u=>u.id===scopeUnit)?scopeUnit:'';
  activeFloor.value=0;
},{immediate:true});
watch(buildingUnits,units=>{
  if(unitId.value&&!units.some(u=>u.id===unitId.value))unitId.value='';
});

const scopedUnits=computed<Row[]>(()=>unitId.value?buildingUnits.value.filter(u=>u.id===unitId.value):buildingUnits.value);
const houses=computed<Row[]>(()=>props.inventory.houses.filter((h:Row)=>scopedUnits.value.some(u=>u.id===h.unit_id)));
const facadeUnits=computed<Row[]>(()=>[...buildingUnits.value].sort((a,b)=>String(a.name).localeCompare(String(b.name),'zh-CN',{numeric:true})||String(a.id).localeCompare(String(b.id))));
const unitColors=['#4d82d5','#27a27a','#d99a27','#8c65bf','#d66a69','#258f9e','#6d83a4','#7b9e43'];
function unitColor(index:number){return unitColors[index%unitColors.length];}
const facadeHouses=computed<Row[]>(()=>props.inventory.houses.filter((house:Row)=>facadeUnits.value.some(unit=>unit.id===house.unit_id)&&(!unitId.value||house.unit_id===unitId.value)));
const facadeFloors=computed(()=>{
  const grouped=new Map<number,Map<string,Row[]>>();
  for(const house of facadeHouses.value){const floor=floorOf(house.room_no),byUnit=grouped.get(floor)||new Map<string,Row[]>();byUnit.set(house.unit_id,[...(byUnit.get(house.unit_id)||[]),house]);grouped.set(floor,byUnit);}
  for(const byUnit of grouped.values())for(const homes of byUnit.values())homes.sort((a,b)=>String(a.room_no).localeCompare(String(b.room_no),'zh-CN',{numeric:true}));
  return grouped;
});
const facadeSlotsPerUnit=computed(()=>Math.max(1,...facadeUnits.value.map(unit=>Math.max(0,...[...facadeFloors.value.values()].map(byUnit=>byUnit.get(unit.id)?.length||0)))));
const floors=computed(()=>{
  const grouped=new Map<number,Row[]>();
  for(const house of houses.value){const floor=floorOf(house.room_no);grouped.set(floor,[...(grouped.get(floor)||[]),house]);}
  return [...grouped.entries()].sort((a,b)=>a[0]-b[0]).map(([number,homes])=>({number,homes:homes.sort((a,b)=>String(a.room_no).localeCompare(String(b.room_no),'zh-CN',{numeric:true}))}));
});
watch(floors,value=>{
  if(!value.some(f=>f.number===activeFloor.value))activeFloor.value=value.at(-1)?.number||0;
},{immediate:true});

const totalFloors=computed(()=>Math.max(...facadeFloors.value.keys(),6));
const viewFloors=computed(()=>Array.from({length:Math.min(totalFloors.value,32)},(_,index)=>totalFloors.value-Math.min(totalFloors.value,32)+index+1).reverse());
const floorStep=computed(()=>Math.max(16,188/totalFloors.value));
const towerBaseY=computed(()=>114+totalFloors.value*floorStep.value);
const towerViewHeight=computed(()=>Math.max(470,towerBaseY.value+125));
const selectedFloor=computed(()=>floors.value.find(f=>f.number===activeFloor.value));
function facadeSlots(floor:number){
  const byUnit=facadeFloors.value.get(floor);
  return facadeUnits.value.flatMap((unit,unitIndex)=>Array.from({length:facadeSlotsPerUnit.value},(_,slotIndex)=>({unit,unitIndex,slotIndex,house:byUnit?.get(unit.id)?.[slotIndex]||null})));
}
function windowWidth(){return Math.min(25,248/(Math.max(facadeUnits.value.length,1)*facadeSlotsPerUnit.value)*.72);}
function windowX(unitIndex:number,slotIndex:number){const cell=248/(Math.max(facadeUnits.value.length,1)*facadeSlotsPerUnit.value);return 184+(unitIndex*facadeSlotsPerUnit.value+slotIndex)*cell+(cell-windowWidth())/2;}
const entranceUnits=computed<Row[]>(()=>facadeUnits.value);
function entranceWidth(){return Math.min(42,220/Math.max(entranceUnits.value.length,1)*.58);}
function entranceX(index:number){const slot=248/Math.max(entranceUnits.value.length,1);return 184+slot*index+(slot-entranceWidth())/2;}
function entranceLabelWidth(unit:Row){return Math.max(26,Math.min(52,String(unit.name).length*5+12));}
function entranceLabelY(index:number){return towerBaseY.value-59-(index%2)*22;}
const buildingUnitLabel=computed(()=>`${buildingCommunity(selectedBuilding.value||{})} · ${selectedBuilding.value?.name||''} · ${facadeUnits.value.map(unit=>unit.name).join('、')||'暂无单元'}`);
const buildingUnitLabelWidth=computed(()=>Math.max(150,Math.min(340,buildingUnitLabel.value.length*10+42)));
function previewHouse(house:Row|null){hoveredHouse.value=house;if(house)activeFloor.value=floorOf(house.room_no);}
function editHouse(house:Row){emit('editHouse',house);}
function floorCount(floor:number){return floors.value.find(item=>item.number===floor)?.homes.length||0;}
const unitLabel=computed(()=>unitId.value?buildingUnits.value.find(u=>u.id===unitId.value)?.name||'单元':'整栋楼');
const totalArea=computed(()=>houses.value.reduce((sum,h)=>sum+Number(h.area_hundredths||0),0)/100);
const unitOptions=computed(()=>buildingUnits.value.map(u=>({id:u.id,name:u.name,homes:props.inventory.houses.filter((h:Row)=>h.unit_id===u.id).sort((a:Row,b:Row)=>String(a.room_no).localeCompare(String(b.room_no),'zh-CN',{numeric:true}))})));

function setFloor(floor:number){activeFloor.value=floor;}
</script>

<template>
  <section v-if="isMultiBuilding" class="community-view">
    <header class="community-view-heading"><div><span class="community-kicker">COMMUNITY OVERVIEW</span><h3>{{ scope.type==='all'?'全部小区':scope.path }}</h3><p>按楼栋查看立体建筑，选择一栋进入楼宇与单元详情。</p></div><span class="building-total"><OfficeBuilding/> {{ availableBuildings.length }} 栋楼</span></header>
    <div v-if="availableBuildings.length" class="building-card-grid">
      <button v-for="(building,index) in availableBuildings" :key="building.id" class="building-preview-card" @click="emit('selectScope',`buildings:${building.id}`)">
        <span class="preview-community" v-if="scope.type==='all'">{{ buildingCommunity(building) }}</span>
        <span class="mini-building-scene" aria-hidden="true">
          <span class="mini-ground"></span><svg viewBox="0 0 220 150"><path d="m38 42 103-25 44 22-102 27z" fill="#d8e7fb"/><path d="m83 66 102-27v77l-102 26z" fill="#356bb8"/><path d="m38 42 45 24v76l-45-25z" fill="#6797db"/><path d="m38 42 103-25 44 22-102 27z" fill="#9fc2f4"/><g v-for="floor in Math.min(7,Math.max(3,(building.unit_count||3)+2))" :key="floor"><path :d="`M45 ${49+(floor-1)*12}l31 16v8L45 57z`" fill="#dcecff"/><path :d="`M91 ${68+(floor-1)*12}l13-4v7l-13 4zM119 ${61+(floor-1)*12}l13-4v7l-13 4zM148 ${53+(floor-1)*12}l13-4v7l-13 4z`" fill="#c7defb"/></g><path d="M38 42v76l45 25V66zM83 66v77l102-27V39" fill="none" stroke="#fff" stroke-opacity=".62" stroke-width="1.5"/><ellipse cx="116" cy="139" rx="84" ry="7" fill="#7697bf" opacity=".13"/></svg>
          <span class="building-nameplate"><b>{{ building.name }}</b><small>{{ inventory.units.filter((u:Row)=>u.building_id===building.id).length }} 个单元</small></span>
        </span>
        <span class="building-preview-meta"><span><b>{{ buildingRoomCount(building.id) }}</b> 套房屋</span><span class="enter-building">查看楼栋 <ArrowDown class="enter-chevron"/></span></span>
      </button>
    </div>
    <div v-else class="building-unavailable"><OfficeBuilding/><h3>当前小区暂无楼栋</h3><p>先新增楼栋，之后可在这里查看每栋楼的立体展示。</p></div>
    <footer class="building-footer"><span><span class="footer-sparkle">✳</span> 小区楼宇总览</span><span>选择楼栋后可查看底部单元门与房屋楼层</span></footer>
  </section>
  <section v-if="!isMultiBuilding&&selectedBuilding" ref="buildingView" class="building-view">
    <header class="building-toolbar">
      <h3 class="building-heading-title">{{ selectedBuilding?.name||'楼栋立体展示' }}<template v-if="unitId">，{{ unitLabel }}</template></h3>
    </header>

    <div class="building-overview" :class="{'building-overview-building':scope.type==='buildings','building-overview-unit':scope.type==='units'}">
      <div v-if="largeStage" class="stage-large-backdrop" aria-hidden="true" @click="largeStage=false"></div>
      <div class="building-stage" :class="{'building-stage-large':largeStage}">
        <div class="stage-sky"><span class="stage-orb"></span><i class="stage-cloud stage-cloud-one"></i><i class="stage-cloud stage-cloud-two"></i></div>
        <button type="button" class="stage-large-toggle" :aria-label="largeStage?'缩小楼体':'放大楼体'" @click="largeStage=!largeStage">{{largeStage?'缩小':'放大楼体'}} <span>{{largeStage?'−':'↗'}}</span></button>
        <header v-if="largeStage" class="stage-large-heading"><b>{{buildingCommunity(selectedBuilding)}} · {{selectedBuilding.name}}</b><span>{{facadeUnits.map(unit=>unit.name).join('、')||'暂无单元'}}</span></header>
        <div class="unit-color-legend" aria-label="单元颜色图例"><div v-for="(unit,index) in facadeUnits" :key="unit.id"><i :style="{backgroundColor:unitColor(index)}"></i><span>{{unit.name}}</span></div></div>
        <svg class="building-svg" :viewBox="`0 0 660 ${towerViewHeight}`" role="img" :aria-label="`${selectedBuilding.name}${unitId?' '+unitLabel:''}楼宇立体结构示意图`">
          <defs>
            <linearGradient id="tower-front" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#74a8f8"/><stop offset="1" stop-color="#4985e8"/></linearGradient>
            <linearGradient id="tower-side" x1="0" y1="0" x2="0.9" y2="1"><stop offset="0" stop-color="#3870cc"/><stop offset="1" stop-color="#2454a3"/></linearGradient>
            <linearGradient id="tower-roof" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#edf4ff"/><stop offset="1" stop-color="#b7d1fc"/></linearGradient>
            <linearGradient id="stage-ground" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e5efff"/><stop offset="1" stop-color="#cbdcf6"/></linearGradient>
            <filter id="tower-shadow" x="-40%" y="-30%" width="180%" height="180%"><feDropShadow dx="3" dy="12" stdDeviation="12" flood-color="#254a7b" flood-opacity=".20"/></filter>
          </defs>
          <g class="building-zoom"><ellipse :cx="354" :cy="towerBaseY+61" rx="214" ry="27" fill="#708fbc" opacity=".12"/>
          <path :d="`M108 ${towerBaseY+12} 315 ${towerBaseY-90} 559 ${towerBaseY-18} 349 ${towerBaseY+67}Z`" fill="url(#stage-ground)" opacity=".8"/>
          <path d="M184 111 432 111 508 153 258 153Z" fill="url(#tower-roof)" stroke="#afc9ef" stroke-width="1.5" filter="url(#tower-shadow)"/>
          <path :d="`M432 111 508 153 508 ${towerBaseY+42} 432 ${towerBaseY}Z`" fill="url(#tower-side)"/>
          <path :d="`M184 111 432 111 432 ${towerBaseY} 184 ${towerBaseY}Z`" fill="url(#tower-front)"/>
          <path :d="`M183 ${towerBaseY} 432 ${towerBaseY} 508 ${towerBaseY+42} 258 ${towerBaseY+42}Z`" fill="#dbe8fb" opacity=".95"/>

          <g v-for="floor in viewFloors" :key="floor" class="tower-floor" :class="{'tower-floor-active':activeFloor===floor,'tower-floor-hover':hoveredFloor===floor}" role="button" tabindex="0" :aria-label="`${floor}层，${floorCount(floor)}套房屋`" @mouseenter="hoveredFloor=floor;activeFloor=floor" @mouseleave="hoveredFloor=0" @click="setFloor(floor)" @keydown.enter.prevent="setFloor(floor)" @keydown.space.prevent="setFloor(floor)">
            <rect x="187" :y="114+(totalFloors-floor)*floorStep" width="242" :height="floorStep" fill="transparent" class="floor-hit"/>
            <path :d="`M185 ${114+(totalFloors-floor)*floorStep}H431`" stroke="#c5dcff" stroke-opacity=".62" stroke-width=".8"/>
            <rect x="139" :y="114+(totalFloors-floor)*floorStep+floorStep/2-9" width="38" height="18" rx="9" :class="floor===activeFloor?'floor-number-active':'floor-number'"/>
            <text x="158" :y="114+(totalFloors-floor)*floorStep+floorStep/2+3" text-anchor="middle" class="floor-mark">{{floor}}F</text>
            <g v-for="slot in facadeSlots(floor)" :key="`${slot.unit.id}-${floor}-${slot.slotIndex}`" class="tower-window-house" :class="{'tower-window-editable':writable&&slot.house,'tower-window-empty':!slot.house}" :role="writable&&slot.house?'button':undefined" :tabindex="writable&&slot.house?0:undefined" :aria-label="slot.house?(writable?`编辑${slot.house.room_no}室，${slot.house.area_hundredths/100}平方米`:slot.house.room_no+'室'):`${slot.unit.name} ${floor}层空置房位`" @mouseenter.stop="slot.house&&previewHouse(slot.house)" @mouseleave.stop="hoveredHouse=null" @click.stop="slot.house&&writable&&editHouse(slot.house)" @keydown.enter.prevent.stop="slot.house&&writable&&editHouse(slot.house)" @keydown.space.prevent.stop="slot.house&&writable&&editHouse(slot.house)">
              <title v-if="slot.house">{{ slot.house.room_no }}室 · {{ (slot.house.area_hundredths/100).toFixed(2) }}㎡{{ writable?' · 点击编辑':'' }}</title>
              <rect :x="windowX(slot.unitIndex,slot.slotIndex)" :y="116+(totalFloors-floor)*floorStep" :width="windowWidth()" :height="Math.max(3,floorStep-3)" rx="1.5" :style="slot.house?{fill:unitColor(slot.unitIndex)}:{}" :class="slot.house?(hoveredHouse?.id===slot.house.id?'window-house-highlight':floor===activeFloor?'window-house-active':'window-house'):'window-house-empty'"/>
              <path :d="`M${windowX(slot.unitIndex,slot.slotIndex)} ${118+(totalFloors-floor)*floorStep}h${windowWidth()}`" stroke="#fff" stroke-opacity=".55" stroke-width=".8" pointer-events="none"/>
              <text v-if="slot.house" :x="windowX(slot.unitIndex,slot.slotIndex)+windowWidth()/2" :y="119+(totalFloors-floor)*floorStep+floorStep/2" text-anchor="middle" class="window-house-label" :style="{fontSize:`${Math.max(2.4,Math.min(4,windowWidth()*.3))}px`}">{{ slot.house.room_no }}</text>
            </g>
          </g>

          <g v-for="floor in viewFloors.slice(1, -1).filter((_,i)=>i%2===0)" :key="`side-${floor}`" opacity=".76">
            <path :d="`M445 ${121+(totalFloors-floor)*floorStep}l11 6v7l-11-6Z`" fill="#aacafa"/>
            <path :d="`M474 ${137+(totalFloors-floor)*floorStep}l11 6v7l-11-6Z`" fill="#aacafa"/>
          </g>
          <path :d="`M184 111V${towerBaseY}M432 111V${towerBaseY}M508 153V${towerBaseY+42}`" fill="none" stroke="#f3f7ff" stroke-opacity=".55" stroke-width="1.2"/>
          <g v-for="(unit,index) in entranceUnits" :key="unit.id" class="unit-entrance-svg">
            <g :transform="`translate(${entranceX(index)+entranceWidth()/2} ${towerBaseY}) scale(.5) translate(${-entranceX(index)-entranceWidth()/2} ${-towerBaseY})`">
            <path :d="`M${entranceX(index)-3} ${towerBaseY-41}h${entranceWidth()+6}l3 5h${-entranceWidth()-12}Z`" fill="#e6effe"/>
            <rect :x="entranceX(index)" :y="towerBaseY-36" :width="entranceWidth()" height="36" rx="2" :fill="unitColor(index)"/>
            <rect :x="entranceX(index)+3" :y="towerBaseY-31" :width="Math.max(4,entranceWidth()-6)" height="9" rx="1.5" fill="#ffffff" fill-opacity=".72"/>
            <path :d="`M${entranceX(index)+entranceWidth()/2} ${towerBaseY-31}v9`" stroke="#82a9df" stroke-width=".8"/>
            <rect :x="entranceX(index)+entranceWidth()*.34" :y="towerBaseY-19" :width="entranceWidth()*.32" height="19" rx="1.5" fill="#8fb5e9"/>
            </g>
            <path :d="`M${entranceX(index)+entranceWidth()/2} ${entranceLabelY(index)+15}V${towerBaseY-22}`" :stroke="unitColor(index)" stroke-width="1.5"/>
            <path :d="`M${entranceX(index)+entranceWidth()/2-3} ${towerBaseY-23}h6l-3 5Z`" :fill="unitColor(index)"/>
            <rect :x="entranceX(index)+entranceWidth()/2-entranceLabelWidth(unit)/2" :y="entranceLabelY(index)" :width="entranceLabelWidth(unit)" height="16" rx="8" :fill="unitColor(index)"/>
            <text :x="entranceX(index)+entranceWidth()/2" :y="entranceLabelY(index)+11" text-anchor="middle" class="unit-entrance-callout">{{unit.name}}</text>
          </g>
          <g transform="translate(254 81)"><rect x="0" y="0" :width="buildingUnitLabelWidth" height="30" rx="15" fill="#fff" opacity=".98"/><circle cx="15" cy="15" r="4.5" fill="#29ad82"/><text x="27" y="19" class="tower-badge">{{buildingUnitLabel}}</text></g>
          <g v-if="hoveredHouse" :transform="`translate(350 ${towerBaseY+49})`" class="house-hover-badge" pointer-events="none"><rect width="165" height="29" rx="14.5"/><circle cx="15" cy="14.5" r="4"/><text x="27" y="18">{{hoveredHouse.room_no}} 室 · {{(hoveredHouse.area_hundredths/100).toFixed(2)}}㎡ · 悬停查看</text></g>
          </g>
          <g :transform="`translate(55 ${towerBaseY+65})`"><path d="m17 0-8 14h5v13h6V14h5Z" fill="#6695ef"/><ellipse cx="20" cy="28" rx="14" ry="4" fill="#6190d7" opacity=".2"/><text x="39" y="14" class="north-label">楼宇 3D</text><text x="39" y="29" class="north-caption">点击住宅查看档案</text></g>
        </svg>
        <div class="stage-legend"><span class="legend-item legend-built"><i>✓</i> 已建档楼层</span><span class="legend-item legend-empty"><i>—</i> 暂无房屋</span><span class="legend-item legend-current"><i><b></b></i> 当前楼层</span></div>
      </div>

      <aside v-if="scope.type==='units'" class="floor-panel">
        <header class="floor-panel-heading"><div><span class="panel-overline">FLOOR EXPLORER</span><h4>楼层与住宅</h4></div><span class="tower-number"><OfficeBuilding/> {{ selectedBuilding.name }}</span></header>
        <div class="building-stats"><div><span>总楼层</span><b>{{ totalFloors }}<small> 层</small></b></div><div><span>住宅数量</span><b>{{ houses.length }}<small> 套</small></b></div><div><span>建筑面积</span><b>{{ totalArea.toLocaleString('zh-CN') }}<small> ㎡</small></b></div></div>

        <div v-if="floors.length" class="floor-list" aria-label="楼层列表">
          <button v-for="floor in [...floors].reverse()" :key="floor.number" class="floor-row" :class="{'floor-row-active':activeFloor===floor.number}" @click="setFloor(floor.number)">
            <span class="floor-row-number"><b>{{ floor.number }}</b><small>F</small></span><span class="floor-track"><i :style="{width:`${Math.max(12,Math.min(100,floor.homes.length*18))}%`}"></i></span><span class="floor-row-count"><b>{{ floor.homes.length }}</b><small>套</small></span>
          </button>
        </div>
        <div v-else class="floor-empty"><span class="empty-building-icon"><House/></span><b>房屋档案尚未录入</b><p>完成房屋建档后，这里会展示真实楼层、房号和面积。</p></div>

        <section v-if="selectedFloor" class="room-detail"><div class="room-detail-heading"><div><span>当前楼层</span><h4>{{ selectedFloor.number }}<small>F</small></h4></div><span class="room-count-pill">{{ selectedFloor.homes.length }} 套住宅</span></div>
          <div class="room-cards"><button v-if="writable" v-for="home in selectedFloor.homes" :key="home.id" type="button" class="room-card" :class="{'room-card-hover':hoveredHouse?.id===home.id}" @mouseenter="previewHouse(home)" @mouseleave="hoveredHouse=null" @click="editHouse(home)" :aria-label="`编辑${home.room_no}室，${(home.area_hundredths/100).toFixed(2)}平方米`"><span class="room-door"><i></i><b>{{ roomLabel(home.room_no) }}</b></span><span class="room-card-main"><b>{{ home.room_no }}</b><small>{{ (home.area_hundredths/100).toFixed(2) }} ㎡ · {{ home.unit_name }}</small></span><i class="room-status" :class="`status-${home.status}`" :title="home.status==='normal'?'正常':home.status==='vacant'?'空置':'停用'"></i><span class="room-edit-hint">编辑</span></button><article v-else v-for="home in selectedFloor.homes" :key="home.id" class="room-card" @mouseenter="previewHouse(home)" @mouseleave="hoveredHouse=null"><span class="room-door"><i></i><b>{{ roomLabel(home.room_no) }}</b></span><span class="room-card-main"><b>{{ home.room_no }}</b><small>{{ (home.area_hundredths/100).toFixed(2) }} ㎡ · {{ home.unit_name }}</small></span><i class="room-status" :class="`status-${home.status}`" :title="home.status==='normal'?'正常':home.status==='vacant'?'空置':'停用'"></i></article></div>
        </section>
        <p class="floor-note"><Grid/> 已按实际房号提取楼层；点选楼体或楼层列表可切换查看。</p>
      </aside>
    </div>
    <section v-if="scope.type==='buildings'" class="unit-entrances"><div class="unit-entrances-heading"><div><span class="community-kicker">UNIT ENTRANCES</span><h4>单元门信息</h4></div><span>共 {{ unitOptions.length }} 个单元 · 点击单元门查看楼层</span></div><div v-if="unitOptions.length" class="unit-door-list"><button v-for="unit in unitOptions" :key="unit.id" class="unit-door-card" @click="emit('selectScope',`units:${unit.id}`)"><span class="entrance-art"><i class="entrance-roof"></i><i class="entrance-body"><span class="entrance-windows"><b v-for="house in unit.homes" :key="house.id">{{ house.room_no }}</b></span><em></em></i></span><span class="unit-door-label"><b>{{ unit.name }}</b><small>{{ unit.homes.length }} 套房屋</small></span><ArrowDown class="unit-door-arrow"/></button></div><div v-else class="unit-empty">该楼栋尚未设置单元</div></section>
    <footer class="building-footer"><span><span class="footer-sparkle">✳</span> 立体空间示意图</span><span>依据现有房屋档案实时生成 · 非建筑施工图</span></footer>
  </section>
  <section v-if="!isMultiBuilding&&!selectedBuilding" class="building-unavailable"><OfficeBuilding/><h3>当前范围暂无楼栋</h3><p>选择一个已有楼栋或先完成小区楼栋建档，即可查看3D空间展示。</p></section>
</template>

<style scoped>
.building-view{--ink:#1e3654;--muted:#8291a5;--line:#e8edf5;--blue:#3476e8;--green:#20aa80;display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;background:#fff;border:1px solid #e7edf6;border-radius:12px;box-shadow:0 4px 18px #1b3c6508}
.community-view{display:flex;flex:1;flex-direction:column;min-height:360px;overflow:hidden;border:1px solid #e7edf6;border-radius:12px;background:linear-gradient(180deg,#fff,#fbfcff);box-shadow:0 4px 18px #1b3c6508}
.community-view-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:21px 25px 17px;border-bottom:1px solid #edf1f7}.community-kicker{color:#92a1b5;font-family:Arial,sans-serif;font-size:9px;font-weight:700;letter-spacing:.12em}.community-view-heading h3{margin:6px 0 3px;color:#263d5a;font-size:17px;font-weight:600}.community-view-heading p{margin:0;color:#8c9aab;font-size:11px}.building-total{display:flex;align-items:center;gap:7px;padding:7px 11px;border:1px solid #e6edf7;border-radius:18px;background:#f7f9fd;color:#6f87a7;font-size:11px;white-space:nowrap}.building-total svg{width:14px;height:14px;color:#5c89ce}
.building-card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(218px,1fr));align-content:start;gap:14px;flex:1;min-height:0;overflow:auto;padding:18px 20px 20px;scrollbar-width:thin;scrollbar-color:#dbe4f1 transparent}.building-preview-card{display:flex;flex-direction:column;min-width:0;padding:0;overflow:hidden;border:1px solid #e8edf5;border-radius:11px;background:white;text-align:left;cursor:pointer;transition:transform .18s,border-color .18s,box-shadow .18s}.building-preview-card:hover{transform:translateY(-2px);border-color:#c8d9f3;box-shadow:0 8px 20px #2d579018}.preview-community{padding:10px 13px 0;color:#8d9cb0;font-size:10px}.mini-building-scene{position:relative;display:flex;align-items:center;justify-content:center;height:160px;overflow:hidden;background:linear-gradient(180deg,#f0f6ff,#f8fafe 74%,#eff4fb)}.mini-building-scene>svg{position:relative;z-index:1;width:96%;height:143px}.mini-ground{position:absolute;right:9%;bottom:20px;left:9%;height:26px;border-radius:50%;background:linear-gradient(90deg,#e8f0fa,#dce8f7,#eef3fa);transform:perspective(100px) rotateX(45deg)}.building-nameplate{position:absolute;z-index:2;top:10px;left:12px;display:flex;align-items:center;gap:7px;padding:5px 8px;border:1px solid #e7edf5;border-radius:14px;background:#ffffffeb;color:#526e91;font-size:10px}.building-nameplate small{padding-left:6px;border-left:1px solid #e3eaf3;color:#92a0b2;font-size:9px}.building-preview-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 13px;color:#8a98aa;font-size:10px}.building-preview-meta b{color:#506782;font-size:12px;font-weight:600}.enter-building{display:flex;align-items:center;gap:5px;color:#3975c9;font-weight:600}.enter-chevron{width:12px;height:12px;transform:rotate(-90deg)}
.unit-focus{display:flex;align-items:center;gap:6px;padding:8px 11px;border-radius:7px;background:#f2f6fd;color:#6680a3;font-size:11px;white-space:nowrap}.unit-focus svg{width:14px;height:14px;color:#5986ca}
.building-overview-building{grid-template-columns:minmax(0,1fr);}.building-overview-building .building-stage{border-right:0}.building-overview-building .building-svg{width:min(100%,760px)}
.unit-entrances{padding:15px 22px 17px;border-top:1px solid #edf1f7;background:#fff}.unit-entrances-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:11px}.unit-entrances-heading h4{margin:4px 0 0;color:#344f70;font-size:14px}.unit-entrances-heading>span{color:#97a4b4;font-size:10px}.unit-door-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(165px,1fr));gap:9px}.unit-door-card{display:flex;align-items:center;gap:10px;min-width:0;padding:9px 11px;border:1px solid #e8edf5;border-radius:9px;background:#fbfcfe;text-align:left;cursor:pointer;transition:background .15s,border-color .15s}.unit-door-card:hover{border-color:#c8d9f3;background:#f4f8ff}.entrance-art{position:relative;display:flex;flex:0 0 42px;align-items:flex-end;justify-content:center;min-height:36px}.entrance-roof{position:absolute;top:2px;width:39px;height:7px;border:1px solid #9eb9df;border-radius:3px 3px 0 0;background:#d9e7fa;clip-path:polygon(16% 0,84% 0,100% 100%,0 100%)}.entrance-body{position:relative;display:flex;width:34px;min-height:27px;justify-content:center;padding:3px 2px 0;border:1px solid #b7cce8;border-bottom:0;border-radius:3px 3px 0 0;background:linear-gradient(145deg,#eef5ff,#dce9f8)}.entrance-windows{display:grid;width:100%;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:6px;gap:2px 2px;padding-bottom:9px}.entrance-windows>b{display:grid;min-width:0;place-items:center;overflow:hidden;border:1px solid #c4d6ef;background:#f9fbff;color:#536f91;font-size:5px;font-weight:600;line-height:1;white-space:nowrap}.entrance-body em{position:absolute;bottom:0;left:13px;width:8px;height:9px;border:1px solid #9eb7d7;border-bottom:0;border-radius:3px 3px 0 0;background:#c2d7f3}.unit-door-label{display:flex;flex:1;flex-direction:column;gap:3px;min-width:0}.unit-door-label>b{color:#456280;font-size:11px}.unit-door-label>small{color:#96a3b3;font-size:9px}.unit-door-arrow{width:13px;height:13px;color:#8da5c5;transform:rotate(-90deg)}.unit-empty{padding:14px;border:1px dashed #e2e9f2;border-radius:8px;color:#9aa7b7;font-size:11px;text-align:center}
.building-toolbar{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:20px 26px;border-bottom:1px solid #edf1f7;background:linear-gradient(100deg,#fff 40%,#f8faff)}
.building-heading-title{margin:0;color:var(--ink);font-size:19px;font-weight:600}.building-heading{min-width:0}.building-kicker{display:flex;align-items:center;gap:8px;color:#7890af;font-size:11px;letter-spacing:.08em}.live-dot{width:7px;height:7px;border-radius:50%;background:#28b38b;box-shadow:0 0 0 4px #e8f7f1}.building-heading h3{margin:8px 0 4px;color:var(--ink);font-size:19px;font-weight:600}.building-heading p{margin:0;color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:min(56vw,620px)}
.building-controls{display:flex;gap:9px;flex-wrap:wrap;justify-content:flex-end}.building-select-label{position:relative;display:flex;align-items:center;gap:7px;min-width:150px;padding:0 12px;height:38px;border:1px solid #e0e8f3;border-radius:8px;background:#fff;color:#68809d;font-size:12px}.building-select-label>svg:first-child{width:15px;height:15px;color:#5282d1}.building-select-label>svg:last-child{width:13px;height:13px;margin-left:auto;color:#93a2b6;pointer-events:none}.building-select-label select{position:absolute;inset:0;width:100%;height:100%;padding:0 30px 0 85px;border:0;background:transparent;color:#345474;font:inherit;cursor:pointer;appearance:none}.building-select-label select:focus-visible{outline:2px solid #6495f0;outline-offset:2px;border-radius:8px}
.building-overview{display:grid;grid-template-columns:minmax(0,1.12fr) minmax(340px,.88fr);gap:0;flex:1;height:100%;min-height:0;overflow:hidden}.building-stage{position:relative;display:flex;flex-direction:column;justify-content:center;min-height:0;overflow:hidden;background:linear-gradient(180deg,#f0f6ff 0%,#f6f9fd 66%,#f1f5fa 100%);border-right:1px solid #edf1f7}.stage-sky{position:absolute;inset:0;overflow:hidden;pointer-events:none}.stage-orb{position:absolute;top:45px;right:18%;width:78px;height:78px;border-radius:50%;background:linear-gradient(140deg,#fff,#e2edff);box-shadow:0 8px 32px #9bbce726}.stage-cloud{position:absolute;height:18px;width:92px;border-radius:20px;background:#fff;opacity:.72;filter:blur(1px)}.stage-cloud::before,.stage-cloud::after{content:'';position:absolute;bottom:5px;width:35px;height:27px;border-radius:50%;background:#fff}.stage-cloud::before{left:14px}.stage-cloud::after{left:39px;bottom:4px;width:27px;height:22px}.stage-cloud-one{top:105px;left:13%}.stage-cloud-two{top:174px;right:8%;transform:scale(.72)}.building-svg{position:relative;z-index:1;width:min(100%,650px);max-height:calc(100% - 44px);min-height:330px;margin:auto;overflow:visible}.tower-floor{cursor:pointer;outline:none}.tower-floor .floor-hit{transition:fill .18s}.tower-floor:hover .floor-hit,.tower-floor-active .floor-hit{fill:#ffffff3b}.tower-floor-active>path{stroke:#fff!important;stroke-opacity:.95!important;stroke-width:1.8!important}.floor-mark{fill:#e7f1ff;font-family:Arial,sans-serif;font-size:6px;font-weight:700;opacity:.95;pointer-events:none}.unit-entrance-callout{fill:#fff;font-family:Arial,'Microsoft YaHei',sans-serif;font-size:7px;font-weight:700;pointer-events:none}.tower-badge{fill:#536c8c;font-family:Arial,'Microsoft YaHei',sans-serif;font-size:10px;font-weight:600}.tower-side-label{fill:#71839c;font-family:Arial,'Microsoft YaHei',sans-serif;font-size:6px;letter-spacing:.15em}.north-label{fill:#557298;font-family:Arial,'Microsoft YaHei',sans-serif;font-size:12px;font-weight:700}.north-caption{fill:#95a3b7;font-family:Arial,'Microsoft YaHei',sans-serif;font-size:9px}.stage-legend{position:relative;z-index:2;display:flex;justify-content:center;flex-wrap:wrap;gap:16px;padding:0 16px 17px;color:#8291a5;font-size:10px}.stage-legend span{display:flex;align-items:center;gap:6px}.stage-legend i{width:8px;height:8px;border-radius:2px}.legend-home{background:#72a4f5}.legend-empty{background:#b5cae8}.legend-active{background:#326fdb}
.floor-panel{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:auto;padding:22px 24px 16px;scrollbar-width:thin;scrollbar-color:#dbe4f1 transparent}.floor-panel-heading{display:flex;align-items:center;justify-content:space-between;gap:10px}.panel-overline{color:#98a5b6;font-family:Arial,sans-serif;font-size:9px;font-weight:600;letter-spacing:.12em}.floor-panel-heading h4{margin:5px 0 0;color:var(--ink);font-size:16px}.tower-number{display:inline-flex;align-items:center;gap:6px;max-width:55%;padding:6px 10px;overflow:hidden;border-radius:20px;background:#f0f5ff;color:#5078b1;font-size:11px;white-space:nowrap;text-overflow:ellipsis}.tower-number svg{flex:0 0 14px;width:14px;height:14px}.building-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:12px 0 10px}.building-stats>div{display:flex;flex-direction:column;gap:5px;padding:9px 10px;border:1px solid #edf1f7;border-radius:9px;background:linear-gradient(140deg,#fff,#fafbfd)}.building-stats>div>span{color:#8997a9;font-size:10px}.building-stats b{color:#314f72;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}.building-stats b small{color:#8a9ab0;font-size:10px;font-weight:400}
.floor-list{display:flex;flex-direction:column;gap:4px;max-height:230px;overflow:auto;padding-right:4px;scrollbar-width:thin;scrollbar-color:#dbe4f1 transparent}.floor-row{display:grid;grid-template-columns:40px minmax(36px,1fr) 40px;align-items:center;gap:9px;width:100%;min-height:28px;padding:3px 8px;border:1px solid transparent;border-radius:7px;background:transparent;text-align:left;cursor:pointer;transition:background .15s,border-color .15s}.floor-row:hover{background:#f4f7fd}.floor-row-active{border-color:#dce8ff;background:#f0f5ff}.floor-row-number{color:#71839c;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums}.floor-row-number small{color:#a3afbf;font-size:8px}.floor-track{height:5px;overflow:hidden;border-radius:4px;background:#f0f3f8}.floor-track i{display:block;height:100%;border-radius:4px;background:linear-gradient(90deg,#8bb5fa,#4e89eb)}.floor-row-active .floor-track i{background:linear-gradient(90deg,#5c94ee,#2869d8)}.floor-row-count{color:#8b99ab;font-size:9px;text-align:right;white-space:nowrap}.floor-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:150px;padding:16px;border:1px dashed #e1e8f2;border-radius:10px;text-align:center}.empty-building-icon{display:grid;place-items:center;width:38px;height:38px;margin-bottom:8px;border-radius:11px;background:#edf4ff;color:#6190dd}.empty-building-icon svg{width:20px;height:20px}.floor-empty>b{color:#59708c;font-size:12px}.floor-empty>p{max-width:230px;margin:6px 0 0;color:#9ba7b7;font-size:10px;line-height:1.7}
.room-detail{margin-top:14px;padding:13px;border:1px solid #e8eef6;border-radius:10px;background:#fbfcfe}.room-detail-heading{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}.room-detail-heading>div>span{color:#91a0b2;font-size:9px}.room-detail-heading h4{margin:2px 0 0;color:#2d4e76;font-size:20px}.room-detail-heading h4 small{margin-left:3px;color:#8fa0b6;font-size:10px}.room-count-pill{padding:5px 9px;border-radius:14px;background:#eaf2ff;color:#5c7fb0;font-size:9px}.room-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;max-height:150px;overflow:auto;padding-right:3px}.room-card{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 9px;border:1px solid #edf1f6;border-radius:8px;background:#fff}.room-door{position:relative;display:flex;align-items:flex-end;justify-content:center;flex:0 0 25px;height:29px;overflow:hidden;border:2px solid #c4d6f0;border-bottom-width:0;border-radius:4px 4px 0 0;background:linear-gradient(160deg,#f2f7ff,#e3edfb);color:#7189aa;font-size:7px}.room-door::before{position:absolute;inset:3px 3px 0;border:1px solid #d0def0;border-bottom:0;border-radius:2px 2px 0 0;content:''}.room-door i{position:absolute;right:3px;bottom:8px;width:2px;height:2px;border-radius:50%;background:#7594bc}.room-door>b{position:relative;z-index:1;margin-bottom:2px;font-size:6px}.room-card-main{display:flex;flex:1;flex-direction:column;gap:3px;min-width:0}.room-card-main>b{overflow:hidden;color:#375779;font-size:11px;text-overflow:ellipsis;white-space:nowrap}.room-card-main>small{overflow:hidden;color:#929fb0;font-size:8px;text-overflow:ellipsis;white-space:nowrap}.room-status{flex:0 0 6px;width:6px;height:6px;border-radius:50%;background:#9caaba}.status-normal{background:#21ae84;box-shadow:0 0 0 3px #e7f6ef}.status-vacant{background:#e3a644;box-shadow:0 0 0 3px #fcf4e7}.status-disabled{background:#9ba7b5;box-shadow:0 0 0 3px #f0f2f5}.floor-note{display:flex;align-items:flex-start;gap:6px;margin:12px 0 0;color:#9aa6b5;font-size:9px;line-height:1.7}.floor-note svg{flex:0 0 12px;width:12px;height:12px;margin-top:1px}.building-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 22px;border-top:1px solid #edf1f7;color:#9aa7b7;font-size:9px}.building-footer>span:first-child{color:#788da7}.footer-sparkle{margin-right:4px;color:#648cce}.building-unavailable{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;min-height:340px;padding:32px;border:1px solid #e7edf6;border-radius:12px;background:linear-gradient(150deg,#f7f9fd,#eff4fc);text-align:center}.building-unavailable>svg{width:35px;height:35px;margin-bottom:12px;color:#77a0de}.building-unavailable h3{margin:0;color:#3a5678;font-size:16px}.building-unavailable p{max-width:360px;margin:8px 0 0;color:#92a0b1;font-size:12px;line-height:1.7}
 .building-zoom{transform:translate(-82.5px,-57.5px) scale(1.25);transform-origin:0 0}.building-overview-building .building-stage,.building-overview-unit .building-stage{min-height:450px}.building-overview-building .building-svg,.building-overview-unit .building-svg{width:min(100%,760px);max-height:calc(100% - 24px);min-height:400px}
.stage-legend{gap:9px}.stage-legend .legend-item{display:inline-flex;align-items:center;gap:6px;padding:5px 9px;border:1px solid transparent;border-radius:16px;font-size:10px;font-weight:600}.stage-legend .legend-item>i{display:grid;width:15px;height:15px;place-items:center;border-radius:5px;font-size:10px;font-style:normal;font-weight:800}.stage-legend .legend-built{border-color:#ccebdc;background:#effaf4;color:#247951}.stage-legend .legend-built>i{background:#2ba777;color:#fff}.stage-legend .legend-empty{border-color:#e0e5ed;background:#f4f6f9;color:#65748a}.stage-legend .legend-empty>i{border:1px dashed #98a6b7;background:#fff;color:#8090a4}.stage-legend .legend-current{border-color:#f1d49a;background:#fff8e8;color:#865d16}.stage-legend .legend-current>i{border:2px solid #e0a93d;background:#ffc96d}.stage-legend .legend-current>i>b{width:5px;height:5px;border-radius:2px;background:#75500f}
@media(max-width:1120px){.building-view{overflow:auto}.building-overview{display:flex;flex-direction:column;flex:initial;height:auto;overflow:visible}.building-stage{height:350px;min-height:350px;flex:0 0 350px;border-right:0;border-bottom:1px solid #edf1f7}.building-overview-building .building-stage,.building-overview-unit .building-stage{height:440px;min-height:440px;flex-basis:440px}.building-svg{height:auto;max-height:310px;min-height:280px}.building-overview-building .building-svg,.building-overview-unit .building-svg{max-height:420px;min-height:400px}.building-toolbar{padding:18px}.floor-panel{min-height:350px;overflow:visible;padding:18px}.floor-list{max-height:180px}.room-cards{max-height:190px}.unit-entrances{flex:0 0 auto}.community-view{min-height:0}.building-card-grid{grid-template-columns:repeat(auto-fill,minmax(195px,1fr));}}
@media(max-width:850px){.building-overview{grid-template-columns:1fr}.building-stage{min-height:400px;border-right:0;border-bottom:1px solid #edf1f7}.building-svg{min-height:320px;max-height:390px}.floor-panel{overflow:visible}.floor-list{max-height:180px}.room-cards{max-height:190px}.unit-door-list{grid-template-columns:repeat(auto-fill,minmax(145px,1fr))}}
@media(max-width:560px){.building-toolbar{align-items:flex-start;flex-direction:column;gap:12px;padding:16px}.building-heading p{max-width:calc(100vw - 100px)}.building-controls{justify-content:flex-start;width:100%}.building-select-label{flex:1;min-width:130px}.building-stage{min-height:325px}.building-svg{min-height:280px}.stage-orb{top:35px;width:55px;height:55px}.stage-legend{gap:10px;font-size:9px}.floor-panel{padding:16px 14px}.building-stats{gap:6px}.building-stats>div{padding:9px}.building-stats b{font-size:15px}.room-cards{grid-template-columns:repeat(2,minmax(0,1fr))}.building-footer{align-items:flex-start;flex-direction:column;gap:4px;padding-inline:15px}.community-view-heading{align-items:flex-start;padding:16px;}.community-view-heading p{max-width:250px;line-height:1.6}.building-card-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:12px}.mini-building-scene{height:125px}.mini-building-scene>svg{height:116px}.building-preview-meta{align-items:flex-start;flex-direction:column;gap:5px;padding:9px 10px}.unit-entrances{padding:13px 14px}.unit-entrances-heading{align-items:flex-start;flex-direction:column;gap:5px}.unit-door-list{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.unit-door-card{gap:7px;padding:8px}.unit-door-arrow{display:none}}
.floor-row-number{position:relative;display:flex;align-items:center;justify-content:center;gap:5px;width:38px;color:#71839c}
.floor-row-number>b{display:grid;width:26px;height:26px;place-items:center;border:1px solid #d8e4f3;border-radius:50%;background:#fff;font-size:10px;transition:.15s}
.floor-row-number>small{position:absolute;right:-1px;bottom:0;display:grid;min-width:12px;height:12px;place-items:center;border:1px solid #fff;border-radius:50%;background:#eaf1fb;color:#71839c;font-size:6px;line-height:1}
.floor-row-active .floor-row-number>b{border-color:#3476e8;background:#3476e8;color:#fff}
.floor-row-active .floor-row-number>small{background:#fff3da;color:#90641d}
.floor-row-count>b{display:grid;width:20px;height:20px;place-items:center;border-radius:50%;background:#edf3fb;color:#6580a5;font-size:9px}
.floor-row-active .floor-row-count>b{background:#fff1d5;color:#90631a}
.floor-row-count>small{font-size:8px}
.tower-floor-hover .floor-mark-circle{fill:#fff1d5;stroke:#e6ae48;stroke-width:1.6}
.tower-floor-hover .floor-mark{fill:#845c18}
.floor-mark-circle{fill:#edf4ff;stroke:#c8d9f1;stroke-width:1}
.floor-mark-circle-active{fill:#3476e8;stroke:#fff;stroke-width:1.5}
.tower-floor-active .floor-mark{fill:#fff}
.floor-count-badge{fill:#fff;stroke:#d7e4f4;stroke-width:.8}
.tower-floor-active .floor-count-badge{fill:#fff4db;stroke:#f0cb80}
.floor-count-text{fill:#6883aa;font-family:Arial,sans-serif;font-size:6px;font-weight:700;pointer-events:none}
.tower-floor-active .floor-count-text{fill:#815d20}
.tower-window-editable{cursor:pointer;outline:none}
.tower-window-house:hover rect,.tower-window-house:focus-visible rect{fill:#ffb82f!important;filter:drop-shadow(0 0 3px #fff1c6)}
.tower-window-editable:focus-visible rect{stroke:#fff;stroke-width:1.5}
.window-house{fill:#d9eaff;fill-opacity:.88}
.window-house-active{fill:#ffc96d;fill-opacity:.98}
.window-house-empty{fill:#fff;fill-opacity:.5;stroke:#c5d0df;stroke-width:.8;stroke-dasharray:1 1}
.window-house-highlight{fill:#ffb82f;fill-opacity:1;filter:drop-shadow(0 0 3px #fff1c6)}
.window-house-label{fill:#365982;font-family:Arial,sans-serif;font-size:4px;font-weight:700;pointer-events:none}
.house-hover-badge>rect{fill:#203c61;opacity:.96}
.house-hover-badge>circle{fill:#ffc96d}
.house-hover-badge>text{fill:#fff;font-family:Arial,'Microsoft YaHei',sans-serif;font-size:9px;font-weight:600}
.room-card{position:relative;text-align:left;cursor:pointer;transition:border-color .15s,background .15s,box-shadow .15s}
.room-card:hover,.room-card-hover{border-color:#abc8f1;background:#f5f8ff;box-shadow:0 3px 10px #4878bb13}
.room-card:focus-visible{outline:2px solid #6495f0;outline-offset:2px}
.room-edit-hint{position:absolute;top:5px;right:7px;color:#4080d5;font-size:8px;opacity:0;transition:opacity .15s}
.room-card:hover .room-edit-hint,.room-card:focus-visible .room-edit-hint{opacity:1}
.stage-large-backdrop{position:fixed;inset:0;z-index:5000;background:#10233dd9;backdrop-filter:blur(5px)}
.stage-large-toggle{position:absolute;top:18px;right:18px;z-index:4;display:inline-flex;align-items:center;gap:8px;padding:8px 13px;border:1px solid #dce6f3;border-radius:9px;background:#ffffffed;color:#476585;font:inherit;font-size:11px;font-weight:600;box-shadow:0 3px 12px #25446b12;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.stage-large-toggle:hover{border-color:#aac5eb;background:#fff;color:#2868c2}
.stage-large-toggle span{font-size:17px;line-height:12px}
.building-stage-large{position:fixed!important;inset:16px;z-index:5001;width:auto!important;height:auto!important;min-height:0!important;flex:none!important;overflow:auto!important;border:1px solid #e3ebf5;border-radius:16px;box-shadow:0 18px 80px #07162a75}
.building-stage-large .building-svg{width:min(100%,1400px);height:auto;max-height:calc(100% - 86px);min-height:min(70dvh,620px)}
@media(max-width:560px){.stage-large-toggle{top:10px;right:10px;padding:7px 10px}.building-stage-large{inset:8px;border-radius:12px}.building-stage-large .building-svg{width:min(100%,820px);max-height:calc(100% - 84px);min-height:min(62dvh,540px)}}
.stage-large-heading{position:absolute;top:18px;left:22px;z-index:4;display:flex;align-items:center;gap:13px;max-width:calc(100% - 170px);padding:11px 17px;border:1px solid #e0eaf6;border-radius:11px;background:#ffffffed;box-shadow:0 4px 18px #25446b12;color:#3a5677}.stage-large-heading>b{font-size:16px;font-weight:700;white-space:nowrap}.stage-large-heading>span{overflow:hidden;color:#6f87a6;font-size:13px;text-overflow:ellipsis;white-space:nowrap}.building-stage-large .building-svg{max-height:calc(100% - 112px);min-height:min(66dvh,580px)}
.unit-color-legend{position:absolute;top:50%;right:14px;z-index:3;display:flex;flex-direction:column;gap:7px;max-width:130px;padding:10px 12px;transform:translateY(-50%);border:1px solid #e0eaf6;border-radius:10px;background:#ffffffed;box-shadow:0 4px 16px #25446b12}.unit-color-legend>div{display:flex;align-items:center;gap:7px;min-width:0;color:#536d8d;font-size:11px;white-space:nowrap}.unit-color-legend i{flex:0 0 10px;width:10px;height:10px;border:1px solid #ffffff;border-radius:3px;box-shadow:0 0 0 1px #bbcbe0}.unit-color-legend span{overflow:hidden;text-overflow:ellipsis}
.floor-number{fill:#edf4ff;stroke:#c8d9f1;stroke-width:1}.floor-number-active{fill:#3476e8;stroke:#fff;stroke-width:1.5}.tower-floor-hover .floor-number{fill:#fff1d5;stroke:#e6ae48;stroke-width:1.6}.floor-mark{fill:#3e5e83;font-family:Arial,'Microsoft YaHei',sans-serif;font-size:8px;font-weight:800;pointer-events:none}.tower-floor-active .floor-mark{fill:#fff}.tower-floor-hover .floor-mark{fill:#845c18}
@media(max-width:560px){.stage-large-heading{top:10px;left:10px;gap:8px;max-width:calc(100% - 120px);padding:8px 10px}.stage-large-heading>b{font-size:13px}.stage-large-heading>span{font-size:11px}.unit-color-legend{right:8px;gap:5px;max-width:92px;padding:7px 8px}.unit-color-legend>div{gap:5px;font-size:9px}.unit-color-legend i{flex-basis:8px;width:8px;height:8px}.building-stage-large .building-svg{max-height:calc(100% - 108px);min-height:min(58dvh,500px)}}
</style>
