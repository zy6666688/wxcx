# Sample-only 云侧备份与恢复硬约束

生产 PostgreSQL 连通性探针只执行 `SELECT 1`、`pg_stat_ssl`、typed schema 和当前 store 一致性读取；迁移必须由发布步骤显式执行，探针不得创建或删除租户、申请等业务记录。

备份与恢复作业运行在受控运维执行器，不进入微信云托管应用镜像。生产必须配置：

- `POSTGRES_TOOL_IMAGE`、`MINIO_MC_TOOL_IMAGE`：完整 `repository@sha256:<64hex>`，禁止 tag 或 `latest`。
- `DATABASE_URL` / `RESTORE_DATABASE_URL`：包含 `sslmode=verify-full`。
- `PGSSLROOTCERT` / `RESTORE_PGSSLROOTCERT`：执行器上真实存在的 CA 文件；脚本只读挂载到工具容器。
- `PITR_LATEST_RECOVERY_POINT_AT`、`PITR_EVIDENCE_REF`：云数据库控制面导出的最近恢复点与不可变证据引用。备份报告按 `RPO_TARGET_MINUTES`（默认 15）计算并阻断超标或缺证据任务。
- `BACKUP_S3_ENDPOINT=https://cos.ap-guangzhou.myqcloud.com`、`BACKUP_S3_BUCKET`、`BACKUP_S3_ACCESS_KEY_ID`、`BACKUP_S3_SECRET_ACCESS_KEY`：备份域必须同时与上海生产 COS 的 Bucket 和凭证隔离；脚本不再用生产 COS 凭证写入或读取备份。
- `RTO_TARGET_MINUTES`：恢复演练目标，默认 120；恢复报告记录开始、结束、耗时和实测分钟数。

恢复对象不得写入生产或备份 Bucket。恢复作业必须单独配置：

- `RESTORE_S3_ENDPOINT`
- `RESTORE_S3_BUCKET`
- `RESTORE_S3_ACCESS_KEY_ID`
- `RESTORE_S3_SECRET_ACCESS_KEY`

恢复 Bucket 必须同时区别于生产 Bucket 和备份来源 Bucket，凭证不得复用生产对象存储凭证。恢复数据库名必须包含 `restore`、`drill`、`temp` 或 `tmp`，并设置 `RESTORE_CONFIRM_ISOLATED=1`。

受控入口为 `.github/workflows/ops-sample-only-production.yml`。它与首次初始化及正式发布共用 `production-sample-only-data-plane` 并发锁；备份必须传入当次腾讯云控制面 PITR 时间和不可变证据引用，恢复必须显式指定不可变 `s3://` 备份包。不得从应用容器内执行灾备，也不得把 Docker socket 暴露给常驻云托管实例。

对象存储在线探针无论下载、元数据或匿名访问检查在哪一步失败，都会在 `finally` 中尝试删除探针对象，并在输出的 `cleanup` 中报告删除及缺失复核结果。任何清理失败都会使探针失败并阻止发布。

本期不部署 VM、Agent、税局凭证、真实开票或支付组件。
