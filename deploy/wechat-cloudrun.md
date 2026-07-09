# 微信云托管 sample-only 生产发布

本期微信云托管只承载 `PRODUCT_MODE=sample_only` 的 Node 服务。税局 VM/Agent、真实开票、红冲、支付、税控写入和正式文件均不部署。现有 typed PostgreSQL repository、Redis、私有对象存储和外部 ClamAV 保持不变。

## 唯一发布边界

- 生产只能由 [release-sample-only.yml](../.github/workflows/release-sample-only.yml) 发布。控制台直接部署、手工修改生产版本环境变量、手工切流量均不属于受支持路径。
- 发布主体是一次构建出的三个产物：小程序 sample-only staging 包、sample-only issuer bundle、sample-only 最小运行镜像。full 构建和自托管 Dockerfile 不得进入该流程。
- 云托管只接收 `repository@sha256:<digest>` 形式的不可变镜像。tag 仅用于推送，不能用于创建云版本。
- 正式证据按 COS `versionId` 和归档 SHA-256 下载；运行中不在线替换证据。
- 生产服务须先有且仅有一个 100% 流量的受控稳定版本，且没有进行中的灰度单。首次创建服务属于单独的零公网流量基础设施变更；条件不满足时发布助手直接失败，不猜测或覆盖现有版本。

## GitHub Environment 配置

`production-sample-only` Environment 至少配置以下 Variables：

- `MINIPROGRAM_API_BASE_URL`、`PUBLIC_API_HOST`、`ADMIN_HOST`
- `CLOUDBASE_ENV_ID`、`CLOUDBASE_SERVICE_NAME`
- `TCR_IMAGE_REPOSITORY`
- `SAMPLE_ONLY_EVIDENCE_OBJECT_VERSION`
- `SAMPLE_ONLY_POSTGRES_CA_SHA256`、`SAMPLE_ONLY_REDIS_CA_SHA256`
- `SAMPLE_ONLY_S3_BUCKET`、`SAMPLE_ONLY_S3_REGION`（必须为 `ap-shanghai`；endpoint 由流水线固定为 `https://cos.ap-shanghai.myqcloud.com`）

至少配置以下 Secrets：

- `SAMPLE_ONLY_EVIDENCE_BUNDLE_URL`、`SAMPLE_ONLY_EVIDENCE_BUNDLE_SHA256`
- `OFFICIAL_SAMPLE_BUNDLE_SHA256`、`LAUNCH_APPROVALS_SHA256`、`WECHAT_PRODUCTION_EVIDENCE_SHA256`
- `CANDIDATE_GATEWAY_AUTHORIZATION`
- `TENCENT_SECRET_ID`、`TENCENT_SECRET_KEY`、`TENCENT_SECURITY_TOKEN`（短期 CAM 凭证）
- `TCR_USERNAME`、`TCR_PASSWORD`
- `SAMPLE_ONLY_DATABASE_URL`、`SAMPLE_ONLY_POSTGRES_CA_PEM`
- `SAMPLE_ONLY_REDIS_URL`、`SAMPLE_ONLY_REDIS_CA_PEM`
- `SAMPLE_ONLY_S3_ACCESS_KEY_ID`、`SAMPLE_ONLY_S3_SECRET_ACCESS_KEY`
- `SAMPLE_ONLY_CLAMAV_URL`
- `WECHAT_APP_ID`、`WECHAT_APP_SECRET`
- `PLATFORM_RELEASE_PASSWORD`（账号 ID 使用 Variable `PLATFORM_RELEASE_ACCOUNT`）

`production-sample-only-promotion` 是独立的第二审批 Environment。它只配置提升阶段需要的域名、CloudBase 服务、短期 CAM、网关认证和发布经理账号，不依赖候选 Job 的隐式环境状态。候选验证通过后，提升 Job 必须经过该 Environment 审批；发布 workflow 不提供“仅留下 0% 候选并成功结束”的开关。

`production-sample-only-bootstrap` 仅用于一次性空数据面验收和双平台账号初始化。它与正常发布共用 `production-sample-only-data-plane` 并发锁：先迁移并对 live PostgreSQL/COS 做空检查，再分别创建 `platform_release_manager`、`platform_onboarding_reviewer`。正常发布只做向前迁移和 live 不变量检查，不重复要求业务库为空，也不重复 seed 账号。

证据归档还必须包含 v2 `wechat-production-config.json` 及其引用的 AppID 绑定截图、认证审核材料和合法域名截图。清单必须把正式 AppID、`MINIPROGRAM_API_BASE_URL`、`PUBLIC_API_HOST`、独立的 `ADMIN_HOST`，以及 request/upload/download 三类合法域名绑定到实际文件 SHA-256；来源控制台只允许 `https://mp.weixin.qq.com`。微信主体负责人和平台发布复核人必须分别位于 `WECHAT_SUBJECT_REVIEWER_ALLOWLIST`、`WECHAT_RELEASE_REVIEWER_ALLOWLIST`，人员不得相同，且各自签字 PDF 要绑定同一 `attestedContentSha256`。流水线再用 `WECHAT_PRODUCTION_EVIDENCE_SHA256` 在包外锁定整个清单。该校验只复核受控文件和配置；无法取得独立签字或包外锚时 fail closed，不会调用微信 token API 伪装在线认证。

PG/Redis CA 不是业务密钥，但仍按受控输入处理。流水线将换行规范化为 LF、要求每项恰好一个可解析的 PEM 证书，再核对对应 SHA-256。证书随后进入同一个不可变镜像：

- `/app/server/production-evidence/runtime-ca/postgres-ca.pem`
- `/app/server/production-evidence/runtime-ca/redis-ca.pem`

云端和流水线内的 `PGSSLROOTCERT`、`REDIS_CA_FILE` 都固定指向这两个路径；不依赖 runner volume，也不依赖实例本地临时文件。CA 变化必然产生新的镜像 digest。

## 云资源与网络

- 地域固定 `ap-shanghai`；云托管服务与 PostgreSQL、Redis 处于可访问的受控 VPC 网络。
- API 自定义域名仅映射 `/v1/*`、`/health`、`/healthz` 和必要的 `/readyz`；后台独立域名仅映射 `/admin*`、`/issuer*` 及其静态资源。
- 后台域名先经过云网关认证、来源限制和限流，再进入应用登录/RBAC。默认服务域名不得承载公众生产流量。
- 容器端口固定 `8787`，`LOG_TO_FILE=0`，日志只写 stdout/CLS。容器内没有 Docker CLI、Docker socket 或备份工具。
- PostgreSQL 使用实际 TLS 和 CA 校验；Redis 使用 `rediss://` 和 CA 校验；对象存储必须私有且使用服务端加密；ClamAV 失败时上传 fail-closed。生产 `/readyz` 还会以短超时、短缓存执行 COS 签名只读探针和 ClamAV 干净文件探针，任一实时依赖不可用即返回 503；EICAR 拒绝与 COS 写入/SSE/匿名访问检查仍保留在发布门禁中。
- PostgreSQL 客户端不会只信任环境变量名称：应用、迁移探针、空库检查和灾备核对都会显式读取挂载 CA，向 `pg` 注入 `rejectUnauthorized=true` 与数据库主机名，并再通过 `pg_stat_ssl` 核对实际 TLS 协议和密码套件。

## 备份和隔离恢复

- 受控入口为 [ops-sample-only-production.yml](../.github/workflows/ops-sample-only-production.yml)，与 bootstrap、release 共用 `production-sample-only-data-plane` 并发锁；常驻云托管镜像不包含 Docker CLI、备份脚本或 Docker socket。
- 上海生产 COS、广州备份 COS、隔离恢复 COS 必须使用三套不同 Bucket 和凭证。备份/恢复脚本会再次校验，不能只依赖 workflow 配置。
- 每次备份必须从腾讯云控制面取得当次 `PITR_LATEST_RECOVERY_POINT_AT` 和不可变 `PITR_EVIDENCE_REF`；报告复算并要求 RPO 不超过 15 分钟。
- 每次恢复必须指向名称明确含 `restore/drill/temp/tmp` 的独立 PostgreSQL，并使用独立 COS；报告核对数据库快照、对象数量/字节/hash，实测 RTO 不超过 120 分钟。
- `prod:check:sample-only` 只接受最近 24 小时的合格备份和最近 30 天的合格恢复报告，手工空报告不计入。

## 发布如何绑定云版本

发布助手位于 `deploy/cloudbase-release/`，锁定腾讯云 TCBR Node SDK。它从进程环境读取短期 CAM 凭证，不执行 `tcb login`，也不把 SecretId、SecretKey、Token、数据库 URL、Redis URL、微信 Secret 或对象存储密钥放入命令行参数或日志。

候选阶段固定执行：

1. 校验签字证据、税码、样票 bundle、正式微信配置证据、CA 哈希和所有生产配置。
2. 运行完整回归与 sample-only 循环门禁，构建并审计三个产物。
3. 推送镜像并从 TCR 解析不可变 digest；再拉取同一 digest，执行向前迁移、PostgreSQL/Redis/COS/ClamAV、双平台账号与禁止数据不变量检查和严格门禁。空库检查只属于一次性 bootstrap，不属于常规发布。
4. 通过 TCBR `UpdateCloudRunServer` 以 `ReleaseType=GRAY` 创建候选版本，同时提交完整 `EnvParam`、端口和不可变镜像。
5. 反查 `DescribeReleaseOrder`、`DescribeCloudRunServerDetail` 和 `DescribeVersionDetail`，确认：
   - 稳定版本 100%，候选版本 0%；
   - 候选 `ImageUrl` 与本次不可变镜像完全一致；
   - 云版本 `EnvParams` 规范化 SHA-256 与本次 `runtime.env` 一致；
   - 端口为 8787。
6. 使用版本专属 HTTPS origin 验证 `/health` 的就绪状态、`modes.product=sample_only` 和 `deployment.imageDigest`，并与 TCBR 控制面反查的镜像 digest 精确比对。
7. 经后台云网关实际完成登录、读会话、错误 Origin、缺失 CSRF、正确 CSRF 和注销重放测试，证明网关完整透传 `Set-Cookie`、`Cookie`、`Origin`、`X-CSRF-Token`，且未带网关认证时不可达。报告只保留检查布尔值、时间和后台域名，不写 cookie、token 或密码。
8. 只上传脱敏 release state 和网关 smoke JSON：版本名、镜像 digest、环境变量哈希、任务/请求 ID、验证时间和检查布尔值；不包含环境变量值或登录凭证。

提升阶段由第二个 `production-sample-only-promotion` Environment 审批触发：

1. 下载并核对 release state 文件 SHA-256。
2. 再次通过 TCBR API 反查候选版本、0% 流量、镜像和环境变量哈希，并再次检查版本专属 `/health`。
3. 使用 TCBR `ReleaseGray` 将已核验候选提升为 100%，随后再次反查只有该版本承载正流量。
4. 公网 `/health` 必须返回 sample-only 就绪；镜像一致性继续以提升前后的 TCBR 控制面结果为准。健康检查失败时，流水线调用 `SubmitServerRollback` 恢复 release state 中记录的原稳定版本；回滚失败会以严重发布事故明确失败，不会显示成功。

当前 CloudBase CLI v3 的 `cloudrun deploy --imageUrl --traffic` 和 `cloudrun traffic promote` 是有效命令，但 CLI 部署入口不能为本流程证明“本次完整 runtime 环境已绑定到候选版本”，而 `tcb login --apiKey...` 会把凭证放入进程参数。因此生产流水线使用同一官方 TCBR OpenAPI 完成提交和反查，不依赖 CLI 登录态。

## 明确失败的情况

以下任一条件出现，候选保持 0% 或流程在创建候选前结束：

- 正式样票 v2、税码、政策签字、数据隔离、微信或云基础设施证据缺失；
- 证据对象版本、归档哈希、bundle 哈希或 CA 哈希不一致；
- 云服务已有灰度发布，或不存在唯一的 100% 稳定版本；
- 云端镜像不是本次 digest，云端环境哈希不一致，或候选流量不为 0%；
- 版本专属或公网 `/health` 未返回 sample-only 就绪，或 TCBR 控制面返回的镜像 digest 与本次发布不一致；
- PostgreSQL/Redis 实际 TLS、COS、ClamAV、空库/禁止数据检查或恢复演练失败；
- TCBR API 无法返回足以证明镜像、版本环境和流量状态的数据。

此时不得改用控制台手工补环境变量或切流量。应修复输入、证据或平台状态后重新从同一 workflow 发布。

## 官方接口依据

- [CloudBase CLI 镜像部署与灰度参数](https://docs.cloudbase.net/en/cli-v1/cloudrun/deploy)
- [CloudBase CLI 灰度流量管理](https://docs.cloudbase.net/en/cli-v1/cloudrun/traffic)
- [云托管环境变量按版本配置](https://docs.cloudbase.net/en/run/deploy/configuring/environment/envs)
- [TCBR UpdateCloudRunServer](https://cloud.tencent.com/document/api/1243/75709)
- [TCBR ReleaseGray](https://cloud.tencent.com/document/product/1243/75872)
- [TCBR DescribeServerManageTask](https://cloud.tencent.com/document/product/1243/76021)
- [CloudBase 自定义域名](https://docs.cloudbase.net/run/deploy/networking/custom-domains)
