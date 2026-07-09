# 生产部署

sample-only 首发优先使用[微信云托管](./wechat-cloudrun.md)。下列 Docker Compose 流程仅作为自建主机备选，不适用于微信云托管。

## 自建主机备选

1. 在 Ubuntu 24.04 安装 Docker Engine 和 Compose，开放 80/443，将域名解析到应用机。
2. 复制 `deploy/.env.production.example` 为仓库根目录 `.env`，复制 `server/.env.production.example` 为 `server/.env.production.local`，只在服务器填写真实 VPC 地址和密钥。
3. 为生产单独创建 RDS PostgreSQL 库与账号、Tair/Redis 命名空间和私有 OSS Bucket/前缀，只开放应用机所在 VPC；OSS 禁止公共访问并开启版本控制和服务端加密。
4. 从准生产晋级同一应用镜像 digest，并填写应用、Caddy、ClamAV 的 `sha256:` digest。禁止直接执行全量 `docker compose up`：公网 Caddy 必须先停止，仅在私网启动 app/ClamAV，严格门禁通过后才允许启动 Caddy。使用第 8 步的受控发布脚本完成这一顺序。生产 Compose 禁止现场 build、可变标签和 `latest`。
5. 为生产单独创建 PostgreSQL 数据库和最小权限账号，不得指向开发 SQLite 或旧的 JSON 数据。在 app 容器只执行 `docker compose -f docker-compose.production.yml exec app npm run db:migrate`；生产部署流程禁止执行 `db:import-json` 和 `db:import-app-state`。
6. 通过受控 secret 分两次运行 `npm run db:seed-admin`：一个独立账号使用 `ADMIN_TENANT_ID=platform` 和 `ADMIN_ROLE=platform_release_manager`，另一个独立账号使用 `ADMIN_TENANT_ID=platform` 和 `ADMIN_ROLE=platform_onboarding_reviewer`。两者不得共用 `ADMIN_ACCOUNT` 或密码，不预置客户租户。
7. 先执行 `sh deploy/ops.sh backup`，从输出取得本次 `backupUri`，再为演练创建全新的临时数据库，并执行 `RESTORE_BACKUP_URI=s3://备份Bucket/前缀/production-时间 RESTORE_DATABASE_URL=postgresql://.../invoice_restore_drill RESTORE_OBJECT_PREFIX=restore-drill/日期 sh deploy/ops.sh restore`。也可继续用 `RESTORE_BACKUP_DIR=/绝对路径` 恢复本地备份。脚本仅在一次性运维容器中挂载 Docker socket，常驻 app 和 ClamAV 代理都不持有该权限。
8. UAT 前核对新库的申请、正式文件、自动化任务、Agent、终端、VM、执行许可和税局凭证均为零。两个平台账号创建完成且备份恢复演练通过后，执行 `sh deploy/release-sample-only.sh`。脚本先停止 Caddy，只启动私网 app/ClamAV，运行迁移、严格样票门禁和外部依赖预检；全部通过后才启动 Caddy并做 HTTPS 复检，复检失败会立即停止 Caddy。任一失败均不得开放新建或编辑。
9. 将 `sh deploy/ops.sh backup` 加入每日定时任务，将 `docker compose -f docker-compose.production.yml exec -T app npm run monitor` 加入每分钟调度；每月至少一次使用全新的临时数据库执行恢复演练。恢复脚本拒绝生产数据库原址，并核对迁移版本、申请数量/金额、正式票号、文件、审计、自动化任务和对象内容 hash。
10. 当前生产固定为 `PRODUCT_MODE=sample_only`：不得安装或注册 Agent，不得绑定税务终端，不得录入税局账号、密码、短信、人脸或证书资料，也不得启用任何租户自动化策略。门禁要求数据库中不存在任何 Agent、终端、VM、自动化任务、签发任务或执行许可记录；所有 UAT 申请必须冻结为 `productMode=sample_only`，且不得出现 `queued/submitting/issued`。

Windows Agent、阶段 A、真实蓝红票证据和 `RPA_MODE=real_submit` 仅属于未来 `PRODUCT_MODE=full` 发布流程。切换 full 前必须另行完成正式价格、支付、授权、税务/法务书面结论和真实票证据；不得沿用 sample-only 申请直接开票。

云侧必须由运维确认：RDS 开启连续备份/PITR（RPO 15 分钟、RTO 2 小时）；Tair 使用 `rediss://` 和 CA；生产 OSS 与跨账号备份 Bucket 分离，均禁止匿名访问，并开启版本控制、服务端加密、生命周期和跨账号复制。`S3_BACKUP_URI` 不得指向生产 Bucket，脚本会硬阻断同 Bucket 备份。

样票版始终保持 `RPA_MODE=precheck_only`、`REAL_TAX_SUBMIT_ENABLED=0`、`VM_PROVISION_ENABLED=0`、`TAX_CONTROL_REPORT_ENABLED=0` 和 `PAYMENT_MODE=disabled`。缺正式微信认证、法律文件、税码目录、官方样票证据、合规审批、生产基础设施或灾备证据时，`prod:check:sample-only` 失败是正确结果。
