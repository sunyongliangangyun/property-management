<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue';
import {ElMessage,ElMessageBox} from 'element-plus';
import {Plus,Search,OfficeBuilding,ArrowRight,House,Grid} from '@element-plus/icons-vue';
import {api,statuses,money,downloadFile,uploadFile} from '../api';
import Building3DView from './Building3DView.vue';
import RoomRuleFields from './RoomRuleFields.vue';
import NameBatchInput from './NameBatchInput.vue';
type Row=Record<string,any>;
type Node={key:string;id:string;type:string;label:string;path:string;count:number;children?:Node[]};
const props=defineProps<{inventory:Row;writable:boolean}>();
const emit=defineEmits<{changed:[]}>();
const tabs=[{key:'communities',label:'小区'},{key:'buildings',label:'楼栋'},{key:'units',label:'单元'},{key:'houses',label:'房屋档案'}];
const tab=ref('houses'),scopeKey=ref('all'),query=ref(''),state=ref(''),treeQuery=ref(''),currentPage=ref(1),pageSize=ref(20);
const viewMode=ref<'table'|'3d'>('3d');
const treeRef=ref(),tableRef=ref(),selected=ref<Row[]>([]),saving=ref(false),deleting=ref('');
function compareStructureNames(a:Row,b:Row){
  const left=String(a.name).match(/^\s*(\d+)/)?.[1],right=String(b.name).match(/^\s*(\d+)/)?.[1];
  if(left&&right&&Number(left)!==Number(right))return Number(left)-Number(right);
  if(left&&!right)return -1;
  if(!left&&right)return 1;
  return String(a.name).localeCompare(String(b.name),'zh-CN',{numeric:true,sensitivity:'base'});
}
const nodeDialog=reactive({open:false,mode:'add',type:'communities',id:'',name:'',address:'',unitCount:1});
const deleteDialog=reactive({open:false,loading:false,impact:null as Row|null});
const importing=ref(false),importDialog=ref(false),importFile=ref<File|null>(null),importResult=ref<Row|null>(null);
const structure=computed(()=>{
  const inv=props.inventory,nodes=new Map<string,Node>();
  const keep=(n:Omit<Node,'count'>)=>{
    const count=n.children?n.children.reduce((sum,child)=>sum+child.count,0):inv.houses.filter((h:Row)=>h.unit_id===n.id).length;
    const node={...n,count};nodes.set(node.key,node);return node;
  };
  const communities=inv.communities.map((c:Row)=>keep({key:`communities:${c.id}`,id:c.id,type:'communities',label:c.name,path:c.name,children:inv.buildings.filter((b:Row)=>b.community_id===c.id).sort(compareStructureNames).map((b:Row)=>keep({key:`buildings:${b.id}`,id:b.id,type:'buildings',label:b.name,path:`${c.name} / ${b.name}`,children:inv.units.filter((u:Row)=>u.building_id===b.id).sort(compareStructureNames).map((u:Row)=>keep({key:`units:${u.id}`,id:u.id,type:'units',label:u.name,path:`${c.name} / ${b.name} / ${u.name}`}))}))}));
  const all=keep({key:'all',id:'',type:'all',label:'全部小区',path:'全部小区',children:communities});
  return {nodes,data:[all]};
});
function selectStructure(key:string){scopeKey.value=key;viewMode.value='3d';}
const scope=computed(()=>structure.value.nodes.get(scopeKey.value)||structure.value.data[0]);
const canManageStructure=computed(()=>props.writable&&['communities','buildings','units'].includes(scope.value.type));
const parentBuilding=computed(()=>scope.value.type==='buildings'?props.inventory.buildings.find((b:Row)=>b.id===scope.value.id):scope.value.type==='units'?props.inventory.buildings.find((b:Row)=>b.id===props.inventory.units.find((u:Row)=>u.id===scope.value.id)?.building_id):null);
const parentCommunity=computed(()=>scope.value.type==='communities'?scope.value.id:parentBuilding.value?.community_id||'');
function path(type:string,row:Row){
  if(type==='houses')return `${row.community_name} / ${row.building_name} / ${row.unit_name}`;
  return structure.value.nodes.get(`${type}:${row.id}`)?.path||row.name;
}
function inScope(type:string,r:Row){
  const s=scope.value;if(s.type==='all')return true;
  if(type==='communities')return r.id===parentCommunity.value;
  if(type==='buildings')return s.type==='communities'?r.community_id===s.id:r.id===parentBuilding.value?.id;
  if(type==='units')return s.type==='communities'?props.inventory.buildings.some((b:Row)=>b.id===r.building_id&&b.community_id===s.id):s.type==='buildings'?r.building_id===s.id:r.id===s.id;
  if(s.type==='communities')return r.community_id===s.id;
  // 房屋接口包含单元 ID，楼栋归属需通过单元关系判断。
  if(s.type==='buildings')return props.inventory.units.some((u:Row)=>u.id===r.unit_id&&u.building_id===s.id);
  return r.unit_id===s.id;
}
const scoped=computed<Record<string,Row[]>>(()=>Object.fromEntries(tabs.map(t=>[t.key,props.inventory[t.key].filter((r:Row)=>inScope(t.key,r))])));
const rows=computed(()=>scoped.value[tab.value].filter(r=>(!query.value.trim()||`${path(tab.value,r)} ${r.room_no||''} ${r.address||''} ${(r.owners||[]).map((o:Row)=>o.name+' '+o.phone).join(' ')}`.toLowerCase().includes(query.value.trim().toLowerCase()))&&(tab.value!=='houses'||!state.value||r.status===state.value)));
const paged=computed(()=>rows.value.slice((currentPage.value-1)*pageSize.value,currentPage.value*pageSize.value));
watch([tab,scopeKey,query,state,pageSize],()=>{currentPage.value=1;tableRef.value?.clearSelection();selected.value=[];});
watch(()=>props.inventory,()=>{tableRef.value?.clearSelection();selected.value=[];if(!structure.value.nodes.has(scopeKey.value))scopeKey.value='all';currentPage.value=Math.min(currentPage.value,Math.max(1,Math.ceil(rows.value.length/pageSize.value)));});
watch(treeQuery,v=>treeRef.value?.filter(v));
const treeFilter=(value:string,node:Node)=>!value||node.path.toLowerCase().includes(value.toLowerCase());
const unitOptions=computed(()=>props.inventory.communities.map((c:Row)=>({value:c.id,label:c.name,children:props.inventory.buildings.filter((b:Row)=>b.community_id===c.id).map((b:Row)=>({value:b.id,label:b.name,children:props.inventory.units.filter((u:Row)=>u.building_id===b.id).map((u:Row)=>({value:u.id,label:u.name}))})).filter((b:Row)=>b.children.length)})).filter((c:Row)=>c.children.length));
const buildingOptions=computed(()=>props.inventory.communities.map((c:Row)=>({value:c.id,label:c.name,children:props.inventory.buildings.filter((b:Row)=>b.community_id===c.id).map((b:Row)=>({value:b.id,label:b.name}))})).filter((c:Row)=>c.children.length));
const splitNames=(text:string)=>text.split(/[\n,，、]+/).map(v=>v.trim()).filter(Boolean);
function validNames(text:string){const n=splitNames(text);if(!n.length||n.length>100||n.some(v=>v.length>80)||new Set(n).size!==n.length)throw new Error('请填写1–100个不重复的名称，每个最多80字');return n;}
const defaultRules=()=>({mode:'range',floorStart:1,floorEnd:6,homesPerFloor:2,digits:2,customRoomText:'',area:100,status:'normal'});
const specifiedRoomNumbers=(text:string)=>text.split(/[\n,，、\s]+/).map(v=>v.trim()).filter(Boolean);
const roomNumbers=(r:Row)=>{
  if(r.mode==='custom'){const values=specifiedRoomNumbers(r.customRoomText);return values.every(v=>v.length<=40)&&new Set(values).size===values.length?values:[];}
  if(![r.floorStart,r.floorEnd,r.homesPerFloor,r.digits].every(Number.isInteger)||r.floorStart<1||r.floorEnd>200||r.floorEnd<r.floorStart||r.homesPerFloor<1||r.homesPerFloor>999||String(r.homesPerFloor).length>r.digits)return [];
  const values:string[]=[];for(let f=r.floorStart;f<=r.floorEnd;f++)for(let n=1;n<=r.homesPerFloor;n++)values.push(`${f}${String(n).padStart(r.digits,'0')}`);return values;
};
function roomFloor(roomNo:string){const digits=roomNo.match(/^\d+/)?.[0]||'';return Number(digits.slice(0,-(digits.length>=4?3:2)))||1;}
function roomsForUnit(rooms:string[],unitIndex:number){
  const perFloor=new Map<number,number>();for(const roomNo of rooms)perFloor.set(roomFloor(roomNo),(perFloor.get(roomFloor(roomNo))||0)+1);
  return rooms.map(roomNo=>{const match=roomNo.match(/^(\d+)(\D*)$/);if(!match)return roomNo;const digits=match[1],suffixLength=digits.length>=4?3:2,floor=roomFloor(roomNo),suffix=digits.slice(-suffixLength),number=Number(suffix)+unitIndex*(perFloor.get(floor)||0);return `${digits.slice(0,-suffixLength)}${String(number).padStart(suffix.length,'0')}${match[2]}`;});
}
function rulesBody(r:Row){const rooms=roomNumbers(r);if(!rooms.length)throw new Error(r.mode==='custom'?'请填写不重复的房号（每个不超过40字）':'请检查楼层范围、每单元每层户数和户号位数');if(!r.area||r.area<=0||r.area>1000000)throw new Error('请输入有效的建筑面积');const {area,customRoomText,...rest}=r;return {...rest,...(r.mode==='custom'?{roomNos:rooms}:{}),areaHundredths:Math.round(area*100)};}
async function perform(work:()=>Promise<any>,done:(r:Row)=>void){
  if(saving.value)return;saving.value=true;
  try{const result=await work();done(result);emit('changed');}catch(e){ElMessage.error(e instanceof Error?e.message:'保存失败');}finally{saving.value=false;}
}
// 向导到最终确认才提交，避免中途取消留下半套档案。
const setup=reactive({open:false,step:0,mode:'existing',communityId:'',name:'',address:'',buildingText:'1栋',unitText:'1单元\n2单元',withHouses:true,rules:defaultRules(),policy:'skip'});
function openSetup(){Object.assign(setup,{open:true,step:0,mode:props.inventory.communities.length?'existing':'new',communityId:parentCommunity.value||props.inventory.communities[0]?.id||'',name:'',address:'',buildingText:parentBuilding.value?.name||'1栋',unitText:'1单元\n2单元',withHouses:true,rules:defaultRules(),policy:'skip'});}
const setupBuildings=computed(()=>splitNames(setup.buildingText)),setupUnits=computed(()=>splitNames(setup.unitText));
const setupRooms=computed(()=>setup.withHouses?roomNumbers(setup.rules):[]);
const setupCount=computed(()=>setupBuildings.value.length*setupUnits.value.length*setupRooms.value.length);
const setupPreview=computed(()=>{
  const inv=props.inventory,result:Row[]=[];let existingBuildings=0,existingUnits=0,duplicates=0;
  for(const name of setupBuildings.value){const b=setup.mode==='existing'?inv.buildings.find((b:Row)=>b.community_id===setup.communityId&&b.name===name):null;if(b)existingBuildings++;
    const unitNames=[...new Set([...(b?inv.units.filter((u:Row)=>u.building_id===b.id).map((u:Row)=>u.name):[]),...setupUnits.value])].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
    for(const unitName of setupUnits.value){const u=b?inv.units.find((u:Row)=>u.building_id===b.id&&u.name===unitName):null;if(u)existingUnits++;
      const existing=new Set(u?inv.houses.filter((h:Row)=>h.unit_id===u.id).map((h:Row)=>h.room_no):[]),unitIndex=unitNames.indexOf(unitName);
      for(const roomNo of roomsForUnit(setupRooms.value,unitIndex)){const exists=existing.has(roomNo);if(exists)duplicates++;if(result.length<12)result.push({building:name,unit:unitName,roomNo,exists});}
    }
  }
  return {rows:result,existingBuildings,existingUnits,duplicates};
});
function validateSetup(step:number){
  if(step===0){if(setup.mode==='existing'&&!setup.communityId)throw new Error('请选择所属小区');if(setup.mode==='new'&&(!setup.name.trim()||!setup.address.trim()))throw new Error('请填写小区名称和地址');}
  if(step===1){validNames(setup.buildingText);validNames(setup.unitText);if(setupBuildings.value.length*setupUnits.value.length>500)throw new Error('一次最多设置500个单元');}
  if(step===2&&setup.withHouses)rulesBody(setup.rules);
}
function nextSetup(){try{validateSetup(setup.step);setup.step++;}catch(e){ElMessage.warning((e as Error).message);}}
function saveSetup(){
  try{[0,1,2].forEach(validateSetup);const body={...(setup.mode==='new'?{community:{name:setup.name.trim(),address:setup.address.trim()}}:{communityId:setup.communityId}),buildingNames:validNames(setup.buildingText),unitNames:validNames(setup.unitText),...(setup.withHouses?{houses:rulesBody(setup.rules)}:{}),duplicatePolicy:setup.policy};
    void perform(()=>api('/inventory/setup','POST',body),r=>{setup.open=false;scopeKey.value=`communities:${r.communityId}`;tab.value=setup.withHouses?'houses':'buildings';ElMessage.success(`建档完成：新增${r.communities}个小区、${r.buildings}栋楼、${r.units}个单元、${r.houses}套房屋；跳过${r.skipped}套重复房屋`);});
  }catch(e){ElMessage.warning((e as Error).message);}
}
const batch=reactive({open:false,type:'houses',targets:[] as string[],names:'3单元',rules:defaultRules(),policy:'skip',preview:false});
function openBatch(type:string){Object.assign(batch,{open:true,type,targets:scoped.value[type==='units'?'buildings':'units'].map(r=>r.id),names:'3单元',rules:defaultRules(),policy:'skip',preview:false});}
const batchRooms=computed(()=>roomNumbers(batch.rules));
const batchCount=computed(()=>batch.targets.length*(batch.type==='houses'?batchRooms.value.length:splitNames(batch.names).length));
const batchRoomAssignments=computed(()=>batch.targets.map(unitId=>{const unit=props.inventory.units.find((u:Row)=>u.id===unitId),units=props.inventory.units.filter((u:Row)=>u.building_id===unit?.building_id).sort((a:Row,b:Row)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true})),index=units.findIndex((u:Row)=>u.id===unitId);return {unitId,roomNos:roomsForUnit(batchRooms.value,Math.max(index,0))};}));
const batchDuplicates=computed(()=>batch.type==='houses'?batchRoomAssignments.value.reduce((sum,assignment)=>sum+props.inventory.houses.filter((h:Row)=>h.unit_id===assignment.unitId&&assignment.roomNos.includes(h.room_no)).length,0):props.inventory.units.filter((u:Row)=>batch.targets.includes(u.building_id)&&splitNames(batch.names).includes(u.name)).length);
function batchBody(){
  if(!batch.targets.length)throw new Error(batch.type==='houses'?'请选择目标单元':'请选择目标楼栋');
  if(batch.type==='units'&&batch.targets.length*splitNames(batch.names).length>500)throw new Error('一次最多创建500个单元');
  return batch.type==='houses'?{unitIds:[...batch.targets],rules:rulesBody(batch.rules),duplicatePolicy:batch.policy}:{buildingIds:[...batch.targets],names:validNames(batch.names),duplicatePolicy:batch.policy};
}
function previewBatch(){try{batchBody();batch.preview=true;}catch(e){ElMessage.warning((e as Error).message);}}
function saveBatch(){try{const body=batchBody();void perform(()=>api(`/inventory/batch/${batch.type}`,'POST',body),r=>{batch.open=false;tab.value=batch.type;ElMessage.success(`新增${r.houses??r.created}条，跳过${r.skipped}条重复档案`);});}catch(e){ElMessage.warning((e as Error).message);}}
const edit=reactive({open:false,type:'houses',id:'',name:'',address:'',unitId:'',roomNo:'',area:100,status:'normal',owners:[] as {name:string;phone:string}[],syncSameUnit:false,syncBuildingIds:[] as string[]});
const areaSyncBuildings=computed<Row[]>(()=>{const source=props.inventory.units.find((u:Row)=>u.id===edit.unitId),building=props.inventory.buildings.find((b:Row)=>b.id===source?.building_id);return props.inventory.buildings.filter((b:Row)=>b.community_id===building?.community_id&&b.id!==building?.id).map((b:Row)=>({value:b.id,label:b.name}));});
watch(()=>edit.unitId,()=>{edit.syncBuildingIds=[];});
const areaSyncCount=computed(()=>{
  const source=props.inventory.units.find((u:Row)=>u.id===edit.unitId),digits=edit.roomNo.trim().match(/^\d+$/)?.[0]||'';
  if(!source||!digits)return 0;
  const suffix=digits.slice(-(digits.length>=4?3:2)),unitIds=new Set<string>();
  if(edit.syncSameUnit)unitIds.add(source.id);
  for(const buildingId of edit.syncBuildingIds)for(const unit of props.inventory.units)if(unit.building_id===buildingId&&unit.name===source.name)unitIds.add(unit.id);
  return props.inventory.houses.filter((h:Row)=>{const digits=String(h.room_no).match(/\d+$/)?.[0]||'';return h.id!==edit.id&&unitIds.has(h.unit_id)&&digits.slice(-(digits.length>=4?3:2))===suffix;}).length;
});
function openEdit(type:string,row?:Row){
  Object.assign(edit,{open:true,type,id:row?.id||'',name:row?.name||'',address:row?.address||'',unitId:row?.unit_id||(scope.value.type==='units'?scope.value.id:scoped.value.units[0]?.id||''),roomNo:row?.room_no||'',area:row?row.area_hundredths/100:100,status:row?.status||'normal',owners:(row?.owners||[]).map((o:Row)=>({name:o.name,phone:o.phone})),syncSameUnit:false,syncBuildingIds:[]});
}
function openStructureDialog(mode:'add'|'edit',type:string,row?:Row){
  const target=row||{};
  Object.assign(nodeDialog,{open:true,mode,type,id:target.id||'',name:target.name||'',address:target.address||'',unitCount:1});
}
function saveStructureDialog(){
  const name=nodeDialog.name.trim();
  if(!name)return void ElMessage.warning('请填写名称');
  if(nodeDialog.type==='communities'&&!nodeDialog.address.trim())return void ElMessage.warning('请填写小区地址');
  const body:Row=nodeDialog.type==='communities'?{name,address:nodeDialog.address.trim()}:nodeDialog.type==='buildings'
    ?{name,communityId:nodeDialog.mode==='edit'?props.inventory.buildings.find((b:Row)=>b.id===nodeDialog.id)?.community_id:scope.value.id,unitCount:nodeDialog.unitCount}
    :{name,buildingId:nodeDialog.mode==='edit'?props.inventory.units.find((u:Row)=>u.id===nodeDialog.id)?.building_id:scope.value.id};
  if(nodeDialog.type==='buildings'&&(!body.communityId||!Number.isInteger(nodeDialog.unitCount)||nodeDialog.unitCount<1||nodeDialog.unitCount>100))return void ElMessage.warning('请选择所属小区，并设置1–100个初始单元');
  if(nodeDialog.type==='units'&&!body.buildingId)return void ElMessage.warning('未找到所属楼栋');
  const url=nodeDialog.mode==='edit'?`/inventory/${nodeDialog.type}/${nodeDialog.id}`:`/inventory/${nodeDialog.type}`;
  const method=nodeDialog.mode==='edit'?'PATCH':'POST';
  void perform(()=>api(url,method,body),result=>{
    nodeDialog.open=false;
    if(nodeDialog.mode==='add')scopeKey.value=`${nodeDialog.type}:${result.id}`;
    viewMode.value='3d';
    const suffix=nodeDialog.type==='buildings'&&nodeDialog.mode==='add'?`，并新增${nodeDialog.unitCount}个初始单元`:'';
    ElMessage.success(`${nodeDialog.mode==='edit'?'修改':'新增'}成功${suffix}`);
  });
}
async function saveEdit(){
  let body:Row;
  if(edit.type==='houses'){
    if(!edit.unitId||!edit.roomNo.trim()||!edit.area)return void ElMessage.warning('请选择单元并填写房号、建筑面积');
    if(edit.owners.some(o=>!o.name.trim()||!/^1\d{10}$/.test(o.phone)))return void ElMessage.warning('每位业主请填写姓名和11位手机号；暂不绑定可移除该行');
    body={unitId:edit.unitId,roomNo:edit.roomNo.trim(),areaHundredths:Math.round(edit.area*100),status:edit.status,owners:edit.owners.map(o=>({name:o.name.trim(),phone:o.phone})),...(edit.id&&(edit.syncSameUnit||edit.syncBuildingIds.length)?{areaSync:{sameUnit:edit.syncSameUnit,buildingIds:edit.syncBuildingIds}}:{})};
  }else{if(!edit.name.trim()||(edit.type==='communities'&&!edit.address.trim()))return void ElMessage.warning('请完整填写名称和地址');body={name:edit.name.trim(),...(edit.type==='communities'?{address:edit.address.trim()}:{})};}
  if(edit.id&&edit.type==='houses'&&(edit.syncSameUnit||edit.syncBuildingIds.length)){
    if(areaSyncCount.value&&await ElMessageBox.confirm(`将把 ${edit.area.toFixed(2)} ㎡同步到 ${areaSyncCount.value} 套同户号尾数房屋，其他房屋信息不变。确认执行吗？`,'确认同步建筑面积',{confirmButtonText:'确认同步并保存',cancelButtonText:'返回检查',type:'warning'}).catch(()=>false)!=='confirm')return;
    if(!areaSyncCount.value&&await ElMessageBox.confirm('当前选择没有找到同户号尾数的其他房屋。仍要保存当前房屋吗？','未找到同步目标',{confirmButtonText:'仅保存当前房屋',cancelButtonText:'返回检查',type:'info'}).catch(()=>false)!=='confirm')return;
  }
  void perform(()=>api(edit.id?(edit.type==='houses'?`/houses/${edit.id}`:`/inventory/${edit.type}/${edit.id}`):`/inventory/${edit.type}`,edit.id?'PATCH':'POST',body),(result)=>{edit.open=false;ElMessage.success(result?.syncedCount?`保存成功，已同步 ${result.syncedCount} 套房屋`:'保存成功');});
}
async function inspectDelete(type:string,row:Row){
  if(deleting.value||!row)return;
  deleting.value=row.id;
  try{deleteDialog.impact=await api(`/inventory/${type}/${row.id}/delete-impact`);deleteDialog.open=true;}catch(e){ElMessage.error(e instanceof Error?e.message:'无法检查档案关联情况');}finally{deleting.value='';}
}
async function confirmDelete(){
  const impact=deleteDialog.impact;if(!impact||deleting.value)return;
  deleting.value=impact.id;
  try{
    if(!impact.canDelete)return void ElMessage.info('存在历史账单，档案已保留。');
    await api(`/inventory/${impact.type}/${impact.id}`,'DELETE');ElMessage.success('档案及下级档案已删除');
    deleteDialog.open=false;deleteDialog.impact=null;
    if(scopeKey.value===`${impact.type}:${impact.id}`)scopeKey.value='all';
    emit('changed');
  }catch(e){ElMessage.error(e instanceof Error?e.message:'删除失败，档案和历史业务均已保留');}finally{deleting.value='';}
}
async function remove(row:Row){
  if(tab.value==='fees'){
    if(deleting.value)return;
    try{await ElMessageBox.confirm(`确定删除收费项目「${row.name}」？已有历史账单时系统会阻止删除。`,'删除确认',{type:'warning',confirmButtonText:'确认删除',cancelButtonText:'取消'});deleting.value=row.id;await api(`/inventory/fees/${row.id}`,'DELETE');ElMessage.success('删除成功');emit('changed');}catch(e){if(e!=='cancel'&&e!=='close')ElMessage.error(e instanceof Error?e.message:'删除失败');}finally{deleting.value='';}
    return;
  }
  await inspectDelete(tab.value,row);
}
const setting=reactive({open:false,ids:[] as string[],areaEnabled:false,statusEnabled:true,area:100,status:'normal'});
function openSetting(){if(selected.value.length>500)return void ElMessage.warning('一次最多设置500套房屋，请缩小选择范围');Object.assign(setting,{open:true,ids:selected.value.map(h=>h.id),areaEnabled:false,statusEnabled:true,area:100,status:'normal'});}
function saveSetting(){
  if(!setting.areaEnabled&&!setting.statusEnabled)return void ElMessage.warning('请至少勾选一个要设置的字段');
  if(setting.areaEnabled&&!setting.area)return void ElMessage.warning('请输入有效面积');
  const body={houseIds:[...setting.ids],...(setting.areaEnabled?{areaHundredths:Math.round(setting.area*100)}:{}),...(setting.statusEnabled?{status:setting.status}:{})};
  void perform(()=>api('/inventory/batch/houses','PATCH',body),r=>{setting.open=false;ElMessage.success(`已更新${r.count}套房屋`);});
}
function selectFiltered(){if(rows.value.length>500)return void ElMessage.warning('当前筛选超过500套，请先缩小范围');rows.value.forEach(r=>tableRef.value?.toggleRowSelection(r,true));}
function chooseImportFile(event:Event){const input=event.target as HTMLInputElement,file=input.files?.[0]||null;input.value='';if(file&&!file.name.toLowerCase().endsWith('.xlsx'))return void ElMessage.warning('请选择 .xlsx 格式的 Excel 文件');if(file&&file.size>5*1024*1024)return void ElMessage.warning('文件不能超过5MB');importFile.value=file;importResult.value=null;}
async function runImport(){if(!importFile.value)return void ElMessage.warning('请先选择 Excel 文件');if(importing.value)return;importing.value=true;try{const result=await uploadFile('/inventory/import',importFile.value);importResult.value=result;importFile.value=null;ElMessage.success(`导入完成：新增${result.communities}个小区、${result.buildings}栋楼、${result.units}个单元、${result.houses}套房屋，跳过${result.skipped}套重复房屋`);emit('changed');tab.value='houses';scopeKey.value='all';}catch(e){ElMessage.error(e instanceof Error?e.message:'导入失败，文件未写入');}finally{importing.value=false;}}
</script>

<template>
  <div class="inventory-manager">
    <section class="setup-banner panel"><div class="setup-intro"><el-icon><OfficeBuilding/></el-icon><div><h2>先建小区，再到每一户</h2><p>支持按楼层规则批量生成，也可下载 Excel 模板导入完整小区、楼栋、单元和房屋档案。</p></div></div><div v-if="writable" class="setup-actions"><el-button @click="downloadFile('/inventory/import-template','房屋与小区导入模板.xlsx')">下载 Excel 模板</el-button><el-button @click="importDialog=true">导入 Excel</el-button><el-button type="primary" :icon="Plus" @click="openSetup">批量建档</el-button></div></section>
    <div class="inventory-layout">
      <aside class="panel structure-panel"><div class="structure-title"><b>小区结构</b><el-button text size="small" @click="selectStructure('all')">查看全部</el-button></div><el-input v-model="treeQuery" :prefix-icon="Search" clearable placeholder="查找小区、楼栋、单元" aria-label="查找小区结构"/><el-tree ref="treeRef" aria-label="房屋档案结构" :data="structure.data" node-key="key" :current-node-key="scopeKey" :default-expanded-keys="['all',...inventory.communities.map((c:Row)=>`communities:${c.id}`)]" :expand-on-click-node="false" highlight-current :filter-node-method="treeFilter" @node-click="(node:Node)=>selectStructure(node.key)"><template #default="{data}"><span class="structure-node" :title="data.path"><el-icon><component :is="data.type==='all'?House:data.type==='units'?Grid:OfficeBuilding"/></el-icon><span class="structure-node-label">{{data.label}}</span><span class="structure-node-count" :title="`${data.count} 套房屋`">{{data.count}}</span></span></template></el-tree><div class="structure-note">选择小区、楼栋或单元，右侧自动显示3D楼宇与对应档案。</div></aside>
      <section class="panel inventory-content">
        <div class="scope-heading"><div><span class="scope-label">{{viewMode==='3d'?'3D空间展示':'当前范围'}}</span><h2>{{scope.path}}</h2></div><div class="scope-actions"><el-button :type="viewMode==='3d'?'primary':'default'" :plain="viewMode!=='3d'" @click="viewMode=viewMode==='3d'?'table':'3d'"><el-icon><Grid/></el-icon>{{viewMode==='3d'?'返回档案列表':'查看楼宇 3D'}}</el-button>
          <template v-if="writable&&scope.type==='communities'"><el-button :icon="Plus" @click="openStructureDialog('add','buildings')">新增楼栋</el-button><el-button @click="openStructureDialog('edit','communities',inventory.communities.find((r:Row)=>r.id===scope.id))">修改小区</el-button><el-button type="danger" plain :loading="deleting===scope.id" @click="inspectDelete('communities',inventory.communities.find((r:Row)=>r.id===scope.id))">删除小区</el-button></template>
          <template v-else-if="writable&&scope.type==='buildings'"><el-button type="primary" :icon="Plus" @click="openStructureDialog('add','units')">新增单元</el-button><el-button @click="openStructureDialog('edit','buildings',inventory.buildings.find((r:Row)=>r.id===scope.id))">修改楼栋</el-button><el-button type="danger" plain :loading="deleting===scope.id" @click="inspectDelete('buildings',inventory.buildings.find((r:Row)=>r.id===scope.id))">删除楼栋</el-button></template>
          <template v-else-if="writable&&scope.type==='units'"><el-button type="primary" :icon="Plus" @click="openEdit('houses')">新增房屋</el-button><el-button @click="openStructureDialog('edit','units',inventory.units.find((r:Row)=>r.id===scope.id))">修改单元</el-button><el-button type="danger" plain :loading="deleting===scope.id" @click="inspectDelete('units',inventory.units.find((r:Row)=>r.id===scope.id))">删除单元</el-button></template>
          <el-button v-else-if="writable&&scope.type==='all'" @click="openEdit('communities')" :icon="Plus">新增小区</el-button>
        </div></div>
        <Building3DView v-if="viewMode==='3d'" :inventory="inventory" :scope="scope" :writable="writable" @select-scope="selectStructure" @edit-house="openEdit('houses',$event)"/>
        <template v-else>
        <div class="inventory-stages"><button v-for="(t,i) in tabs" :key="t.key" :class="{active:tab===t.key}" @click="tab=t.key"><span class="stage-index">{{i+1}}</span><div><span>{{t.label}}</span><b>{{scoped[t.key].length}}<small>{{t.key==='houses'?'套':t.key==='buildings'?'栋':'个'}}</small></b></div><el-icon v-if="i<3"><ArrowRight/></el-icon></button></div>
        <div class="inventory-toolbar"><div class="inventory-filters"><el-input v-model="query" :prefix-icon="Search" clearable :placeholder="tab==='houses'?'搜索房号、业主、手机号':'搜索名称或地址'"/><el-select v-if="tab==='houses'" v-model="state" clearable placeholder="全部状态"><el-option v-for="s in ['normal','vacant','disabled']" :key="s" :value="s" :label="statuses[s]"/></el-select></div><div v-if="writable" class="inventory-actions"><template v-if="tab==='houses'"><el-button :disabled="!inventory.units.length" @click="openEdit('houses')">单套新增</el-button><el-button type="primary" :disabled="!inventory.units.length" @click="openBatch('houses')">批量生成房屋</el-button></template><el-button v-else-if="tab==='units'" type="primary" :disabled="!inventory.buildings.length" @click="openBatch('units')">批量添加单元</el-button><el-button v-else-if="tab==='buildings'" type="primary" @click="openSetup">批量添加楼栋</el-button></div></div>
        <div v-if="tab==='houses'&&writable" class="selection-toolbar"><span>已选 <b>{{selected.length}}</b> 套</span><el-button link type="primary" :disabled="!rows.length||rows.length>500" @click="selectFiltered">选择当前筛选的全部 {{rows.length}} 套</el-button><el-button link :disabled="!selected.length" @click="tableRef?.clearSelection()">清空</el-button><el-button type="primary" plain size="small" :disabled="!selected.length" @click="openSetting">批量设置</el-button></div>
        <el-table :key="tab" ref="tableRef" :data="paged" row-key="id" @selection-change="(r:Row[])=>selected=r" empty-text="当前范围暂无档案，请按小区 → 楼栋 → 单元 → 房屋的顺序建档">
          <el-table-column v-if="tab==='houses'&&writable" type="selection" reserve-selection width="45"/>
          <el-table-column :label="tab==='houses'?'房屋':'名称 / 所属位置'" :min-width="tab==='houses'?200:220"><template #default="{row}"><b>{{tab==='houses'?row.room_no:row.name}}</b><span class="cell-sub">{{path(tab,row)}}</span></template></el-table-column>
          <el-table-column v-if="tab==='communities'" prop="address" label="详细地址" min-width="180"/>
          <el-table-column v-if="tab==='buildings'" prop="unit_count" label="单元数量" width="110"/>
          <template v-if="tab==='houses'"><el-table-column label="建筑面积" width="110"><template #default="{row}">{{(row.area_hundredths/100).toFixed(2)}} ㎡</template></el-table-column><el-table-column label="业主信息" min-width="160"><template #default="{row}"><div v-for="o in row.owners" :key="o.id">{{o.name}} <span class="muted">{{o.phone}}</span></div><span v-if="!row.owners.length" class="muted">待补充</span></template></el-table-column><el-table-column label="状态" width="85"><template #default="{row}"><el-tag :type="row.status==='normal'?'success':row.status==='vacant'?'warning':'info'">{{statuses[row.status]}}</el-tag></template></el-table-column></template>
          <el-table-column v-if="writable" label="操作" :width="tab==='houses'?125:200" fixed="right"><template #default="{row}"><el-button v-if="tab!=='houses'" link type="primary" @click="scopeKey=`${tab}:${row.id}`;tab=tab==='communities'?'buildings':tab==='buildings'?'units':'houses'">查看下级</el-button><el-button link type="primary" @click="tab==='houses'?openEdit(tab,row):openStructureDialog('edit',tab,row)">{{tab==='houses'?'编辑':'设置'}}</el-button><el-button link type="danger" :disabled="!!deleting" :loading="deleting===row.id" @click="remove(row)">删除</el-button></template></el-table-column>
        </el-table>
        <div class="inventory-pagination"><span>共 {{rows.length}} 条</span><el-pagination :pager-count="5" v-model:current-page="currentPage" v-model:page-size="pageSize" :page-sizes="[20,50,100]" :total="rows.length" layout="sizes,prev,pager,next" size="small" background/></div>
        </template>
      </section>
    </div>

    <el-dialog v-model="nodeDialog.open" :title="`${nodeDialog.mode==='add'?'新增':'修改'}${nodeDialog.type==='communities'?'小区':nodeDialog.type==='buildings'?'楼栋':'单元'}`" width="520px" class="inventory-dialog" :close-on-click-modal="false">
      <el-form label-position="top" @submit.prevent="saveStructureDialog">
        <el-form-item v-if="nodeDialog.type==='buildings'&&nodeDialog.mode==='add'" label="所属小区"><el-input :model-value="scope.path" disabled/></el-form-item>
        <el-form-item v-if="nodeDialog.type==='units'&&nodeDialog.mode==='add'" label="所属楼栋"><el-input :model-value="scope.path" disabled/></el-form-item>
        <el-form-item :label="nodeDialog.type==='communities'?'小区名称':nodeDialog.type==='buildings'?'楼栋名称':'单元名称'" required><el-input v-model="nodeDialog.name" :maxlength="nodeDialog.type==='communities'?120:80" :placeholder="nodeDialog.type==='communities'?'例如：云栖花园':nodeDialog.type==='buildings'?'例如：1栋':'例如：1单元'" autofocus/></el-form-item>
        <el-form-item v-if="nodeDialog.type==='communities'" label="详细地址" required><el-input v-model="nodeDialog.address" maxlength="255" placeholder="请输入小区地址"/></el-form-item>
        <el-form-item v-if="nodeDialog.type==='buildings'&&nodeDialog.mode==='add'" label="初始单元数"><el-input-number v-model="nodeDialog.unitCount" :min="1" :max="100" :precision="0"/><small class="field-hint">新增楼栋时会按数量一并创建“1单元、2单元……”档案。</small></el-form-item>
      </el-form>
      <template #footer><el-button @click="nodeDialog.open=false">取消</el-button><el-button type="primary" @click="saveStructureDialog">确认{{nodeDialog.mode==='add'?'新增':'修改'}}</el-button></template>
    </el-dialog>

    <el-dialog v-model="deleteDialog.open" title="删除前检查" width="560px" class="inventory-dialog" :close-on-click-modal="false">
      <template v-if="deleteDialog.impact">
        <div class="delete-target"><span class="delete-target-icon"><el-icon><OfficeBuilding/></el-icon></span><div><span>当前档案</span><b>{{deleteDialog.impact.name}}</b></div></div>
        <div class="delete-impact-grid"><div v-if="deleteDialog.impact.type==='communities'"><span>下级楼栋</span><b>{{deleteDialog.impact.buildings}}</b></div><div v-if="['communities','buildings'].includes(deleteDialog.impact.type)"><span>下级单元</span><b>{{deleteDialog.impact.units}}</b></div><div v-if="deleteDialog.impact.type!=='houses'"><span>关联房屋</span><b>{{deleteDialog.impact.houses}}</b></div><div><span>历史账单</span><b>{{deleteDialog.impact.bills}}</b></div><div v-if="deleteDialog.impact.bindings"><span>住宅认证记录</span><b>{{deleteDialog.impact.bindings}}</b></div></div>
        <el-alert :title="deleteDialog.impact.recommendation" :type="deleteDialog.impact.canDelete?'warning':'error'" :closable="false" show-icon/>
        <div v-if="deleteDialog.impact.bills" class="delete-business-note"><b>历史账单保护</b><p>累计应收 {{money(deleteDialog.impact.billedCents)}}，已收 {{money(deleteDialog.impact.paidCents)}}，已退 {{money(deleteDialog.impact.refundedCents)}}。该档案及其上级下级关系会保留，需继续用于查询历史账单。</p></div>
        <p v-else class="delete-business-note">确认后会删除当前档案及上方列出的下级结构，清除相关房屋业主信息和 {{deleteDialog.impact.bindings}} 条住宅认证记录。此操作无法撤销。</p>
      </template>
      <template #footer><el-button @click="deleteDialog.open=false">取消</el-button><el-button v-if="deleteDialog.impact?.canDelete" type="danger" :loading="!!deleting" @click="confirmDelete">确认删除档案及下级</el-button></template>
    </el-dialog>

    <el-dialog v-model="setup.open" title="批量建档" width="820px" class="inventory-dialog" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
      <el-steps :active="setup.step" finish-status="success" simple><el-step title="选择小区"/><el-step title="楼栋 / 单元"/><el-step title="房屋规则"/><el-step title="预览确认"/></el-steps>
      <el-form label-position="top" :disabled="saving" @submit.prevent="setup.step<3?nextSetup():saveSetup()">
        <div v-show="setup.step===0" class="wizard-body"><h3>这些档案属于哪个小区？</h3><el-radio-group v-model="setup.mode"><el-radio-button value="existing" :disabled="!inventory.communities.length">已有小区</el-radio-button><el-radio-button value="new">新建小区</el-radio-button></el-radio-group><el-form-item v-if="setup.mode==='existing'" label="所属小区" required><el-select v-model="setup.communityId" filterable placeholder="请选择小区"><el-option v-for="c in inventory.communities" :key="c.id" :value="c.id" :label="c.name"/></el-select></el-form-item><template v-else><el-form-item label="小区名称" required><el-input v-model="setup.name" maxlength="120" placeholder="例如：云栖花园"/></el-form-item><el-form-item label="详细地址" required><el-input v-model="setup.address" maxlength="255" placeholder="填写街道、门牌等地址"/></el-form-item></template><p class="form-note">已有小区可继续补充楼栋、单元和房屋，无需重新建立小区。</p></div>
        <div v-show="setup.step===1" class="wizard-body"><h3>设置楼栋和每栋的单元</h3><NameBatchInput v-model="setup.buildingText" label="楼栋名称" suffix="栋"/><NameBatchInput v-model="setup.unitText" label="每栋包含的单元" suffix="单元"/><el-alert title="本批次使用相同的单元结构；结构不同的楼栋请分批建档。已有同名楼栋、单元将直接复用。" type="info" :closable="false"/></div>
        <div v-show="setup.step===2" class="wizard-body"><div class="switch-heading"><h3>设置房号和建筑面积</h3><el-switch v-model="setup.withHouses" active-text="同时生成房屋"/></div><template v-if="setup.withHouses"><RoomRuleFields :rules="setup.rules"/><div class="preview-strip">房号示例：{{setupRooms.slice(0,6).join('、')||'请检查房号设置'}}<br>本次 {{setupBuildings.length}} 栋 × {{setupUnits.length}} 单元 × {{setupRooms.length}} 套 = <b>{{setupCount}} 套房屋</b></div></template><el-alert v-else title="本次只创建小区、楼栋和单元。后续可在房屋档案中分批建房并设置面积。" type="info" :closable="false"/></div>
        <div v-if="setup.step===3" class="wizard-body"><h3>核对后，一次完成建档</h3><p class="review-location">{{setup.mode==='new'?setup.name:inventory.communities.find((c:Row)=>c.id===setup.communityId)?.name}}</p><div class="review-counts"><div><b>{{setupBuildings.length-setupPreview.existingBuildings}}</b>新增楼栋<small>复用 {{setupPreview.existingBuildings}} 栋</small></div><div><b>{{setupBuildings.length*setupUnits.length-setupPreview.existingUnits}}</b>新增单元<small>复用 {{setupPreview.existingUnits}} 个</small></div><div><b>{{setupCount-setupPreview.duplicates}}</b>新增房屋<small>重复 {{setupPreview.duplicates}} 套</small></div></div><p class="form-note">楼栋：{{setupBuildings.join('、')}}<br>每栋单元：{{setupUnits.join('、')}}</p><template v-if="setup.withHouses"><p class="form-note">统一面积 {{setup.rules.area}} ㎡ · {{statuses[setup.rules.status]}} · 业主待补充</p><el-form-item label="遇到已有房号"><el-radio-group v-model="setup.policy"><el-radio value="skip">跳过已有房屋</el-radio><el-radio value="error">停止整批操作</el-radio></el-radio-group></el-form-item><el-table :data="setupPreview.rows" max-height="230"><el-table-column prop="building" label="楼栋"/><el-table-column prop="unit" label="单元"/><el-table-column prop="roomNo" label="房号"/><el-table-column label="处理方式"><template #default="{row}">{{row.exists?(setup.policy==='skip'?'跳过，保留原档案':'重复，整批停止'):'新增'}}</template></el-table-column></el-table><small class="form-note">仅展示前12条预览。提交时会重新核对，任何失败均不保存本批次。</small></template></div>
      </el-form><template #footer><el-button :disabled="saving" @click="setup.open=false">取消</el-button><el-button v-if="setup.step>0" :disabled="saving" @click="setup.step--">上一步</el-button><el-button v-if="setup.step<3" type="primary" @click="nextSetup">下一步</el-button><el-button v-else type="primary" :loading="saving" :disabled="setup.withHouses&&setup.policy==='error'&&setupPreview.duplicates>0" @click="saveSetup">确认建档</el-button></template>
    </el-dialog>

    <el-dialog v-model="batch.open" :title="batch.type==='houses'?'批量生成房屋':'批量添加单元'" width="760px" class="inventory-dialog" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
      <el-form v-if="!batch.preview" label-position="top" :disabled="saving"><el-form-item :label="batch.type==='houses'?'选择目标单元（可跨楼栋多选）':'选择目标楼栋（可多选）'" required><el-cascader v-model="batch.targets" :options="batch.type==='houses'?unitOptions:buildingOptions" :props="{multiple:true,emitPath:false}" collapse-tags collapse-tags-tooltip filterable clearable placeholder="请逐级选择"/><div class="target-actions"><el-button link type="primary" @click="batch.targets=scoped[batch.type==='houses'?'units':'buildings'].map(r=>r.id)">选择当前范围全部</el-button><span>已选 {{batch.targets.length}} {{batch.type==='houses'?'个单元':'栋楼'}}</span></div></el-form-item><RoomRuleFields v-if="batch.type==='houses'" :rules="batch.rules"/><NameBatchInput v-else v-model="batch.names" label="要添加的单元名称" suffix="单元"/></el-form>
      <div v-else class="batch-review"><h3>本次处理 {{batchCount}} 条档案</h3><p>目标：{{batch.targets.map(id=>structure.nodes.get(`${batch.type==='houses'?'units':'buildings'}:${id}`)?.path).join('；')}}</p><p v-if="batch.type==='houses'">房号：{{batchRooms.slice(0,12).join('、')}}{{batchRooms.length>12?' …':''}}<br>统一面积 {{batch.rules.area}} ㎡ · {{statuses[batch.rules.status]}} · 业主待补充</p><p v-else>单元名称：{{splitNames(batch.names).join('、')}}</p><el-alert :title="`预计新增 ${batchCount-batchDuplicates} 条，已有重复 ${batchDuplicates} 条。`" :type="batchDuplicates?'warning':'success'" :closable="false"/></div>
      <el-form label-position="top" :disabled="saving"><el-form-item label="重复档案处理"><el-radio-group v-model="batch.policy"><el-radio value="skip">跳过已有档案</el-radio><el-radio value="error">停止整批操作</el-radio></el-radio-group></el-form-item></el-form><p class="form-note">已有档案不会被覆盖。确认时重新核对，任何失败均不保存本批次。</p>
      <template #footer><el-button :disabled="saving" @click="batch.open=false">取消</el-button><el-button v-if="batch.preview" :disabled="saving" @click="batch.preview=false">返回修改</el-button><el-button v-if="!batch.preview" type="primary" @click="previewBatch">预览结果</el-button><el-button v-else type="primary" :loading="saving" :disabled="batch.policy==='error'&&batchDuplicates>0" @click="saveBatch">确认生成</el-button></template>
    </el-dialog>

    <el-dialog v-model="edit.open" :title="(edit.id?'设置':'新增')+(tabs.find(t=>t.key===edit.type)?.label||'')" width="660px" class="inventory-dialog" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving"><el-form label-position="top" :disabled="saving" @submit.prevent="saveEdit"><template v-if="edit.type==='houses'"><el-form-item label="所属小区 / 楼栋 / 单元" required><el-cascader v-model="edit.unitId" :options="unitOptions" :props="{emitPath:false}" filterable placeholder="逐级选择所属位置"/></el-form-item><div class="edit-columns"><el-form-item label="房号" required><el-input v-model="edit.roomNo" maxlength="40" placeholder="例如：101"/></el-form-item><el-form-item label="建筑面积（㎡）" required><el-input-number v-model="edit.area" :min="0.01" :max="1000000" :precision="2"/></el-form-item></div><section v-if="edit.id" class="area-sync-options"><b>同步建筑面积（可选）</b><el-checkbox v-model="edit.syncSameUnit">同步本单元其他同户号尾数房屋</el-checkbox><el-form-item label="同步到其他楼栋的同名单元"><el-select v-model="edit.syncBuildingIds" multiple filterable collapse-tags collapse-tags-tooltip clearable placeholder="请选择本小区其他楼栋"><el-option v-for="b in areaSyncBuildings" :key="b.value" :value="b.value" :label="b.label"/></el-select><el-button link type="primary" :disabled="!areaSyncBuildings.length" @click="edit.syncBuildingIds=areaSyncBuildings.map(b=>b.value)">全选其他楼栋</el-button></el-form-item><small>仅同步面积，不修改房号、状态或业主。{{edit.syncSameUnit||edit.syncBuildingIds.length?`当前匹配 ${areaSyncCount} 套；保存前还需确认。`:'默认只保存当前房屋。'}}</small></section><el-form-item label="房屋状态"><el-select v-model="edit.status"><el-option v-for="s in ['normal','vacant','disabled']" :key="s" :value="s" :label="statuses[s]"/></el-select></el-form-item><div class="owner-heading"><b>业主信息 <small>可稍后补充</small></b><el-button link type="primary" :disabled="edit.owners.length>=10" @click="edit.owners.push({name:'',phone:''})">添加业主</el-button></div><div v-for="(o,i) in edit.owners" :key="i" class="owner-row"><el-input v-model="o.name" maxlength="80" placeholder="姓名" :aria-label="'业主'+(i+1)+'姓名'"/><el-input v-model="o.phone" maxlength="11" placeholder="11位手机号" :aria-label="'业主'+(i+1)+'手机号'"/><el-button text type="danger" @click="edit.owners.splice(i,1)">移除</el-button></div><p v-if="!edit.owners.length" class="form-note">暂未绑定业主，可先保存房屋档案。</p></template><template v-else><el-form-item label="名称" required><el-input v-model="edit.name" :maxlength="edit.type==='communities'?120:80"/></el-form-item><el-form-item v-if="edit.type==='communities'" label="详细地址" required><el-input v-model="edit.address" maxlength="255"/></el-form-item><p v-if="edit.id" class="form-note">{{path(edit.type,{id:edit.id})}}</p></template></el-form><template #footer><el-button :disabled="saving" @click="edit.open=false">取消</el-button><el-button type="primary" :loading="saving" @click="saveEdit">保存</el-button></template></el-dialog>

    <el-dialog v-model="importDialog" title="导入房屋与小区档案" width="600px" class="inventory-dialog" :close-on-click-modal="false" :close-on-press-escape="!importing" :show-close="!importing">
      <el-alert title="导入会自动创建文件中不存在的小区、楼栋和单元；已有房号会跳过，不覆盖原档案。" type="info" :closable="false" show-icon/>
      <div class="import-help"><p>模板含「房屋明细」和「房屋生成规则」两张工作表，支持每户单独填写，或按楼层和户号规则自动生成。</p><p>请先下载最新模板填写。房屋数量不限，文件不超过5MB；任何格式错误都会整批取消。</p></div>
      <input class="import-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" :disabled="importing" @change="chooseImportFile"/>
      <div v-if="importFile" class="import-selected">已选择：{{importFile.name}}（{{(importFile.size/1024).toFixed(0)}} KB）</div>
      <div v-if="importResult" class="import-selected">最近一次导入：新增 {{importResult.houses}} 套，跳过重复 {{importResult.skipped}} 套。</div>
      <template #footer><el-button :disabled="importing" @click="importDialog=false">关闭</el-button><el-button type="primary" :loading="importing" :disabled="!importFile" @click="runImport">校验并导入</el-button></template>
    </el-dialog>
    <el-dialog v-model="setting.open" title="批量设置房屋" width="560px" class="inventory-dialog" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving"><el-alert :title="`将修改已选的 ${setting.ids.length} 套房屋，只应用勾选字段。`" type="info" :closable="false"/><el-form label-position="top" :disabled="saving"><el-form-item><el-checkbox v-model="setting.areaEnabled">统一建筑面积（㎡）</el-checkbox><el-input-number v-model="setting.area" :disabled="!setting.areaEnabled" :min="0.01" :max="1000000" :precision="2"/></el-form-item><el-form-item><el-checkbox v-model="setting.statusEnabled">统一房屋状态</el-checkbox><el-select v-model="setting.status" :disabled="!setting.statusEnabled"><el-option v-for="s in ['normal','vacant','disabled']" :key="s" :value="s" :label="statuses[s]"/></el-select></el-form-item></el-form><p class="form-note">不修改业主信息与已生成的账单金额；后续新账单使用更新后的档案。</p><template #footer><el-button :disabled="saving" @click="setting.open=false">取消</el-button><el-button type="primary" :loading="saving" @click="saveSetting">确认修改 {{setting.ids.length}} 套房屋</el-button></template></el-dialog>
  </div>
</template>

<style scoped>
.inventory-manager{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;gap:20px;}
.inventory-manager>.panel{margin:0;flex-shrink:0;}
.inventory-manager>.inventory-layout{flex:1;min-height:0;align-items:stretch;}
.inventory-layout>.panel{margin:0;}
.inventory-layout>.inventory-content{display:flex;flex-direction:column;min-height:0;}
.inventory-content>.building-view{flex:1 1 0%;flex-shrink:1;height:min(64dvh,640px);min-height:min(480px,52dvh);margin:0 14px 14px;}
.inventory-content>:not(.el-table){flex-shrink:0;}
.inventory-content>.building-view{flex-shrink:1;}
.inventory-content>.el-table{flex:1;min-height:280px;}
.inventory-content>.inventory-pagination{border-top:1px solid #edf1f6;margin-top:auto;background:#fcfdff;}
.setup-banner{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:22px 26px;margin-bottom:20px;background:linear-gradient(115deg,#f8fbff,#edf4ff);border:1px solid #dce8fa;}.setup-intro{display:flex;align-items:center;gap:16px;}.setup-intro>.el-icon{font-size:28px;color:#2468e8;background:#e1ecff;padding:12px;box-sizing:content-box;border-radius:12px;}.setup-intro p{font-size:13px;color:#758399;margin-top:8px;line-height:1.7;}.setup-actions{display:flex;flex-wrap:wrap;gap:8px;}.setup-actions .el-button+.el-button{margin-left:0;}.import-help{margin:18px 0;color:#708198;font-size:13px;line-height:1.9;}.import-help p{margin:4px 0;}.import-file{display:block;width:100%;padding:14px;border:1px dashed #cbd7e8;border-radius:8px;background:#fafcff;color:#53657e;}.import-selected{margin-top:12px;color:#2867c7;font-size:13px;}
.inventory-layout{display:grid;grid-template-columns:230px minmax(0,1fr);gap:18px;align-items:start;}.structure-panel{padding:18px 12px;}.structure-title{display:flex;align-items:center;justify-content:space-between;padding:0 5px 14px;}.structure-panel>.el-input{margin-bottom:15px;}.structure-panel :deep(.el-tree){background:transparent;overflow:auto;max-height:620px;}.structure-panel :deep(.el-tree-node__content){height:36px;border-radius:5px;}.structure-node{display:flex;align-items:center;gap:8px;flex:1;min-width:0;padding-right:10px;font-size:13px;}.structure-node>.el-icon{flex-shrink:0;font-size:16px;color:#7b9acb;}.structure-node-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}.structure-node-count{margin-left:auto;flex-shrink:0;font-size:11px;font-variant-numeric:tabular-nums;color:#7d8a9d;background:#eef2f8;border-radius:4px;padding:1px 6px;}.structure-panel :deep(.is-current>.el-tree-node__content) .structure-node-count{color:#2468e8;background:#dce8ff;}.structure-note{color:#8a96a8;font-size:12px;line-height:1.8;margin:18px 6px 0;border-top:1px solid #edf0f5;padding-top:14px;}
.inventory-content{overflow:hidden;min-width:0;}.scope-heading{padding:22px 22px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;}.scope-label{font-size:12px;color:#8591a3;display:block;margin-bottom:6px;}.scope-heading h2{line-height:1.6;}.scope-actions{display:flex;align-items:center;gap:8px;flex-shrink:0;}.scope-actions>.el-button+.el-button{margin-left:0;}.inventory-stages{display:grid;grid-template-columns:repeat(4,1fr);margin:0 22px 12px;border:1px solid #e5ebf5;border-radius:8px;overflow:hidden;}.inventory-stages button{border:0;background:#fff;text-align:left;display:flex;align-items:center;gap:9px;padding:16px 12px;color:#6c7c93;}.inventory-stages button.active{background:#eff5ff;color:#2468e8;}.stage-index{border-radius:50%;background:#f0f3f8;width:24px;height:24px;display:grid;place-items:center;font-size:12px;flex-shrink:0;}.active .stage-index{background:#2468e8;color:white;}.inventory-stages b{display:block;font-size:21px;color:#263449;margin-top:5px;}.inventory-stages small{font-size:12px;font-weight:400;margin-left:4px;color:#8a96a8;}.inventory-stages button>div>span{font-size:12px;}.inventory-stages .el-icon{margin-left:auto;font-size:12px;}
.inventory-toolbar{padding:12px 22px 18px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;}.inventory-filters{display:flex;gap:10px;flex:1;}.inventory-filters>.el-input{max-width:260px;min-width:160px;}.inventory-filters>.el-select{width:115px;flex-shrink:0;}.inventory-actions{display:flex;gap:8px;}.inventory-actions .el-button+.el-button{margin-left:0;}.selection-toolbar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;background:#f8faff;border-top:1px solid #eaf0f8;padding:10px 22px;font-size:12px;color:#708198;}.selection-toolbar b{color:#2468e8;}.inventory-pagination{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:18px 22px;color:#7d8a9d;font-size:12px;}
.inventory-dialog :deep(.el-select),.inventory-dialog :deep(.el-cascader){width:100%;}.inventory-dialog :deep(.el-form){margin-top:18px;}.inventory-dialog :deep(.el-form-item__content)>.el-checkbox{width:100%;}.wizard-body{padding:6px 0;}.wizard-body h3,.batch-review h3{font-size:17px;margin:8px 0 20px;}.wizard-body>.el-radio-group{margin-bottom:20px;}.form-note{font-size:12px;color:#7d8a9d;line-height:1.9;margin:12px 0;}.switch-heading{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:10px;}.preview-strip{padding:16px 20px;background:#f1f6ff;border-radius:8px;color:#526c91;font-size:13px;line-height:2;}.preview-strip b{color:#2468e8;}.review-location{font-weight:600;color:#2468e8;}.review-counts{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:18px 0;}.review-counts>div{padding:16px;background:#f5f8fd;border-radius:8px;font-size:12px;color:#62758e;}.review-counts b{font-size:26px;display:block;color:#263449;margin-bottom:6px;}.review-counts small{display:block;margin-top:8px;color:#94a0b1;}.target-actions{display:flex;gap:14px;align-items:center;font-size:12px;color:#8492a4;}.batch-review p{line-height:1.9;font-size:13px;max-height:150px;overflow:auto;margin-bottom:16px;}.edit-columns{display:grid;grid-template-columns:1fr 1fr;gap:20px;}.owner-heading{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;}.owner-heading small{font-weight:400;color:#94a0b1;margin-left:10px;}.owner-row{display:flex;gap:10px;margin-bottom:10px;}.owner-row>.el-input:first-child{width:160px;}.owner-row>.el-input:nth-child(2){flex:1;}
@media(max-width:1100px){.inventory-layout{grid-template-columns:190px minmax(0,1fr);}.inventory-stages{margin:0 12px 12px;}.inventory-stages button{padding:12px 8px;gap:6px;}.stage-index{display:none;}.inventory-toolbar{padding:12px;}.inventory-filters{flex-wrap:wrap;}}
@media(max-width:760px){.inventory-layout{grid-template-columns:1fr;}.inventory-manager:has(.building-view),.inventory-manager:has(.building-view)>.inventory-layout{flex:none;min-height:0;}.inventory-layout:has(.building-view){height:auto;}.inventory-content:has(.building-view){min-height:0;}.inventory-content>.building-view{flex:none;height:auto;min-height:0;overflow:hidden;}.structure-panel :deep(.el-tree){max-height:220px;}.structure-note{display:none;}.setup-banner{padding:18px;flex-wrap:wrap;}.setup-intro>.el-icon{display:none;}.inventory-stages .el-icon{display:none;}.inventory-dialog :deep(.el-step__title){font-size:12px;}.edit-columns{grid-template-columns:1fr;gap:0;}.owner-row{flex-wrap:wrap;}.inventory-pagination :deep(.el-pagination){flex-wrap:wrap;}.scope-heading{padding:18px 14px;}}
@media(max-width:560px){.inventory-content>.building-view{min-height:0;margin:0 8px 8px;}.inventory-layout{gap:16px;}.inventory-filters{min-width:0;flex-basis:100%;}.inventory-filters>.el-input{min-width:0;max-width:none;width:100%;}.inventory-actions{flex-wrap:wrap;}.inventory-stages{grid-template-columns:repeat(2,minmax(0,1fr));}.inventory-stages button:nth-child(n+3){border-top:1px solid #e5ebf5;}.scope-heading{flex-wrap:wrap;}.scope-actions{width:100%;flex-wrap:wrap;}.inventory-pagination :deep(.el-pagination){max-width:100%;gap:6px;}.inventory-pagination :deep(.el-pagination__sizes){margin:0;}}
</style>

<style>
.inventory-dialog.el-dialog{max-width:calc(100vw - 32px);max-height:90dvh;margin-top:5dvh;margin-bottom:5dvh;display:flex;flex-direction:column;border-radius:10px;}
.inventory-dialog .el-dialog__header,.inventory-dialog .el-dialog__footer{flex-shrink:0;}
.inventory-dialog .el-dialog__body{min-height:0;overflow-y:auto;}
.area-sync-options{display:flex;flex-direction:column;gap:8px;margin:0 0 16px;padding:14px;border:1px solid #e6edf7;border-radius:9px;background:#f8faff;}
.area-sync-options>b{color:#456280;font-size:13px;}
.area-sync-options>.el-form-item{margin:0;}
.area-sync-options small{color:#8191a5;font-size:12px;line-height:1.7;}
.area-sync-options .el-select{width:100%;}
</style>
