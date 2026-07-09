# 趣创开票

## 当前交付模式：免费样票版

生产部署必须显式使用 `PRODUCT_MODE=sample_only`、`PAYMENT_MODE=disabled`、`RPA_MODE=precheck_only`，并关闭真实提交、VM 创建和税控写入。该模式支持微信注册、版本化协议、主体申请与人工审核，以及手工/扫码/批量样票的创建、查看和编辑；每个租户按 `Asia/Shanghai` 每日最多新建 100 张样票。

样票版从服务端、权限、数据状态和界面同时拒绝正式签发、红冲、支付、Agent/终端、税局凭证及正式文件回传。样票永久显示“样票 · 非正式发票 · 不可查验”；主体待审核时额外显示“主体未核验”。运行 `npm run prod:check:sample-only` 通过只代表免费样票版门禁通过，不代表完整开票 SaaS 已获准上线。

这是一个原生微信小程序本地联调版，页面参考用户提供的开票信息截图，实现了：

> 备注：本项目源码、文档、构建和微信开发者工具编译均按 UTF-8 处理；中文只是业务文案，不是“中文编译”，也不要把终端乱码误判为代码错误。PowerShell 查看中文内容时请用 `Get-Content -Encoding UTF8` 或 `.\Read-Utf8Text.ps1`。

## 使用与测试文档

- [用户使用说明书](./docs/usage/用户使用说明书.md)：面向普通操作人员，介绍单张开票、企业查询、OCR、样票确认、批量开票和常见问题。
- [完整测试体验指导](./docs/usage/完整测试体验指导.md)：面向体验和验收人员，包含测试数据、操作步骤、预期结果及最终验收清单。
- [全方位冒烟测试方案](./docs/usage/全方位冒烟测试方案.md)：面向测试和交付人员，用 30-60 分钟快速确认后端、主链路、接收端、防呆和 UI 是否具备演示稳定性。
- [工程审查与稳定化记录](./docs/engineering/engineering-review-2026-07-03.md)：面向开发和交付人员，记录当前工程风险、UTF-8 开发检查规则和最小回归命令。

部署、迁移、生产化和准生产说明已收敛在本 README，历史 release 报告和方案草稿不再随项目交付。

- 发票类型、税率、抬头类型和含税选项
- 懒人开票入口：粘贴一句交易说明，自动生成开票草稿并回填表单
- 交易资料上传：合同、截图、PDF、TXT 可随开票申请一起提交并留痕
- 点击确认后进行企业模糊搜索，输入过程不消耗 API 额度
- 首次登记账号所属企业，并在后续开票中自动作为销售方
- 搜索购买方简称，选择后自动回填企业全称、税号、地址、电话、开户行和银行账号
- 备注和更多企业信息
- 开票项目增删、金额录入和自动合计
- 商品/服务名称、单位、数量、单价、税率必填
- 根据数量和单价自动计算未税金额、税额与价税合计
- 生成电子发票样票并由用户二次确认
- 运输服务的运输工具、起运地、到达地和货物名称扩展字段
- 小程序码展示入口和后端接口适配层
- 表单提交前基础校验
- 图片识别和模板识别的功能入口
- 历史企业资料库优先查询
- 营业执照 OCR 识别、人工校对和入库
- 企查查兜底查询与每日账号额度
- 企查查超时、密钥异常或简称无结果时返回本地兜底候选，并保证失败请求不扣额度
- 企业查询额度管理后台
- 单张与批量申请统一进入开票接收队列
- 开票接收工作台实时推送、任务认领、审核、退回和结果回传
- 接收端主动发送客户消息、状态自动通知、客户端未读红点和已读回执
- 客户上传资料在接收端可查看和下载，方便按样票去税务系统开票
- 开票失败待处理状态，可填写失败原因和下一步处理并通知客户
- 微信订阅消息授权意向和站内通知日志预留，便于后续接正式离线通知
- 开票服务商 API 适配层：支持人工、Mock、真实 Provider 三种模式
- 正式开票任务接口：支持 issue_jobs、幂等提交、状态同步、失败重试和人工完成
- 异常任务队列：服务商超时、拒绝、回调异常等问题可进入后台处理视图
- 后台 RBAC 骨架：支持后台登录 token、企业成员、角色和权限校验，兼容本机 `X-Admin-Key`
- 准生产租户运营：支持租户设置、成员邀请、客户归属管理和后台配置入口
- 客户补资料接口：支持退回后补充资料并重新提交审核
- 准生产安全流程：提交前总检查、疑似重复开票拦截、服务商对账、失败补救和审计留痕
- 文件治理：支持 base64 JSON 和 multipart 上传，正式发票文件记录 sha256、扫描状态、预览状态和保留期限
- 税务录入 CSV 导出与字段一键复制
- 批量开票批次、逐张校验和票样审核
- 批量样票申请拆单和防重复提交
- 微信登录会话与租户级数据隔离
- 销售方资料后端同步和旧本地资料自动迁移
- 微信支付接口骨架保留为后续可选集成
- 13 种票据类型的统一配置、动态字段、差异化样票和质量检查
- 单张与批量开票共用同一套票样组件
- 长企业名称、税号、VIN、金额大写的自动换行和窄屏适配
- 正式模式启动配置自检与脱敏健康检查

## 当前定位

当前代码的生产目标仅为公开注册、主体审核和样票创建/编辑。只有正式微信认证、法律文件、税码目录、全部开放模板坐标证据、隐私与保存期审批、PostgreSQL/Redis/S3/ClamAV 和备份恢复证据全部通过后，免费样票版才允许上线。

`sample_only` 请求未来也不能直接转为正式票据；切换到 `full` 后必须显式复制为新的正式申请。完整模式继续要求正式价格额度表、支付、VM/Agent、自动授权和真实蓝红票证据。

当前代码已补齐成熟化接口骨架，并新增 SQLite/PostgreSQL SQL 后端、核心业务正式表、历史 JSON/app_state 导入、正式发票文件元数据和后台账号密码登录。默认演示可继续兼容 JSON 数据，也可通过 `STORAGE_BACKEND=sqlite` 切到本地数据库；生产环境会强制要求 PostgreSQL、Redis、S3 兼容对象存储和正式后台登录，禁止继续依赖 `store.json`、单一 `app_state` 或 `ADMIN_KEY` 后门。

## v0.9 阶段性收敛

v0.9 的目标是“内部团队和试点客户可稳定使用的准生产版本”，主链路固定为：

```text
客户点菜式提交
→ 企业查询/资料上传
→ 样票确认
→ 接收端审核
→ 退回补资料或待开票
→ 人工开票/服务商模拟开票
→ 上传正式发票文件
→ 客户下载与消息通知
```

v0.9 当前能力：

- 客户端：点菜式开票、自定义金额、企业查询补全、附件上传、样票确认、消息直达申请详情、补资料后重新提交、正式发票文件下载。
- 接收端：任务列表、认领、审核、退回、消息发送、税局录入资料复制、正式发票文件上传、人工完成、服务商 Mock/Provider 入口、异常任务查看和关闭。
- 数据底座：默认 SQLite 正式表，支持 PostgreSQL 生产配置，支持历史 `store.json` 和 `app_state` 导入，支持 `db:verify` 数据完整性检查。
- 权限与安全：后台账号密码/RBAC 骨架、本地 `X-Admin-Key` 后门仅用于开发、生产配置自检阻断不安全模式。

v0.9 不支持：

- 不直接连接税务局自动开票；税率、税收分类编码和会计科目走本地维护知识库，按官方公开资料定期人工更新。
- 不承诺真实开票服务商生产开票。
- 不做完整 ERP、进项、凭证、BI、红冲重开闭环。
- 不面向开放 SaaS 公测，只面向受控试点。

v0.9 风险提示：

- 样票不是正式税务发票，只能作为人工录入核对材料。
- Mock 发票号码不得当作正式票号交付客户。
- 真实企查查、OCR、微信支付、开票服务商密钥只能放后端。
- 正式发票文件下载必须经过租户和申请归属校验，下载行为需要审计。
- 服务商或支付失败必须进入异常任务或友好错误，不允许只显示 `request:fail`。

## 内部试点启动步骤

内部试点默认使用 SQLite + 本地对象存储，先跑人工开票协同闭环。

1. 初始化后端：

```powershell
cd "C:\Users\13742\Documents\趣创开票\server"
copy .env.example .env
npm run db:migrate
npm run db:import-json
npm run db:import-app-state
npm run db:seed-admin
npm run db:verify
```

2. 启动项目：

```powershell
cd "C:\Users\13742\Documents\趣创开票"
.\一键启动Demo.cmd
```

3. 登录接收端：

```text
地址：http://127.0.0.1:8787/issuer
租户：default
账号：owner
默认密码：ChangeMe123!
```

后台页面必须通过上述服务端地址打开；不要直接双击 `server/public/issuer.html`，否则接口、码牌和中控台脚本不会完整工作。

4. 登录管理后台：

```text
地址：http://127.0.0.1:8787/admin
用途：系统检查、成员管理、额度管理
```

`ADMIN_KEY` 只保留为本地开发排障入口。内部试点操作人员应使用后台账号密码登录。

## 本地网络迁移

如果后端部署在同一局域网内的另一台 Windows 机器上，按下面要求执行：

- 后端 `.env` 设置 `HOST=0.0.0.0`，继续使用 `STORAGE_BACKEND=sqlite` 和 `FILE_STORAGE_PROVIDER=local`。
- 启动后执行 `npm run localnet:check`，获取 `http://内网IP:8787`。
- 微信开发者工具关闭合法域名校验。
- 小程序可在控制台执行：

```js
wx.setStorageSync('invoice_api_base_url', 'http://内网IP:8787')
```

也可以固定修改默认地址：

```powershell
.\set-local-api-base-url.ps1 -BaseUrl "http://内网IP:8787"
```

本地网络迁移不等于生产上线。它只适合内部试点和局域网测试；体验版/正式版仍需 HTTPS 合法域名。

## 生产化基础设施检查

进入生产化前先验证基础设施，不直接改变当前人工开票回传模式：

```powershell
cd "C:\Users\13742\Documents\趣创开票\server"
npm run prod:check
npm run test:postgres
npm run test:s3
npm run test:redis
```

- `prod:check` 默认输出当前环境 readiness；设置 `PROD_CHECK_STRICT=1` 或 `NODE_ENV=production` 后，缺 PostgreSQL、S3、Redis、正式微信登录和安全配置会返回失败。
- `test:postgres`、`test:s3`、`test:redis` 未配置外部服务时会跳过；设置 `REQUIRE_EXTERNAL_TESTS=1` 后，未配置或连接失败会返回失败。
- `monitor` 会检查 health、storage-health、data-integrity 和 production-readiness，可通过 `ALERT_WEBHOOK_URL` 发送告警。
- `backup:production` 会编排 PostgreSQL `pg_dump` 和 S3 同步；缺配置时会在 manifest 中明确标记跳过。
- 管理后台“系统检查”页已包含 `production-readiness`，支持 Bearer token，不依赖 `ADMIN_KEY`。
- 生产或类生产环境建议设置 `STRUCTURED_LOGS=1`，后端会输出脱敏 JSON 请求日志并写入 `LOG_DIR`，按 `LOG_RETENTION_DAYS` 保留。

### 本机准生产容器演练

本机演练使用 PostgreSQL、Redis、MinIO 和 ClamAV HTTP 扫描服务。Windows 中文目录下建议显式指定 Compose project name，避免 Docker Compose 无法推导项目名。

```powershell
cd "C:\Users\13742\Documents\趣创开票"
docker compose --project-name invoice-preprod -f docker-compose.preprod.yml up -d

cd .\server
copy .env.preprod.local.example .env
npm run db:migrate
npm run db:import-json
npm run db:verify
$env:REQUIRE_EXTERNAL_TESTS = "1"
npm run test:postgres
npm run test:s3
npm run test:redis
npm run test:clamav
npm run prod:check
```

本机容器演练用于验证 PostgreSQL/S3 兼容对象存储/Redis/ClamAV 链路。严格生产门禁还需要替换真实微信登录、微信支付证书、HTTPS 域名和正式对象存储备份地址；否则 `prod:check` 会继续报告未达到正式生产。

## 准生产安全流程

当前本地联调版 已加入一套“准生产”防呆流程，目标是：

- 不会误开：生成样票前会检查销售方、购买方企业核验、商品明细、金额、样票质量和交易资料。企业抬头必须通过企业查询结果或营业执照 OCR 确认后才能提交。
- 不会重复开：后端会按租户、发票类型、购买方、销售方、金额和商品明细生成重复识别键；疑似重复申请会返回 `INVOICE_DUPLICATE_RISK` 并拒绝进入接收端。
- 失败能补救：接收端可标记“开票失败待处理”，填写失败原因和下一步动作，并主动通知客户；服务商模式下可批量对账处理中任务。
- 每一步有记录：申请提交、认领、审核、退回、服务商提交/查询/回调、失败和正式票号回传都会写入操作记录。

接收端 `http://127.0.0.1:8787/issuer` 会显示“准生产检查”区，开票员可看到购买方核验来源、提交前检查清单、附件和服务商状态。页面左侧提供“服务商对账”，用于批量同步已提交服务商但仍在处理中的任务。

## 成熟化接口骨架

本轮新增的接口用于把本地联调版往“不会误开、不会重复开、失败能补救、每一步有记录”推进。

后台登录：

```http
POST /admin/auth/login
POST /admin/auth/logout
GET  /admin/auth/me
```

成员管理：

```http
GET    /admin/api/members
POST   /admin/api/members
PATCH  /admin/api/members/:id
DELETE /admin/api/members/:id
POST   /admin/api/members/:id/reset-password
```

租户运营：

```http
GET  /admin/api/tenant/settings
PUT  /admin/api/tenant/settings
GET  /admin/api/tenant/invitations
POST /admin/api/tenant/invitations
PATCH /admin/api/tenant/invitations/:id
GET  /admin/api/customers
POST /admin/api/customers
PATCH /admin/api/customers/:id
```

文件上传与预览：

```http
POST /v1/attachments
POST /issuer/api/requests/:id/files
GET  /v1/invoice-files/:id/preview
GET  /issuer/api/invoice-files/:id/preview
```

两个上传接口同时支持 `application/json` 的 `contentBase64` 和 `multipart/form-data` 的 `file` 字段。

正式开票任务：

```http
POST /issuer/api/requests/:id/issue-jobs
GET  /issuer/api/requests/:id/issue-jobs
POST /issuer/api/issue-jobs/:id/retry
POST /issuer/api/issue-jobs/:id/sync
POST /issuer/api/issue-jobs/:id/manual-complete
```

客户补资料：

```http
PATCH /v1/invoice-requests/:id/supplement
POST  /v1/invoice-requests/:id/resubmit
```

异常任务：

```http
GET   /issuer/api/exception-tasks
PATCH /issuer/api/exception-tasks/:id/resolve
```

当前本机演示仍兼容 `X-Admin-Key`。正式环境应改用后台登录 token 和 RBAC 权限，`ADMIN_KEY` 只保留为本地开发后门。

`NODE_ENV=production` 时，后端会强制检查正式数据底座：

```text
STORAGE_BACKEND=postgres
DATABASE_URL=...
REDIS_URL=...
OBJECT_STORAGE_BUCKET=...
```

生产环境禁止继续使用 `AUTH_MODE=demo`、`PAYMENT_MODE=demo`、`ISSUER_MODE=mock` 和 `STORAGE_BACKEND=json`。

当前统一配置实际包含 13 种票据：

- 数电票：专用、普通、通行费、机动车
- 增值税税控票：专用发票、电子专用发票、电子普通发票、卷式普通发票
- 车辆票：机动车销售统一发票、二手车销售统一发票
- 运输客票：火车票、航空运输电子客票行程单、出租车发票

## 运行方式

### 推荐：一键启动

直接双击项目根目录的 `一键启动Demo.cmd`。旧快捷方式如果指向 `Start-Demo.ps1` 也可以继续使用；`Start-Demo.ps1`、`启动后端Demo.ps1` 和 `launch-demo.ps1` 都会转到同一套启动逻辑。脚本会：

1. 检查 `http://127.0.0.1:8787/health`。
2. 后端未运行时自动在后台启动。
3. 等待后端健康检查通过。
4. 自动打开微信开发者工具和当前项目。
5. 将后端运行日志写入 `server/logs/`。

启动窗口可以关闭，后台服务不会随之退出。再次双击脚本不会重复启动后端。迁移目录后不要写死旧路径，始终从项目根目录启动上述入口。
如果微信开发者工具安装器或 CLI 自身异常，脚本仍会保证后端启动，并提示手动打开项目；相关错误会写入 `server/logs/devtools-cli.log`。

也可以手动打开微信开发者工具，选择“导入项目”，项目目录选择当前文件夹。AppID 可先使用测试号，项目已配置 `touristappid` 供界面预览。

如果小程序先于后端启动，首页会显示“本地后端未连接”，启动后端后点击“重新连接”即可，不需要再次清理缓存。

企业搜索通过本机后端完成。后端默认使用演示企查查供应商，输入“苏州”或“江苏”即可查看效果。

销售方资料由后端按租户保存，可跨设备同步。首次升级时，如果后端尚无销售方资料，小程序会把旧版本的本地资料自动迁移到当前租户。

### 登录和多租户

后端支持两种身份模式：

- `AUTH_MODE=demo`：用于游客 AppID 和本机开发。客户端先登录换取会话令牌，不能再直接伪造请求头访问业务接口。
- `AUTH_MODE=wechat`：正式模式。后端使用小程序登录 `code` 调用微信 `code2Session` 获取 `openid`，再签发随机会话令牌。

正式环境配置：

```text
AUTH_MODE=wechat
WECHAT_APP_ID=你的小程序AppID
WECHAT_APP_SECRET=你的小程序AppSecret
SESSION_TTL_MS=604800000
```

AppSecret 只能保存在后端。当前租户模型为“一个微信账号对应一个租户”，适合首版独立企业账号；后续若需要同一企业多人协作，应增加企业成员表、邀请机制和管理员/开票员角色权限。

以下数据已经按 `tenantId` 隔离：

- 销售方企业资料
- OCR 确认后的历史企业资料
- 批量开票批次
- 模拟账单余额

企业 API 的公共关键词缓存仍可跨租户复用，以减少重复的企查查费用，但缓存中不包含租户自行录入的销售方或私有历史资料。

## 错误提示规范

面向用户的错误说明统一使用：

```text
错误码：友好说明
```

示例：

```text
QCC_TIMEOUT：企业查询服务响应超时，系统已尽量展示本地兜底候选，本次不扣企查查额度。
```

这样做的原因是：测试和客服可以记录错误码定位问题，普通用户也能看懂发生了什么、下一步该怎么做。不要只把 `QCC_ERROR`、`request:fail`、`INTERNAL_ERROR` 这类代码直接展示给用户。

## 接入真实企业查询 API

### 启动本地联调后端

推荐双击 `一键启动Demo.cmd`。也可以在 PowerShell 中执行兼容入口：

```powershell
.\Start-Demo.ps1
.\启动后端Demo.ps1
.\launch-demo.ps1
```

- API：`http://127.0.0.1:8787`
- 管理后台：`http://127.0.0.1:8787/admin`
- 开票接收工作台：`http://127.0.0.1:8787/issuer`
- 本地开发排障密钥：仅在本机 `server/.env` 中查看 `ADMIN_KEY`，内部试点登录不使用它

启动后可访问 `http://127.0.0.1:8787/health` 查看就绪结论和产品模式；依赖、证据与失败门禁明细只在登录后的发布治理中查看。真实模式缺少 AppID、密钥、证书或 HTTPS 回调地址时，后端会直接拒绝启动，避免用户操作到支付或 OCR 环节才发现配置错误。

### 数据库和文件存储

本地准生产建议使用 SQLite 和 local 文件对象目录：

```powershell
cd server
$env:STORAGE_BACKEND="sqlite"
$env:SQLITE_DB_FILE=".\data\store.sqlite"
$env:FILE_STORAGE_PROVIDER="local"
$env:LOCAL_STORAGE_DIR=".\data\objects"
npm run db:migrate
npm run db:import-json
npm run db:import-app-state
npm run db:verify
npm run db:seed-admin
npm start
```

`db:migrate` 会创建正式业务表；`db:import-json` 仅在存在历史 `server/data/store.json` 时导入旧 本地联调数据；`db:import-app-state` 用于把早期 SQLite/PostgreSQL 的 `app_state` 兼容层数据迁入正式表；`db:verify` 会校验申请、明细、附件、正式发票文件、成员、消息、支付订单和批量数据的表计数一致性。`db:seed-admin` 默认创建：

```text
tenantId: default
accountId: owner
password: ChangeMe123!
```

可通过 `ADMIN_TENANT_ID`、`ADMIN_ACCOUNT`、`ADMIN_PASSWORD`、`ADMIN_DISPLAY_NAME`、`ADMIN_ROLE` 覆盖。平台发布账号只能使用受控种子命令创建：

以上默认账号和两个导入命令只用于本地开发。`NODE_ENV=production` 时，`db:import-json` 与 `db:import-app-state` 会由代码硬拒绝；`db:seed-admin` 不允许任何默认值，只允许显式创建 `platform_release_manager` 或 `platform_onboarding_reviewer`，且不会在输出中回显密码。

```powershell
$env:ADMIN_TENANT_ID='platform'
$env:ADMIN_ROLE='platform_release_manager'
npm run db:seed-admin
```

主体审核员同样只能通过受控种子命令在 `platform` 租户创建，角色为 `platform_onboarding_reviewer`。该角色只有主体申请查看、证据下载和审核权限，不能访问发票、客户、支付或税局凭证。

免费样票版还必须设置 `LEGAL_DOCUMENTS_FILE`，指向仓库外的法律文件清单。清单包含 `manifestVersion` 和 `documents`；`service_agreement`、`privacy_policy` 各且仅各一条，并提供正式版本、HTTPS 地址和原件 SHA256。文件缺失或校验字段无效时，开户接口 fail-closed。

正式环境必须配置：

```env
STORAGE_BACKEND=postgres
DATABASE_URL=postgres://...
REDIS_URL=rediss://...
FILE_STORAGE_PROVIDER=s3
S3_ENDPOINT=
S3_BUCKET=
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
FILE_SCAN_MODE=required
CLAMAV_URL=
```

生产环境会禁用 `X-Admin-Key` 和 `ADMIN_KEY` 登录方式，接收端必须使用后台账号密码登录。

接收端管理员可通过诊断接口查看数据底座状态：

```http
GET /admin/api/system/storage-health
GET /admin/api/system/data-integrity
```

这两个接口需要后台登录并具备 `audit.view` 权限，返回当前存储后端、正式表计数、是否仍存在历史 `app_state`、以及数据完整性检查结果。

开发者工具可直接访问 `127.0.0.1`。真机调试时，需要将
`config/api.js` 的 `baseUrl` 改成本机局域网 IP；正式上线必须使用已备案的 HTTPS 域名，并在微信公众平台配置请求域名。

### 查询顺序和额度

1. 用户输入简称时只更新表单，不自动请求企业 API。
2. 用户点击“查询企业”后才执行一次模糊搜索，并展示候选企业供人工选择。
3. 优先查询历史企业资料库，不扣企查查额度。
4. 未命中时查询 24 小时关键词缓存，不扣额度。
5. 仍未命中才请求企查查，并计入账号当日调用次数。
6. 企查查超时、网络不可用或密钥异常时，会退回本次额度；如果本地兜底库命中，会展示兜底候选并标记来源为 `fallback`。
7. 企查查返回空结果但本地兜底库命中时，仍会展示兜底候选，避免简称查询直接断链。
8. 每个账号默认每天最多调用企查查 200 次。
9. 每个账号每分钟最多发起 20 次企业搜索，防止自动化刷接口。
10. 查询按钮在请求期间禁用，防止连续点击产生重复调用。
11. 管理后台可增加当日额度、永久不限额、锁定和解锁账号。

手动增加的额度仅当天有效，第二天自动恢复默认 200 次。“永久不限额”跨天保留，但只取消每日限制，不取消每分钟安全限制。

业务 API 仅接受后端签发的 Bearer 会话令牌。`AUTH_MODE=demo` 只适合本地开发；公网部署必须切换为 `AUTH_MODE=wechat`。

### 配置真实企查查

复制 `server/.env.example` 为 `server/.env`，配置：

```text
COMPANY_PROVIDER=qcc
QCC_APP_KEY=你的AppKey
QCC_SECRET_KEY=你的SecretKey
ADMIN_KEY=本地开发排障密钥，内部试点登录不使用它
```

企查查密钥只保存在后端。小程序不能直接调用企查查，否则任何人都能提取密钥并消耗额度。

### 营业执照 OCR

本地联调默认返回一条模拟识别结果，用来验证“上传、校对、保存历史资料”的完整流程。
接入真实 OCR 时，将 `server/.env` 设置为：

```text
OCR_PROVIDER=remote
OCR_ENDPOINT=https://你的OCR代理接口
OCR_API_KEY=你的后端OCR密钥
```

本机 PaddleOCR 代理可直接使用已有后端远程 OCR 协议：

```powershell
.\Start-PaddleOCR.ps1
```

然后将 `server/.env` 改为：

```text
OCR_PROVIDER=remote
OCR_ENDPOINT=http://127.0.0.1:8791/ocr
OCR_API_KEY=local-paddleocr-dev-key
OCR_TIMEOUT_MS=45000
```

OCR 接口需要接收图片 Base64，并返回企业全称、统一社会信用代码和注册地址。识别结果不会自动入库，必须由用户校对确认。

#### PaddleOCR 离线迁移包

构建离线包时需要先准备 Python 3.12 x64 安装器，然后执行：

```powershell
.\Build-PaddleOCROfflinePackage.ps1 -PythonInstallerPath 'D:\installers\python-3.12.2-amd64.exe'
```

脚本会生成 `release/paddleocr-offline/`，其中包含 wheels、Python 安装器、PaddleOCR 模型缓存和 manifest。`release/` 不纳入 Git，作为迁移制品单独拷贝。

目标机拷贝项目和离线包后执行：

```powershell
.\Install-PaddleOCROffline.ps1
.\Start-PaddleOCR.ps1
```

安装脚本会创建 `.venv-ocr`，复制模型到 `server/tools/paddleocr_models/whl`，并把 `server/.env` 切到本地 OCR 代理。

生产环境不要把第三方 API 密钥直接写进小程序。建议由自己的后端或微信云函数保存密钥并转发请求，同时配置域名白名单、请求限流和日志脱敏。

## 小程序码接入

`services/miniprogram-code-service.js` 会向后端的
`POST /v1/wechat/miniprogram-code` 请求小程序码。请求示例：

```json
{
  "scene": "source=invoice",
  "page": "pages/invoice/index"
}
```

后端应使用真实小程序的 AppID 和 AppSecret 获取微信接口凭证，再调用微信小程序码接口，并返回可访问的图片地址：

```json
{
  "imageUrl": "https://your-domain.example.com/codes/invoice-entry.png"
}
```

AppSecret 只能保存在后端，不能写入小程序。扫码进入小程序后，如需自动登录业务账号，还需要后端通过微信登录流程建立用户标识与企业资料的绑定。游客 AppID 无法生成正式可用的小程序码。

## 批量开票本地联调

单张开票页顶部可以进入“批量开票”。本地联调版支持：

- 创建包含正确和错误数据的演示批次
- 逐张检查企业税号、商品名称、单位、数量、单价和税率
- 标记疑似重复发票
- 筛选全部、可提交、待修正和需留意任务
- 修改错误任务并重新计算整批金额
- 前后切换查看每张发票样票
- 批量二次确认并拆分为独立开票申请
- 已提交批次防止重复建单

批量提交成功后，后端会按每张票拆分为独立开票申请，保证每张票都有自己的申请编号、处理状态和正式发票回传记录。

单批最多 500 张。当前人工闭环主路径不启用微信支付；企查查、OCR、支付等第三方成本后续按生产集成单独核算。

## 开票接收工作台

浏览器访问：

```text
http://127.0.0.1:8787/issuer
```

输入租户 ID、后台账号和后台密码后进入。首次试点前请先执行 `npm run db:seed-admin` 创建企业管理员；`ADMIN_KEY` 只保留在折叠的本地开发入口中用于排障。工作台支持：

- SSE 实时接收新申请，断线时每 5 秒轮询兜底
- 按状态、企业名称、税号和申请编号筛选
- 单张和批量申请统一显示
- 认领锁定，防止不同开票员重复处理
- 对照购买方、销售方、商品、税率、税额和价税合计
- 查看和下载客户上传的合同、截图、PDF、TXT 等原始资料
- 一键复制税务系统所需字段
- 审核通过、退回并填写原因、标记开票失败并填写后续处理
- 主动发送客户消息，例如资料补充、审核说明和开票完成提醒
- 查看客户消息是否已读，便于判断客户是否收到退回或补充资料要求
- 填写正式发票号码和 PDF/OFD 地址后标记已开票
- 导出当前筛选结果为 UTF-8 CSV
- 保存操作人、操作时间和状态轨迹

建议开票流程：

1. 开票员认领任务。
2. 核对样票和结构化字段。
3. 将资料录入税务数字账户或企业开票系统。
4. 取得正式发票后，填写正式票号和文件地址。
5. 需要客户补资料时，直接在工作台发送消息。
6. 标记已开票，客户端会收到状态消息并可查询处理结果。

工作台只提供录入辅助，不模拟点击或绕过税务系统登录、认证和安全控件。本项目不做税务局非公开实时接口；税收分类编码、税率政策和会计科目按本地知识库维护，后续按年度或政策变更人工更新。

### 开票服务商 API 适配层

后端已经预留自动开票适配层，入口文件：

```text
server/src/invoice-issuer-adapter.js
```

当前支持三种模式：

```text
ISSUER_MODE=manual    默认人工模式，不会调用真实服务商
ISSUER_MODE=mock      Mock 自动开票，用于测试自动开票链路
ISSUER_MODE=provider  真实服务商模式，调用外部服务商 API
```

接收端工作台中，申请进入“待开票”状态后，可以点击：

- “提交服务商开票”
- “查询服务商状态”

`manual` 模式下会返回友好提示，不会误开票；`mock` 模式会生成明确的 `MOCK` 测试票号；`provider` 模式才会请求真实服务商。

真实服务商配置示例：

```text
ISSUER_MODE=provider
ISSUER_PROVIDER_NAME=你的开票服务商名称
ISSUER_PROVIDER_ENDPOINT=https://provider.example.com/api
ISSUER_PROVIDER_TOKEN=服务商访问令牌
ISSUER_PROVIDER_TIMEOUT_MS=10000
```

服务商接口约定：

```text
POST {ISSUER_PROVIDER_ENDPOINT}/invoices
GET  {ISSUER_PROVIDER_ENDPOINT}/invoices/{externalTaskId}
POST https://你的后端域名/issuer-provider/callback
```

回调请求需要携带：

```text
X-Issuer-Provider-Token: 与 ISSUER_PROVIDER_TOKEN 一致
```

服务商返回建议字段：

```json
{
  "status": "issued",
  "externalTaskId": "provider-task-001",
  "formalInvoiceNumber": "254420000000001",
  "formalInvoiceUrl": "https://provider.example.com/invoices/001.pdf",
  "failureCode": "",
  "failureMessage": ""
}
```

支持状态：

- `submitted`：已提交服务商
- `processing`：服务商处理中
- `issued`：已开具，系统会自动回填正式票号和文件地址
- `failed`：开票失败，系统会进入“开票失败待处理”并通知客户

幂等和防重复规则：

- 服务商返回 `submitted` 或 `processing` 后，系统会保存 `externalTaskId`。
- 服务商返回 `submitted` 或 `processing` 时必须提供 `externalTaskId`，否则系统会拒绝写入。
- 服务商返回 `issued` 时必须提供正式发票号码和发票文件地址，缺一不可。
- 存在 `externalTaskId` 且状态仍在处理中时，再次点击“提交服务商开票”会被拦截。
- 开票员应点击“查询服务商状态”，而不是重复提交。
- 服务商失败后可在人工修正资料后重新提交。
- 服务商成功后申请变为“已开票”，不能再次提交。

正式接入某家服务商时，只需要在适配器中补齐签名、字段映射、状态映射和回调验签，不需要重写小程序页面。

### VM 自动化开票 v2

当前版本提供本地 VM 自动化开票链路：后端维护 VM 池、任务、授权和字段清单；Windows VM 内运行 Agent，领取已授权的开票任务，并用 Playwright 优先录入，CSS/XPath、坐标和 OCR 锚点兜底。

最小本地流程：

```text
接收端审核通过
→ 发起 VM 自动开票
→ 老板通过企业微信或本地授权链接确认
→ VM Agent 领取任务
→ 税务局登录验证由老板完成
→ Agent 录入/预检并上传截图
→ 开票员在接收端二次确认
→ Agent 最终提交并回写票号和文件地址
```

本地启动 Agent：

```powershell
cd server
$env:AGENT_ID="vm-local-001"
$env:AGENT_TOKEN="local-vm-agent-token"
$env:SERVER_BASE_URL="http://127.0.0.1:8787"
$env:TAX_PORTAL_REGION="jiangsu-suzhou"
$env:TAX_PORTAL_URL="https://你的江苏税务局入口"
$env:HEADLESS="0"
npm run agent:start
```

本机 VM 联调分为两层：

```powershell
cd server
npm run test:local-vm
npm run vm:doctor
```

`test:local-vm` 会启动独立服务、真实 Agent 子进程和浏览器 fixture，验证任务库、`vmPool/vmAgents` 的 `busy → idle` 状态、任务领取、票号和正式 PDF 回写；不需要 Hyper-V 管理权限。`vm:doctor` 只检查真实 Hyper-V，本机用户需具备 `Hyper-V Administrators` 权限。真实本地 VM 内的 Agent 使用宿主机可访问的 `SERVER_BASE_URL`，不能填写 `127.0.0.1`；先完成 `precheck_only`，不允许连接真实税局提交。

VM 池配置：

```env
VM_PROVIDER=agent
VM_BASE_VHD_PATH=D:\vm-base\invoice-agent-base.vhdx
VM_SWITCH_NAME=Default Switch
VM_POOL_SIZE=2
VM_MEMORY_MB=4096
VM_CHECKPOINT_NAME=clean-agent-ready
VM_PROVISION_ENABLED=0
RPA_MODE=precheck_only
REAL_TAX_SUBMIT_ENABLED=0
OCR_ENDPOINT=http://127.0.0.1:8791/ocr
```

`VM_PROVIDER=agent` 表示使用已有 Windows VM 内的 Agent 接入，不创建 Hyper-V VM。需要自动克隆 VM 时再切到 `VM_PROVIDER=hyperv`；如果缺少 `Get-VM/New-VM` 等 Hyper-V 管理命令，`POST /issuer/api/vm-pool/provision` 只返回创建计划，不会假装创建成功。真实创建 VM 前需要准备 Base VHD，并显式设置 `VM_PROVISION_ENABLED=1`；真实点击税局最终提交前需要显式设置 `REAL_TAX_SUBMIT_ENABLED=1`。

自动化框架体检和 flow 校验：

```powershell
cd server
npm run automation:doctor
npm run automation:validate-flow
npm run automation:precheck
```

PDF 反向样本真实预检：

```powershell
cd server
npm run automation:sample-from-pdf -- "C:\path\to\issued-invoice.pdf"
npm run automation:sample-precheck -- "C:\path\to\issued-invoice.pdf"
```

该流程只把已开具 PDF 作为字段来源样本，生成 `pdf_reverse_sample` 申请，并进入真实税局预检链路。电子专票按票面字段校验，不再套用传统纸质专票的购买方地址电话、开户行和账号必填规则；依据为国家税务总局数电票公告中“票面基本内容”的口径。原发票号码只做来源审计，不会作为新开票结果回写。

后台接口：

- `GET /issuer/api/automation-preflight`：检查 VM、Agent、企业微信、OCR、flow、真实提交开关。
- `POST /issuer/api/automation-samples/pdf`：从已开具 PDF 生成真实预检用待开票申请。
- `GET /issuer/api/automation-flows/jiangsu-suzhou`：查看地区 flow。
- `POST /issuer/api/automation-flows/jiangsu-suzhou/validate`：校验 flow 版本、步骤、字段目标、坐标和断言。
- `GET /issuer/api/automation-jobs/{id}/evidence`：查看任务字段快照、预检截图、字段比对和步骤档案。

默认 `RPA_MODE=precheck_only`，Agent 跑到提交前截图和字段比对后停止。真实提交必须同时满足 `RPA_MODE=real_submit` 和 `REAL_TAX_SUBMIT_ENABLED=1`；提交后必须抓取或录入税局真实返回的发票号码，系统不会用 `AUTO-*` 或 PDF 原发票号码伪造成功结果。

企业微信授权配置：

```env
PUBLIC_BASE_URL=https://你的后端公网地址
WECOM_CORP_ID=企业微信CorpID
WECOM_AGENT_ID=应用AgentId
WECOM_SECRET=应用Secret
WECOM_OWNER_USERID=老板企业微信UserID
```

未配置企业微信时，系统会生成本地授权链接，方便先在内网试跑。Agent 不会绕过税务局扫码、人脸或短信验证；没有老板授权、税务局验证、字段预检和开票员二次确认时，不能回写开票成功。

### 微信支付

正式微信支付使用 API v3 小程序支付流程：

1. 小程序请求后端创建支付订单。
2. 后端调用微信支付 JSAPI 下单并签名。
3. 小程序调用 `wx.requestPayment`。
4. 微信支付服务器通知后端，后端验签并解密通知。
5. 只有后端订单状态为 `PAID`，批次才能提交。

正式配置：

```text
PAYMENT_MODE=wechat
WECHAT_PAY_MCH_ID=微信支付商户号
WECHAT_PAY_CERT_SERIAL=商户API证书序列号
WECHAT_PAY_PRIVATE_KEY_PATH=C:\安全目录\apiclient_key.pem
WECHAT_PAY_API_V3_KEY=32字节APIv3密钥
WECHAT_PAY_PLATFORM_CERT_PATH=C:\安全目录\wechatpay_platform.pem
WECHAT_PAY_PLATFORM_CERT_SERIAL=微信支付平台证书序列号
WECHAT_PAY_NOTIFY_URL=https://你的域名/v1/payments/wechat/notify
```

证书、私钥和 API v3 密钥不能放进小程序代码或 Git 仓库。真实支付模式不会自动降级为模拟支付，配置缺失时会明确失败。

正式版 Excel 导入建议使用统一模板，在后端解析后转换为批次任务。不要在小程序前端直接解析并提交大量数据，以免低端手机卡顿或网络中断导致批次不完整。

## 结构说明

- `components/invoice-preview/`：所有票据类型共用的样票组件
- `pages/invoice/`：页面展示和用户交互
- `pages/invoice/lazy-draft-controller.js`：懒人开票入口的前端解析、草稿回填和页面状态
- `pages/batch/`：批量导入、校验、逐张预览和拆单提交
- `services/`：企业查询接口适配
- `config/`：环境和 API 配置
- `utils/invoice-types-config.js`：票据类型单一数据源
- `utils/`：金额计算、字段校验和质量检查
- `server/src/`：后端接口、限流、资料库和供应商适配
- `server/src/invoice-draft-service.js`：统一开票草稿解析服务，文字/OCR/附件摘要均走项目检索和政策库锁定税率
- `server/public/admin.html`：额度管理后台
- `server/public/issuer.html`：开票接收工作台
- `server/src/invoice-request-service.js`：开票申请、状态流转、审计和 CSV 输出
- `server/src/invoice-job-service.js`：正式开票任务、幂等提交、同步、重试和人工完成
- `server/src/exception-task-service.js`：异常分类、后台处理建议和异常任务队列
- `server/src/rbac-service.js`：后台登录、成员、角色和权限骨架
- `server/src/client-message-service.js`：客户端消息、已读回执和状态通知
- `server/src/invoice-issuer-adapter.js`：开票服务商 API 适配层、Mock 自动开票和服务商回调
- `server/src/db/sqlite-store.js`：SQLite 运行期存储、历史 JSON/app_state 导入和正式表读写
- `server/src/db/postgres-store.js`：PostgreSQL 运行期存储、正式表读写和生产配置入口
- `server/src/db/normalized-store-schema.js`：核心集合到正式业务表的映射、派生明细/检查表计数
- `server/src/file-storage-service.js`：统一文件对象服务，本地 local provider，预留 S3 兼容对象存储
- `server/src/file-scan-service.js`：文件扫描策略，支持 disabled、warn 和 required 模式
- `server/src/tenant-ops-service.js`：租户设置、邀请和客户归属管理
- `server/src/http-utils.js`：JSON、multipart、响应和文件输出公共层
- `services/message-service.js`：小程序消息中心接口封装
- `server/data/`：本机运行数据目录，不随项目交付；如带有历史 `store.json`，可通过 `npm run db:import-json` 导入正式表

这样的分层可以避免后续接入真实 API 时重写页面，也方便继续增加 OCR、草稿保存和正式提交功能。

## 测试

在 PowerShell 中执行：

```powershell
cd server
npm test
```

快速冒烟可执行：

```powershell
cd server
npm run smoke
```

测试覆盖：

- 13 种票据均可生成对应样票
- 税率、必填项、金额和购买方/销售方冲突校验
- 正式模式配置缺失时阻断启动
- 登录、租户隔离、企业查询额度和管理员解锁
- 懒人开票交易说明解析、缺失字段提示和草稿生成
- 批量拆单提交、防重复建单和结果回看
- 单张申请入队、批量拆单、租户隔离、开票员认领冲突和正式发票回传防呆
- 服务商适配层的未审核拦截、Mock 开票、重复提交拦截
- 成熟化底座：SQLite 正式表持久化、app_state/JSON 迁移、对象文件上传下载、后台密码登录、RBAC 成员、客户补资料、正式开票任务接口
- 接收端主动消息、客户端未读数、已读回执和跨租户隔离
- 准生产加固：multipart 上传、文件扫描 required 阻断、租户设置、邀请、客户归属、文件预览和跨租户拒绝

微信端还应在开发者工具中至少回测以下票样：

- 超长购买方和销售方名称
- 增值税专用发票的银行及地址信息
- 机动车票的 VIN 和车辆型号
- 火车票、航空行程单和出租车票
- 超大金额的大写金额换行
- 批量票样在不同手机宽度下的缩放

## 上线前检查清单

### 必须完成

- 使用正式小程序 AppID，开启 `AUTH_MODE=wechat`
- 将 `config/api.js` 改为已备案并加入微信白名单的 HTTPS API 域名
- 使用 `npm run db:seed-admin` 初始化企业管理员，生产环境不要启用 `ADMIN_KEY`
- 接入真实企业查询或合规数据源，并确认字段使用授权
- 接入真实 OCR，增加图片大小、格式和频率限制
- 接入微信支付商户号、证书、回调验签和退款流程
- 接入真实开票服务商，并实现开票状态查询、失败重试和红冲流程
- 生产设置 `STORAGE_BACKEND=postgres`、`DATABASE_URL`、`REDIS_URL`，并完成数据库备份策略
- 生产设置 `FILE_STORAGE_PROVIDER=s3` 和 S3 兼容对象存储，正式发票文件禁止只保存在本地磁盘
- 生产设置 `FILE_SCAN_MODE=required`、`CLAMAV_URL`，正式发票文件上传前必须通过扫描
- 对身份证号、银行账号、地址和发票文件进行加密、脱敏和访问审计
- 配置日志轮转、数据库备份、监控告警和灾难恢复
- 完成隐私政策、用户协议、第三方信息共享说明和数据保留规则

### 建议完成

- 增加企业成员、管理员、开票员和审核员角色
- 批量导入改为后端解析 Excel，并支持错误行下载
- 增加草稿、撤回、审批、红字发票和冲销流程
- 为支付通知和开票回调增加幂等键及人工补偿后台
- 将随机演示发票号码改为明确的样票编号，避免与真实号码混淆
- 增加灰度环境和生产环境配置，禁止生产环境回退到本地模拟供应商

## 已知限制

- 当前票面是业务确认样票，不是国家税务总局正式版式文件。
- 小程序码接口仍需要正式 AppID 和后端微信接口实现。
- 本地联调数据保存在单机 JSON 文件中，不适合并发部署。
- 企业查询、OCR 和微信支付均提供了真实接口适配层，但能否使用取决于对应服务商资质、合同和生产配置。
- 开票服务商适配层已预留，但真实开票必须等客户确定服务商、授权方式、接口合同和生产配置后才能启用 `ISSUER_MODE=provider`。
