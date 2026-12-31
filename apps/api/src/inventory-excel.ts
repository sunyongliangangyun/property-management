import ExcelJS from 'exceljs';
import { BadRequestException } from '@nestjs/common';

const HOUSE_HEADERS=['小区名称','小区地址','楼栋名称','单元名称','房号','建筑面积(㎡)','房屋状态','业主姓名','业主手机号'];
const RULE_HEADERS=['小区名称','小区地址','楼栋名称','单元名称','楼层起','楼层止','每层户数','户号位数','默认面积(㎡)','默认状态'];
const STATUS:Record<string,'normal'|'vacant'|'disabled'>={'正常':'normal','空置':'vacant','停用':'disabled',normal:'normal',vacant:'vacant',disabled:'disabled'};
export type HouseImportRow={community:string;address:string;building:string;unit:string;roomNo:string;areaHundredths:number;status:'normal'|'vacant'|'disabled';owners:{name:string;phone:string}[];row:number};
export type RuleImportRow={community:string;address:string;building:string;unit:string;floorStart:number;floorEnd:number;homesPerFloor:number;digits:number;areaHundredths:number;status:'normal'|'vacant'|'disabled';row:number};
export type InventoryImportData={houses:HouseImportRow[];rules:RuleImportRow[]};

function value(cell:ExcelJS.Cell):string {
  const v=cell.value;
  if(v===null||v===undefined)return '';
  if(typeof v==='object'&&'text' in v)return String(v.text).trim();
  if(typeof v==='object'&&'result' in v)return String(v.result??'').trim();
  return String(v).trim();
}
function number(value:string,sheet:string,row:number,column:string,integer=false):number {
  const n=Number(value);
  if(!value||!Number.isFinite(n)||n<=0||(integer&&!Number.isInteger(n)))throw new BadRequestException(`${sheet}第${row}行「${column}」必须填写有效${integer?'正整数':'数字'}`);
  return n;
}
function required(value:string,sheet:string,row:number,column:string,max:number):string {
  if(!value||value.length>max)throw new BadRequestException(`${sheet}第${row}行「${column}」不能为空且最多${max}个字符`);
  return value;
}
function status(value:string,sheet:string,row:number):'normal'|'vacant'|'disabled' {
  const result=STATUS[value||'正常'];
  if(!result)throw new BadRequestException(`${sheet}第${row}行「状态」仅支持正常、空置、停用`);
  return result;
}
function rows(sheet:ExcelJS.Worksheet,headers:string[]):{row:ExcelJS.Row;index:number}[] {
  if(sheet.rowCount<1)throw new BadRequestException(`工作表「${sheet.name}」缺少表头`);
  const actual=headers.map((_,i)=>value(sheet.getRow(1).getCell(i+1)));
  if(headers.some((h,i)=>actual[i]!==h))throw new BadRequestException(`工作表「${sheet.name}」表头不匹配，请使用最新模板`);
  const result:{row:ExcelJS.Row;index:number}[]=[];
  sheet.eachRow((row,index)=>{if(index>1){let populated=false;row.eachCell({includeEmpty:false},cell=>{if(value(cell))populated=true;});if(populated)result.push({row,index});}});
  return result;
}
export async function parseInventoryWorkbook(buffer:Buffer):Promise<InventoryImportData>{
  const workbook=new ExcelJS.Workbook();
  try{await workbook.xlsx.load(Uint8Array.from(buffer).buffer as ArrayBuffer);}catch{throw new BadRequestException('无法读取 Excel 文件，请确认上传的是 .xlsx 格式模板');}
  const houseSheet=workbook.getWorksheet('房屋明细'),ruleSheet=workbook.getWorksheet('房屋生成规则');
  if(!houseSheet||!ruleSheet)throw new BadRequestException('Excel 文件缺少「房屋明细」或「房屋生成规则」工作表，请使用最新模板');
  const houses:HouseImportRow[]=rows(houseSheet,HOUSE_HEADERS).map(({row,index})=>{
    const get=(column:number)=>value(row.getCell(column));
    const community=required(get(1),'房屋明细',index,'小区名称',120),address=required(get(2),'房屋明细',index,'小区地址',255),building=required(get(3),'房屋明细',index,'楼栋名称',80),unit=required(get(4),'房屋明细',index,'单元名称',80),roomNo=required(get(5),'房屋明细',index,'房号',40);
    const ownerName=get(8),ownerPhone=get(9),owners:HouseImportRow['owners']=[];
    if(Boolean(ownerName)!==Boolean(ownerPhone))throw new BadRequestException(`房屋明细第${index}行：业主姓名和手机号需同时填写`);
    if(ownerName){required(ownerName,'房屋明细',index,'业主姓名',80);if(!/^1\d{10}$/.test(ownerPhone))throw new BadRequestException(`房屋明细第${index}行：业主手机号须为11位有效格式`);owners.push({name:ownerName,phone:ownerPhone});}
    const area=number(get(6),'房屋明细',index,'建筑面积');if(area>1_000_000)throw new BadRequestException(`房屋明细第${index}行建筑面积不能超过1000000㎡`);
    return {community,address,building,unit,roomNo,areaHundredths:Math.round(area*100),status:status(get(7),'房屋明细',index),owners,row:index};
  });
  const rules:RuleImportRow[]=rows(ruleSheet,RULE_HEADERS).map(({row,index})=>{
    const get=(column:number)=>value(row.getCell(column));
    const community=required(get(1),'房屋生成规则',index,'小区名称',120),address=required(get(2),'房屋生成规则',index,'小区地址',255),building=required(get(3),'房屋生成规则',index,'楼栋名称',80),unit=required(get(4),'房屋生成规则',index,'单元名称',80);
    const floorStart=number(get(5),'房屋生成规则',index,'楼层起',true),floorEnd=number(get(6),'房屋生成规则',index,'楼层止',true);
    const homesPerFloor=number(get(7),'房屋生成规则',index,'每层户数',true),digits=number(get(8),'房屋生成规则',index,'户号位数',true);
    if(floorStart>200||floorEnd>200||floorEnd<floorStart||homesPerFloor>999||digits>3||String(homesPerFloor).length>digits)throw new BadRequestException(`房屋生成规则第${index}行：楼层范围、每层户数或户号位数不正确`);
    const area=number(get(9),'房屋生成规则',index,'默认面积');if(area>1_000_000)throw new BadRequestException(`房屋生成规则第${index}行建筑面积不能超过1000000㎡`);
    return {community,address,building,unit,floorStart,floorEnd,homesPerFloor,digits,areaHundredths:Math.round(area*100),status:status(get(10),'房屋生成规则',index),row:index};
  });
  if(!houses.length&&!rules.length)throw new BadRequestException('Excel 中没有可导入的数据');
  const communityAddresses=new Map<string,string>();
  for(const row of [...houses,...rules]){const previous=communityAddresses.get(row.community);if(previous!==undefined&&previous!==row.address)throw new BadRequestException(`小区「${row.community}」在文件中填写了不同地址`);communityAddresses.set(row.community,row.address);}
  return {houses,rules};
}

export async function inventoryTemplate():Promise<Buffer>{
  const workbook=new ExcelJS.Workbook();workbook.creator='物业管理系统';workbook.subject='房屋与小区批量导入模板';
  const addSheet=(name:string,headers:string[],widths:number[])=>{
    const sheet=workbook.addWorksheet(name);sheet.addRow(headers);sheet.views=[{state:'frozen',ySplit:1}];sheet.autoFilter={from:{row:1,column:1},to:{row:1,column:headers.length}};
    sheet.columns=widths.map(width=>({width}));const head=sheet.getRow(1);head.height=28;head.font={bold:true,color:{argb:'FFFFFFFF'}};head.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF2867C7'}};head.alignment={vertical:'middle',horizontal:'center'};
    return sheet;
  };
  const houses=addSheet('房屋明细',HOUSE_HEADERS,[20,30,16,16,14,16,14,16,18]);
  houses.getColumn(5).numFmt='@';houses.getColumn(9).numFmt='@';
  for(let r=2;r<=1001;r++)houses.getCell(r,7).dataValidation={type:'list',allowBlank:true,formulae:['"正常,空置,停用"'],showErrorMessage:true,error:'请选择正常、空置或停用'};
  const rules=addSheet('房屋生成规则',RULE_HEADERS,[20,30,16,16,12,12,16,12,16,14]);
  for(let r=2;r<=501;r++)rules.getCell(r,11).dataValidation={type:'list',allowBlank:true,formulae:['"正常,空置,停用"'],showErrorMessage:true,error:'请选择正常、空置或停用'};
  const guide=workbook.addWorksheet('填写说明');guide.columns=[{width:26},{width:100}];guide.addRows([
    ['字段','说明'],['导入范围','将自动创建不存在的小区、楼栋和单元；已有同名档案会复用，不会覆盖已有地址。'],
    ['房屋明细','每行一套房屋，填写小区地址、楼栋、单元、房号和面积。业主姓名与手机号可以留空；填写时必须成对填写。'],
    ['房屋生成规则','每行一个单元的生成规则。例：楼层起1、楼层止6、每层户数2、户号位数2，将生成101、102…601、602。'],
    ['重复房屋','已存在的房号会自动跳过，不修改原房屋、业主或账单。'],
    ['状态','正常、空置或停用；不填时默认为正常。'],
    ['格式','只接受 .xlsx 文件；房屋明细和生成规则可以同时填写。文件大小不超过5MB。'],
    ['注意','房屋明细和房屋生成规则中同一小区名称的地址必须一致；导入前请检查表头，不要改动或删除列名。']
  ]);guide.getRow(1).font={bold:true,color:{argb:'FF2867C7'}};guide.getColumn(1).font={bold:true};
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
