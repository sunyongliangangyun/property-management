# 业务设计与接口约定

本文描述当前实现；标为“待接入”的能力不计入已完成业务。数据库字段、类型、主外键以 `apps/api/schema.sql` 和 `apps/api/migrations/001-owner-residences.sql` 为准。

## 已采用的业务口径

- 每个收费项目配置年度、季度或月度及本周期单价。面积计费为 `round(面积×单价)`，固定计费直接取单价，不重复乘月份。
- 收费项目的统一标准适用于本物业所有未个性化配置的小区。小区可覆盖周期、计费方式、单价和启停；个性化配置完整独立，统一修改（包括停用）不影响它。恢复统一即删除覆盖配置，后续开单重新跟随统一标准。个别小区独有的项目可设为统一停用、仅该小区个性化启用。
- 开单按房屋所属小区解析实际收费标准，校验其周期和启用状态；混合小区批量开单任一房屋校验失败，整批回滚。配置变更不回算已有账单的金额、面积和单价快照；开单审计记录标准来源及计费方式。
- 金额用整数分，面积用百分之一平方米。每笔账单/支付金额上限为 1000 万元。不存在浮点金额累计。
- 支付按账单当前全部欠费支付，可合并本物业、本人名下多笔账单；在线支付当前不开放主动部分缴款，现场现金收款支持部分登记。部分缴费状态可由部分退款产生。
- 退款不减免应收，扣减实缴并恢复欠费；全额退完显示“已退费”，仍可再次缴费。减免费用是另一业务，当前未实现。
- 账单作废是逻辑删除，只允许无收退款记录且无待支付订单。作废不会删除唯一键，同一房屋/项目/周期不允许重开；更正/重开流程需另定规则。
- 退款申请先占用可退额度，驳回/确认失败才释放。审核通过仅进入退款中，确认成功后才回写账单。业主只能退自己支付且当前名下的房屋账单。
- 当前不计滞纳金。尚需明确费率、起算日、宽限期、封顶、舍入、停计和减免规则；预收余额也需单独的资金台账，不能直接写成负欠费。
- 新物业默认启用，但没有支付账户时不能下单。只有平台有权配置独立商户号，资金路径不得使用平台代收商户。

## ER 文字版

`properties` 是租户目录（`property_id=id`），其中 `platform` 是仅供平台账号归属的保留租户。

`物业 1:N 小区 1:N 楼栋 1:N 单元 1:N 房屋 1:N 房屋业主绑定`。

`物业 1:N 收费项目`，`房屋 1:N 账单 N:1 收费项目`。账单保存面积、单价和业主快照。

`用户 N:1 角色`，角色的权限集合以 JSON 保存；用户与角色都属于物业。当前一个用户一个角色，子账号创建时分配独立角色。

`用户 1:N 支付单 1:N 支付分摊 N:1 账单`，`退款申请 N:1 支付单` 且 `N:1 账单`，退款明确落到原支付中的某笔账单。

`物业 1:N 商户账户`，每个渠道每物业最多一个账户，同渠道商户号不能跨物业重复绑定。`物业 1:N 操作日志`。交易流水与操作日志独立存储。

所有表都带 `property_id`；业务复合主键为 `(property_id,id)`，关联外键始终包含物业维度。即使服务层误传 B 物业房屋 ID，A 物业的账单也无法通过数据库外键关联它。

主要数据说明：

- `properties`：名称、联系人、电话、资质文件地址、启停、创建时间；资质上传待文件服务接入。
- `merchant_accounts`：渠道、商户号、AppID、外部密钥引用。数据库和日志不保存支付私钥本体。
- `roles`：角色名及 `permissions` 权限数组。
- `users`：租户内唯一账号、姓名、手机号、bcrypt 密码哈希、类型、角色、启停。
- `communities/buildings/units`：名称及父级关联，小区包含地址，楼栋包含单元数量。
- `houses/house_owners`：房号、面积、正常/空置/停用；每户可关联多个姓名/手机号。业主账号只能由管理员建立，手机号绑定由物业核验。
- `fee_items`：收费项目、周期、面积/按户计费、整数分单价和启停。
- `community_fee_settings`：按物业、项目、小区唯一的小区个性化标准，缺少记录即沿用统一标准；项目、小区外键均包含物业维度。
- `bills`：房屋、收费项目、周期、面积/单价/业主快照、应收、滞纳金、当前净实缴、累计退款、状态、截止日、逻辑删除时间、创建时间。欠费按 `应收+滞纳金-实缴` 实时计算。
- `payments`：支付人、幂等键、渠道、下单商户号快照、金额、状态、渠道流水、创建/到期/支付时间。
- `payment_items`：支付单分摊到账单的原始支付金额，退款限额以此为依据。
- `refunds`：原支付单、账单、申请人、金额、原因、状态、审核人、审核备注、渠道退款单号、申请和完成时间。
- `audit_logs`：操作人、操作动作、对象 ID、前后 JSON、时间。账号创建日志排除密码和哈希。

时间统一存 UTC ISO 字符串，展示由客户端本地化。账单截止日为业务日，不含时分秒。审计读取最近 500 条，管理端列表支持前端筛选与分页（每页 10/20/50 条），接口仍一次读取列表；大数据量上线前需服务端分页、索引执行计划和归档策略。

## 权限与隔离

JWT 只签发用户 ID、物业 ID、签发方、接收方和 2 小时有效期。每次请求重新检查用户、物业启停和数据库角色；停用对已有令牌立即生效。`property_id` 来自签名身份，不能从请求体覆盖。写接口严格校验字段，多余的租户字段直接返回 400。

- 平台：`platform:read`、`merchant:manage`、`platform:account`；拒绝物业档案、账单、支付、退款明细操作。
- 物业：`dashboard:read`；`inventory:read/write`；`billing:read/write`；`payment:read`；`refund:read/apply/review`；`report:read`；`audit:read`；`account:manage`。
- 业主：不使用物业管理权限；通过本人手机号关联房屋，通过原支付人的用户 ID 限制交易记录和退款。
- 子账号：只允许授予创建者已有权限，不允许物业账号创建平台账号；业主账号不得附带管理权限。

SQL 参数化执行；业务查询和更新显式带 `property_id=?`，关联表也同时匹配物业字段。目录查询有两个受限入口：平台管理商户目录，以及已授权业主选择公开住宅地址。业主目录不含业主信息、面积或账务数据。平台入口查询 `properties` 的租户目录范围，随后每家收费汇总和账户仍逐物业查询；没有暴露自由选择物业查看内部明细的 API。

## REST API

基础路径 `/api`。除 health/login 外都需要 `Authorization: Bearer <token>`。GET/PATCH 成功为 200，POST 为 201；失败格式 `{statusCode,message}`。未登录 401，无权 403，租户内找不到记录（包括越租户 ID）404，重复或状态冲突 409，参数错误 400，真实渠道未接入 501。

### 登录和平台

- `GET /health`：服务状态、是否演示、支付是否模拟。
- `POST /auth/login`：`{propertyId,username,password}`，返回 `{token,user,demo}`。非演示环境使用 Redis 15 分钟每组合键最多 20 次登录尝试。
- `GET /auth/me`：当前用户与权限。
- `GET /platform/properties`：授权平台账号读商户和收费汇总。
- `POST /platform/properties`：`{code,name,contact,phone,qualificationUrl,username,password}`。code 是 3–40 位字母开头的小写字母/数字/连字符，创建商户及初始管理员，密码至少12位含字母数字。
- `PATCH /platform/properties/:id`：`{enabled:boolean}`。
- `POST /platform/properties/:id/accounts`：`{channel:'wechat'|'alipay',merchantNo,appId,credentialRef}`，保存或更新独立渠道账户。
- `GET /accounts`：本作用域账号、角色及当前账号可授予权限。
- `POST /accounts`：`{username,name,phone,password,kind:'admin'|'owner'|'platform',permissions:string[]}`。只在本作用域创建，不能越级授权。
- `PATCH /accounts/:id`：`{enabled:boolean}`，不能停用本人。

### 档案和账单

- `GET /inventory`：返回 `{communities,buildings,units,houses,fees}`，房屋附带多业主及完整楼栋路径。
- `POST /inventory/communities`：`{name,address}`。
- `POST /inventory/buildings`：`{communityId,name,unitCount:1..100}`，同事务自动创建 N 个单元。
- `POST /inventory/units`：`{buildingId,name}`，同时增加楼栋单元计数。
- `POST /inventory/houses`：`{unitId,roomNo,areaHundredths,status:'normal'|'vacant'|'disabled',owners:[{name,phone}]}`，允许 `owners:[]` 先建档、后补业主。
- `PATCH /houses/:id`：与新增房屋请求相同，事务更新房屋及业主绑定，记录变更前后。
- `PATCH /inventory/communities/:id`：`{name,address}`；`PATCH /inventory/buildings/:id`、`PATCH /inventory/units/:id`：`{name}`，原位修改，不改变层级归属。
- `POST /inventory/setup`：批量建档向导最终确认时提交 `{communityId?,community?:{name,address},buildingNames:string[],unitNames:string[],houses?:房号规则,duplicatePolicy:'skip'|'error'}`，已有小区和新建小区二选一。同名楼栋、单元直接复用，按公共单元结构补齐档案；可只创建结构，后续分批生成房屋。返回 `{communityId,communities,buildings,units,houses,skipped}`，数量为本次实际新增及跳过数。
- `POST /inventory/batch/units`：`{buildingIds:string[],names:string[],duplicatePolicy}`，跨楼栋添加单元并同步楼栋单元数；一次最多500个单元。返回 `{created,skipped}`。
- `POST /inventory/batch/houses`：`{unitIds:string[],rules:房号规则,duplicatePolicy}`，跨单元批量生成房屋，业主默认待补充。范围规则为 `{floorStart:1..200,floorEnd:1..200,homesPerFloor:1..999,digits:1..3,areaHundredths,status}`，每单元每层从户号01开始，并按楼栋内单元顺序连续分段，例如每单元每层2户时，1单元生成01–02、2单元生成03–04。一次最多选择500个单元、生成2000套房屋。返回 `{houses,skipped}`。
- `PATCH /inventory/batch/houses`：`{houseIds:string[],areaHundredths?,status?}`，一次1–500套，至少指定一个字段，只改指定字段，不修改业主及历史账单快照。
- 上述批量接口均要求 `inventory:write`，校验当前物业归属，整批同事务保存并记录审计；失败全部回滚。重复策略 `skip` 只跳过、不覆盖；`error` 遇到重复即整批失败。前端先预览再提交，服务端提交时重新核对。
- `POST /inventory/fees`：`{name,cycle:'year'|'quarter'|'month',basis:'area'|'flat',unitPriceCents,enabled?:boolean}`，统一标准，默认启用。
- `PATCH /inventory/fees/:id`：`{name,cycle,basis,unitPriceCents,enabled:boolean}`，编辑统一标准，需要档案写权限。
- `PATCH /inventory/fees/:id/communities/:communityId`：个性化请求 `{mode:'custom',cycle,basis,unitPriceCents,enabled:boolean}`；恢复统一请求 `{mode:'inherit'}`。需要档案写权限，项目、小区必须均属当前物业，变更保留前后审计。
- `GET /inventory` 额外返回 `communityFees` 小区个性化配置列表。删除无历史账单的项目、无楼栋的小区时，同事务清理对应配置。
- `DELETE /inventory/:type/:id`：需编辑档案权限，type 仅支持 communities/buildings/units/houses/fees。有下级档案或历史账单（含作废）返回 409；删除房屋同时清理业主绑定，删除单元同步楼栋单元数，所有删除保留审计记录。
- `GET /bills`：物业查看本租户有效账单；业主只看本人当前名下房屋有效账单。含 `outstanding_cents`。
- `POST /bills/generate`：`{feeItemId,houseIds:string[],period,dueDate:'YYYY-MM-DD'}`，1–500 户，周期分别为 `2026`、`2026Q4`、`2026-11`，返回 `{ids,count}`。一户即手动单户新增；金额仍遵循收费项目，不允许随意改金额。
- `POST /bills/:id/void`：`{reason}`，逻辑作废并写日志。
- `GET /owner/houses`：业主本人名下房屋。

### 支付和退费

- `GET /payments`：本物业流水，或业主本人支付流水。
- `POST /payments`：业主请求 `{billIds,channel,idempotencyKey}`；返回订单、金额、商户号和 15 分钟期限。相同幂等键只能重试同一请求，已有待支付占款的账单不能重复下单。当前只允许演示。
- `GET /payments/:id/items`：物业需要支付查看权限；业主只能查询本人原订单的账单分摊，供选择退款账单。
- `POST /payments/:id/close`：关闭本人未支付订单，释放占款；当前只允许演示。
- `POST /payments/:id/demo-complete`：`{amountCents,merchantNo,tradeNo}`，仅本人订单，校验金额、商户号、状态、期限。只允许演示；这不是外网支付回调接口。
- `GET /refunds`：本物业退款，业主只看本人申请。
- `POST /refunds`：`{paymentId,billId,amountCents,reason}`，业主或有申请权限的物业账号。
- `POST /refunds/:id/review`：`{approve:boolean,note}`，只有审核权限可调用。当前非演示模式不允许同意退款。
- `POST /refunds/:id/demo-complete`：`{success:boolean,refundNo}`，审核权限且演示环境。成功才扣实缴，失败保持账单，重复同一成功通知幂等。

真实支付 V3/支付宝签名、回调原文验签、加密通知解密、交易查单、原路退款、渠道关闭订单、对账、异常重试及告警均待接入。演示接口使用登录鉴权，不能作为真实渠道通知入口。上线前需用各物业真实商户号核对收款归属，不能仅验证 HTTP 成功。

### 报表

- `GET /dashboard`：房屋数、有效账单数、应收、实缴、累计退款、欠费、待审退款。
- `GET /reports/summary`：小区/楼栋维度应收、实缴、欠费及退款。
- `GET /reports/export?kind=arrears|paid|refunds`：真正的 XLSX 文件，金额单位元。
- `GET /audit`：本物业最近500条日志，包含 before/after JSON。

## 菜单与页面

平台：物业商户、收款配置、平台子账号。物业：工作概览、房屋与小区（房屋/小区/楼栋/单元）、收费项目、账单、支付流水、退费、统计报表、账号与权限、日志。未授权的菜单不显示，接口仍独立校验。

业主网页保留既有账号登录。UniApp 微信端：授权登录、添加住宅（小区/楼栋/单元/门牌）、多住宅列表、所选住宅账单、缴费记录、退费进度。物业后台新增住宅认证菜单。

## 核心流程

```mermaid
flowchart TD
 A[管理员选择项目 周期 房屋] --> B[检查权限及租户]
 B --> C[开启事务 按固定顺序锁房屋]
 C --> D{周期合法 房屋可收费 无重复?}
 D -- 否 --> E[整批回滚]
 D -- 是 --> F[整数金额计算 保存账单快照]
 F --> G[写入操作日志 提交事务]
```

```mermaid
flowchart TD
 A[业主选择账单] --> B[核验本人房屋 同物业 同币种]
 B --> C[幂等键绑定请求 锁账单]
 C --> D{存在待支付占款?}
 D -- 是 --> E[拒绝重复下单]
 D -- 否 --> F[保存物业独立商户号 金额及分摊]
 F --> G[本地演示成功通知]
 G --> H[校验金额 商户 流水 状态 期限]
 H --> I{同一成功通知?}
 I -- 是 --> J[直接返回成功 不重复入账]
 I -- 否 --> K[事务更新支付和账单 写日志]
 F --> L[关闭未支付订单后释放占款]
```

```mermaid
flowchart TD
 A[业主或物业申请退费] --> B[锁原支付 核对账单分摊及余额]
 B --> C[待审核 占用可退额度]
 C --> D{物业审核}
 D -- 驳回 --> E[记录理由 释放占额]
 D -- 同意 --> F[退款中 保持实缴不变]
 F --> G{演示渠道结果}
 G -- 失败 --> H[退款失败 不改账单 释放占额]
 G -- 成功 --> I[锁原支付及账单 幂等校验]
 I --> J[扣净实缴 增累计退款 更新状态及日志]
 J --> K[对应金额恢复欠费]
```

## 业主授权、多住宅与所选住宅范围

`owner_identities` 在平台目录保存 provider、AppID、openid、姓名、已核验手机号、启停和创建时间。微信服务端登录只接收临时 code 和手机号授权 code；身份及手机号由后端交换取得。生产缺少凭证则明确拒绝，不自动转为演示。

`residence_bindings` 保存所属物业、全局业主身份引用、房屋、物业内账务用户、申请姓名、核验手机号、状态、认证方式、审核人/备注及时间。住宅关联外键带物业 ID；授权身份的跨作用域外键明确限定 `identity_property_id='platform'`。同一身份、物业、房屋只能有一条绑定，驳回后可重提。

登录颁发渠道独立的业主身份凭证，可查看本人已关联房屋、对应缴费提醒和本人已支付订单；新增未认证房屋不授予账务权限。申请姓名与房屋登记业主姓名一致时自动认证，其他申请由物业核验。微信和支付宝的身份分别保存，各自的住宅绑定可以指向同一个 `house_id`，因此共享同一套房屋账单，但保留独立的认证和支付人记录。通过审核后仍不修改法定业主档案，只授予经核验的住宅访问权。选择住宅时签发包含 `property_id`、渠道身份和 `residence_house_id` 的住宅凭证；每次访问重新校验已通过的绑定以及用户/物业状态。

住宅凭证只允许查看和支付这一套房屋；即使同一业主同时绑定两套住宅，使用第一套凭证访问或混入第二套账单仍被拒绝。缴费、支付历史、退费记录也按所选住宅过滤。切换物业不改变统一业主身份，支付仍使用该物业独立收款商户号。

新增接口（均为 `/api` 前缀）：

- `POST /auth/mini/login`：微信请求 `{provider:'wechat',code,phoneCode}`，支付宝请求 `{provider:'alipay',code}`；两者均由服务端交换真实身份，支付宝调用官方 SDK 并强制验证响应签名。返回统一身份 token，不返回渠道 access_token 或私钥。
- `POST /auth/mini/demo-login`：本地演示专用，`{}` 为已有预留手机号的演示住户；测试可指定 `{profile:'new'}` 验证人工审核。生产不开放。
- `GET /owner/communities`：统一身份读取可选小区，只含物业与小区名称、地址和 ID。
- `GET /owner/address-options?propertyId=...&communityId=...&buildingId=...&unitId=...`：逐级取楼栋、单元或门牌，校验父子关系，不返回其他住户信息。
- `GET /owner/overview`：统一授权身份读取 `{today,summary,reminders,orders}`，按各物业 ID 查询后汇总，不接受客户端指定其他身份或物业筛选覆盖。只有已认证可用房屋生成提醒；订单仅原支付人本人，附账单分摊、房屋地址、原金额、累计成功退款和净额。
- `GET /owner/residences`：本人多住宅、认证状态、地址；只有已认证住宅返回面积。
- `POST /owner/residences`：`{propertyId,houseId,applicantName}`，添加住宅/重新申请；手机号取授权身份，不能在请求中伪造。
- `POST /owner/residences/:id/select`：`{propertyId}`，只为本人已认证住宅签发独立访问凭证。
- `GET /residence-requests`：需物业档案编辑权限，只列本物业申请。
- `POST /residence-requests/:id/review`：`{approve,note}`，本物业审核；跨物业 ID 返回 404。审核和自动认证均记录日志。

原 `GET /bills` 对住宅凭证自动限定所选房屋。可选 `houseId` 不能覆盖凭证中的住宅。原账户密码与手机号规则只为既有管理后台和历史业主网页兼容保留，不用于小程序新流程。

### 登录后的业务边界

1. 微信手机号授权或支付宝基础授权建立渠道身份，登录成功立即展示已关联房屋、待缴汇总和最近已支付订单，无关联时展示「添加我的第一套住宅」。已有绑定不会因为重新登录重复创建。
2. 选择地址并提交登记姓名。与房屋登记业主姓名一致时微信或支付宝均自动认证，不一致时由物业审核。两端分别建立授权身份和绑定记录，但可以关联同一房屋档案并查看该房屋账单；认证是缴费访问授权，不修改产权档案。多位家庭成员也可以分别关联同一房屋。
3. 已付订单仅按本人支付账号读取，跨住宅可查，无需选择住宅；同房其他人的订单不会出现。订单仍保存原支付金额，成功退款另列已退和净额；房屋关系被退回审核后本人历史交易不消失。
4. 待缴提醒只来自已通过的房屋关联，排除停用房屋、停用账号、停用物业和作废账单。按北京时间自然日计算：到期日早于今天为逾期；今天至未来7天为即将到期；其余为普通待缴。逾期优先，提醒展示当前欠费并直接进入对应住宅缴费。
5. 付款成功消除对应提醒，部分退款恢复相应待缴额；刷新和重新进入小程序更新。当前只实现站内提醒，未发送微信／支付宝订阅消息、短信或其他站外通知，后者需要模板、授权和真实渠道配置。
6. 微信和支付宝身份按 provider/AppID/openid 隔离，不将客户端填写手机号视为跨平台身份合并证据。支付宝未核验手机号使用内部不可拨号占位符创建账务账号，不能自动认领或关联其他无手机号住户。

## 现场现金收款与账单筛选

现金作为独立现场收款台账 `cash_receipts` 保存，字段以 `migrations/003-cash-receipts.sql` 为准：`property_id`、`id`、`bill_id`、`collector_id`、`idempotency_key`、`method`（固定 cash）、`settlement`（full/partial）、整数分 `amount_cents`、`note`、`paid_at`。账单与经办人外键均包含物业 ID，唯一约束包含物业、经办人和幂等键。旧数据只补表，不回填或猜测此前的缴费方式。

`POST /api/bills/:id/cash-receipts` 需要本物业 `billing:write` 权限，请求 `{method:'cash',settlement:'full'|'partial',amountCents,note,idempotencyKey}`，返回收据 ID 和更新后的账单状态、实缴及欠费。全额必须恰好等于当前欠费；部分必须小于欠费。不能通过该接口标记微信／支付宝成功，也不能提交自由指定的账单状态或其他物业 ID。

事务先锁经办人与账单，检查幂等键及在线待支付占款，再同时写现金收据、实缴状态与 `bill.cash.receive` 审计。相同请求重试返回原收据，不重复增加金额；已缴清、作废、超额、重复但参数不同的登记全部拒绝。原在线支付按实际微信／支付宝渠道继续回写；先现金部分支付后在线缴余款也受账单行锁及欠费余额约束。

`GET /bills` 增加 `community_id`、`building_id`、`unit_id` 供树形筛选，以及 `payment_methods` 数组，列出历史成功现金／微信／支付宝收款方式。全部退过款的在线渠道仍属于历史渠道，实缴和欠费以净额字段为准。PC 支付流水并列展示现场收据、经办人与备注；现金收据不会出现在在线退款的原支付单选项中，现金退款和收款冲正尚未实现。

PC 房屋查询按小区、楼栋、单元、房屋逐级展示，可选父级查询其全部账单；周期和项目下拉来自有权查看的账单，包含房屋、周期、项目、状态和关键词的组合筛选。筛选变化重置分页与勾选，避免隐藏账单保留选中。报表仍按原报表接口范围导出，增加历史缴费方式列；查询条件不自动改变原报表导出范围。

## 上线前仍需完成

真实渠道、微信实际应用授权和支付宝授权联调是当前主要依赖；另需落实资质上传与受控下载、短信验证码、滞纳金口径、预收台账、人工账务更正/重开、分页与批量任务、不可篡改审计及备份恢复。MySQL/Redis 实机测试、压力测试与渠道对账尚未完成。当前不能宣称生产可用或已上线。
