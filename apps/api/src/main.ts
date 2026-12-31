import 'reflect-metadata';
import 'dotenv/config';
import { ArgumentsHost, BadRequestException, Body, Catch, Controller, Delete, ExceptionFilter, Get, Headers, HttpException, Inject, Module, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Request, Response } from 'express';
import express from 'express';
import helmet from 'helmet';
import { Db } from './db';
import { Auth } from './auth';
import { allow, owner } from './common';
import { Inventory } from './inventory';
import { Billing } from './billing';
import { Payments } from './payments';
import { Platform } from './platform';
import { Reports } from './reports';
import { seed } from './seed';
import { Residences } from './residences';
import { WechatLogin } from './wechat-login';
import { AlipayLogin } from './alipay-login';
import { OwnerHome } from './owner-home';
import { CashReceipts } from './cash-receipts';
import { inventoryTemplate, parseInventoryWorkbook } from './inventory-excel';
const XLSX_MIME='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@Catch()
class Errors implements ExceptionFilter {
  catch(error: any,host: ArgumentsHost) {
    const response=host.switchToHttp().getResponse<Response>();
    let status=500,message='服务器处理失败';
    if(error instanceof HttpException) { status=error.getStatus(); const body=error.getResponse(); message=typeof body==='string'?body:(body as any).message; }
    else if(['ER_DUP_ENTRY','SQLITE_CONSTRAINT_UNIQUE','SQLITE_CONSTRAINT_PRIMARYKEY'].includes(error.code) || /UNIQUE constraint failed/.test(error.message||'')) { status=409;message='记录已存在，请勿重复提交'; }
    else if(error.type==='entity.too.large') {status=413;message='请求内容过大';}
    else if(error instanceof SyntaxError && 'body' in error) {status=400;message='请求格式错误';}
    // 不把 SQL 参数、密码哈希等潜在敏感信息写入运行日志。
    else console.error('Unhandled error:',{name:error.name,code:error.code});
    response.status(status).json({statusCode:status,message});
  }
}
@Controller('api')
class Api {
  constructor(@Inject(Db) private db: Db,@Inject(Auth) private auth: Auth,@Inject(Inventory) private inventory: Inventory,@Inject(Billing) private billing: Billing,@Inject(Payments) private payments: Payments,@Inject(Platform) private platform: Platform,@Inject(Reports) private reports: Reports,@Inject(Residences)private residences:Residences,@Inject(OwnerHome)private ownerHome:OwnerHome,@Inject(CashReceipts)private cash:CashReceipts) {}
  private actor(header: string) { return this.auth.authenticate(header); }
  @Get('health') health() { return {status:'ok',demo:process.env.DEMO_MODE==='true',payments:process.env.DEMO_MODE==='true'?'simulation':'not-configured'}; }
  @Post('auth/login') login(@Body() body: unknown,@Req() req: Request) {return this.auth.login(body,req.ip||'unknown');}
  @Post('auth/mini/login') miniLogin(@Body()body:unknown,@Req()req:Request){return this.residences.login(body,req.ip||'unknown');}
  @Post('auth/mini/demo-login') miniDemoLogin(@Body()body:unknown,@Req()req:Request){return this.residences.demoLogin(body,req.ip||'unknown');}
  @Get('owner/communities')async ownerCommunities(@Headers('authorization')h:string){return this.residences.communities(await this.actor(h));}
  @Get('owner/address-options')async addressOptions(@Headers('authorization')h:string,@Query()query:unknown){return this.residences.options(await this.actor(h),query);}
  @Get('owner/residences')async residenceList(@Headers('authorization')h:string){return this.residences.list(await this.actor(h));}
  @Get('owner/overview')async ownerOverview(@Headers('authorization')h:string){return this.ownerHome.overview(await this.actor(h));}
  @Post('owner/residences')async residenceBind(@Headers('authorization')h:string,@Body()body:unknown){return this.residences.bind(await this.actor(h),body);}
  @Post('owner/residences/:id/select')async residenceSelect(@Headers('authorization')h:string,@Param('id')key:string,@Body()body:unknown){return this.residences.select(await this.actor(h),key,body);}
  @Get('residence-requests')async residenceRequests(@Headers('authorization')h:string){return this.residences.applications(await this.actor(h));}
  @Post('residence-requests/:id/review')async residenceReview(@Headers('authorization')h:string,@Param('id')key:string,@Body()body:unknown){return this.residences.review(await this.actor(h),key,body);}
  @Get('auth/me') me(@Headers('authorization') h: string) {return this.actor(h);}
  @Get('dashboard') async dashboard(@Headers('authorization') h: string) {return this.reports.dashboard(await this.actor(h));}
  @Get('inventory') async inventoryList(@Headers('authorization') h: string) {return this.inventory.list(await this.actor(h));}
  @Get('inventory/import-template') async inventoryImportTemplate(@Headers('authorization')h:string,@Res()res:Response){await this.actor(h);res.setHeader('Content-Type',XLSX_MIME);res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''%E6%88%BF%E5%B1%8B%E4%B8%8E%E5%B0%8F%E5%8C%BA%E5%AF%BC%E5%85%A5%E6%A8%A1%E6%9D%BF.xlsx");res.send(await inventoryTemplate());}
  @Post('inventory/import') async inventoryImport(@Headers('authorization')h:string,@Req()req:Request){const a=await this.actor(h);allow(a,'inventory:write');if(!Buffer.isBuffer(req.body))throw new BadRequestException('请上传 .xlsx 文件');return this.inventory.importWorkbook(a,await parseInventoryWorkbook(req.body));}
  @Post('inventory/setup') async inventorySetup(@Headers('authorization') h: string,@Body() body: unknown) {return this.inventory.setup(await this.actor(h),body);}
  @Post('inventory/batch/:type') async inventoryBatch(@Headers('authorization') h: string,@Param('type') type: string,@Body() body: unknown) {return this.inventory.batchCreate(await this.actor(h),type,body);}
  @Patch('inventory/batch/houses') async inventoryBatchUpdate(@Headers('authorization') h: string,@Body() body: unknown) {return this.inventory.batchUpdateHouses(await this.actor(h),body);}
  @Post('inventory/:type') async inventoryCreate(@Headers('authorization') h: string,@Param('type') type: string,@Body() body: unknown) {return this.inventory.create(await this.actor(h),type,body);}
  @Patch('inventory/communities/:id') async communityUpdate(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.inventory.updateLocation(await this.actor(h),'communities',key,body);}
  @Patch('inventory/buildings/:id') async buildingUpdate(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.inventory.updateLocation(await this.actor(h),'buildings',key,body);}
  @Patch('inventory/units/:id') async unitUpdate(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.inventory.updateLocation(await this.actor(h),'units',key,body);}
  @Get('inventory/:type/:id/delete-impact') async inventoryDeleteImpact(@Headers('authorization') h: string,@Param('type') type: string,@Param('id') key: string) {return this.inventory.deleteImpact(await this.actor(h),type,key);}
  @Delete('inventory/:type/:id/empty-tree') async inventoryDeleteEmptyTree(@Headers('authorization') h: string,@Param('type') type: string,@Param('id') key: string) {return this.inventory.removeEmptyTree(await this.actor(h),type,key);}
  @Delete('inventory/:type/:id') async inventoryDelete(@Headers('authorization') h: string,@Param('type') type: string,@Param('id') key: string) {return this.inventory.remove(await this.actor(h),type,key);}
  @Patch('houses/:id') async houseUpdate(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.inventory.updateHouse(await this.actor(h),key,body);}
  @Patch('inventory/fees/:id') async feeUpdate(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.inventory.updateFee(await this.actor(h),key,body);}
  @Patch('inventory/fees/:id/communities/:communityId') async communityFeeUpdate(@Headers('authorization') h: string,@Param('id') key: string,@Param('communityId') communityId: string,@Body() body: unknown) {return this.inventory.configureCommunityFee(await this.actor(h),key,communityId,body);}
  @Get('bills') async bills(@Headers('authorization') h: string,@Query('houseId')houseId?:string) {return this.billing.list(await this.actor(h),houseId);}
  @Post('bills/generate') async generate(@Headers('authorization') h: string,@Body() body: unknown) {return this.billing.generate(await this.actor(h),body);}
  @Post('bills/:id/cash-receipts')async cashReceive(@Headers('authorization')h:string,@Param('id')key:string,@Body()body:unknown){return this.cash.receive(await this.actor(h),key,body);}
  @Post('bills/:id/void') async void(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.billing.void(await this.actor(h),key,body);}
  @Get('payments') async paymentList(@Headers('authorization') h: string) {return this.payments.list(await this.actor(h));}
  @Post('payments') async paymentCreate(@Headers('authorization') h: string,@Body() body: unknown) {return this.payments.create(await this.actor(h),body);}
  @Post('payments/:id/demo-complete') async paymentComplete(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.payments.complete(await this.actor(h),key,body);}
  @Post('payments/:id/close') async paymentClose(@Headers('authorization') h: string,@Param('id') key: string) {return this.payments.close(await this.actor(h),key);}
  @Get('refunds') async refundList(@Headers('authorization') h: string) {return this.payments.refundList(await this.actor(h));}
  @Post('refunds') async refundApply(@Headers('authorization') h: string,@Body() body: unknown) {return this.payments.requestRefund(await this.actor(h),body);}
  @Post('refunds/:id/review') async refundReview(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.payments.review(await this.actor(h),key,body);}
  @Post('refunds/:id/demo-complete') async refundComplete(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.payments.finishRefund(await this.actor(h),key,body);}
  @Get('reports/summary') async summary(@Headers('authorization') h: string) {return this.reports.summary(await this.actor(h));}
  @Get('reports/export') async reportExport(@Headers('authorization') h: string,@Query('kind') kind: string,@Res() res: Response) {
    const actor=await this.actor(h); const buffer=await this.reports.export(actor,kind);
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition','attachment; filename="property-report.xlsx"');res.send(Buffer.from(buffer));
  }
  @Get('audit') async audit(@Headers('authorization') h: string) {return this.reports.audit(await this.actor(h));}
  @Get('platform/properties') async propertyList(@Headers('authorization') h: string) {return this.platform.list(await this.actor(h));}
  @Post('platform/properties') async propertyCreate(@Headers('authorization') h: string,@Body() body: unknown) {return this.platform.create(await this.actor(h),body);}
  @Patch('platform/properties/:id') async propertyUpdate(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.platform.update(await this.actor(h),key,body);}
  @Post('platform/properties/:id/accounts') async merchantAccount(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.platform.account(await this.actor(h),key,body);}
  @Get('accounts') async users(@Headers('authorization') h: string) {return this.platform.users(await this.actor(h));}
  @Post('accounts') async userCreate(@Headers('authorization') h: string,@Body() body: unknown) {return this.platform.createUser(await this.actor(h),body);}
  @Patch('accounts/:id') async userStatus(@Headers('authorization') h: string,@Param('id') key: string,@Body() body: unknown) {return this.platform.disableUser(await this.actor(h),key,body);}
  @Get('owner/houses') async ownerHouses(@Headers('authorization') h: string) {
    const a=await this.actor(h); owner(a);
    if(a.resident_session)return this.residences.list(a);
    if(a.identity_id)return this.db.query('SELECT h.*,u.name AS unit_name,bd.name AS building_name,c.name AS community_name FROM houses h JOIN residence_bindings rb ON rb.property_id=h.property_id AND rb.house_id=h.id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings bd ON bd.property_id=u.property_id AND bd.id=u.building_id JOIN communities c ON c.property_id=bd.property_id AND c.id=bd.community_id WHERE h.property_id=? AND h.id=? AND rb.identity_id=? AND rb.user_id=? AND rb.status=?',[a.property_id,a.residence_house_id,a.identity_id,a.id,'approved']);
    return this.db.query('SELECT h.*,u.name AS unit_name,bd.name AS building_name,c.name AS community_name FROM houses h JOIN house_owners ho ON ho.property_id=h.property_id AND ho.house_id=h.id JOIN units u ON u.property_id=h.property_id AND u.id=h.unit_id JOIN buildings bd ON bd.property_id=u.property_id AND bd.id=u.building_id JOIN communities c ON c.property_id=bd.property_id AND c.id=bd.community_id WHERE h.property_id=? AND ho.phone=?',[a.property_id,a.phone]);
  }
  @Get('payments/:id/items') async paymentItems(@Headers('authorization') h: string,@Param('id') key: string) {
    const a=await this.actor(h); if(a.kind!=='owner')allow(a,'payment:read');
    if(a.resident_session)throw new BadRequestException('请先选择住宅');
    return this.db.query(`SELECT i.* FROM payment_items i JOIN payments p ON p.property_id=i.property_id AND p.id=i.payment_id JOIN bills b ON b.property_id=i.property_id AND b.id=i.bill_id WHERE i.property_id=? AND i.payment_id=?${a.kind==='owner'?' AND p.user_id=?':''}${a.residence_house_id?' AND b.house_id=?':''}`,[a.property_id,key,...(a.kind==='owner'?[a.id]:[]),...(a.residence_house_id?[a.residence_house_id]:[])]);
  }
}
@Module({controllers:[Api],providers:[Db,Auth,Inventory,Billing,Payments,Platform,Reports,WechatLogin,AlipayLogin,Residences,OwnerHome,CashReceipts]})
class AppModule {}
async function main() {
  const app=await NestFactory.create(AppModule,{bodyParser:false});
  app.use(express.json({limit:'1mb'}));app.use(express.urlencoded({extended:true,limit:'1mb'}));app.use(express.raw({type:XLSX_MIME,limit:'5mb'}));
  app.use(helmet());
  app.enableCors({origin:(process.env.CORS_ORIGIN||'http://localhost:5173').split(','),credentials:false});
  app.useGlobalFilters(new Errors()); app.enableShutdownHooks();
  const db=app.get(Db),auth=app.get(Auth);
  await auth.init(); await seed(db);
  const port=Number(process.env.PORT||3000);
  await app.listen(port,process.env.HOST||'127.0.0.1');
  console.log(`API ready at http://127.0.0.1:${port}/api/health`);
}
main().catch(e=>{console.error(e);process.exit(1);});
