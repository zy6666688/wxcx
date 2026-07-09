# 生产证据目录

此目录仅由发布负责人在服务器上填充，业务签字件、税局原件及真实票据不得提交到 Git。自建 Compose 以只读方式挂载到 `/app/server/production-evidence`；微信云托管由 CI 校验后注入同一路径的不可变镜像。

## 正式微信生产配置（样票版必需）

将仓库外受控生成的 `wechat-production-config.json` 及其引用文件放入证据归档，禁止把真实控制台材料提交 Git。生产同时配置 `WECHAT_PRODUCTION_EVIDENCE_FILE` 和该 JSON 原始字节的包外 `WECHAT_PRODUCTION_EVIDENCE_SHA256`。清单结构为：

```json
{
  "manifestVersion": 2,
  "evidenceClass": "formal_wechat_production_configuration",
  "productMode": "sample_only",
  "appId": "wx0000000000000000",
  "miniprogramApiBaseUrl": "https://api.example.cn",
  "publicApiHost": "api.example.cn",
  "adminHost": "admin.example.cn",
  "sourceConsoleOrigin": "https://mp.weixin.qq.com",
  "legalDomains": {
    "request": ["https://api.example.cn"],
    "upload": ["https://api.example.cn"],
    "download": ["https://api.example.cn"]
  },
  "evidenceFiles": {
    "appIdBindingScreenshot": { "path": "wechat/app-id.png", "sha256": "64位SHA-256" },
    "legalDomainsScreenshot": { "path": "wechat/legal-domains.png", "sha256": "64位SHA-256" },
    "certificationEvidence": { "path": "wechat/certification.pdf", "sha256": "64位SHA-256" }
  },
  "attestedContentSha256": "未包含两份签字块时的清单内容哈希",
  "certification": {
    "status": "approved",
    "role": "wechat_subject_owner",
    "reference": "微信认证审核编号",
    "reviewedBy": "主体负责人",
    "reviewedAt": "2026-07-20T10:00:00+08:00",
    "attestedContentSha256": "与顶层完全相同",
    "signedApprovalFile": "wechat/subject-owner-approval.pdf",
    "signedApprovalSha256": "64位SHA-256"
  },
  "configurationReview": {
    "role": "platform_release_reviewer",
    "reference": "正式配置复核编号",
    "reviewedBy": "发布复核人",
    "reviewedAt": "2026-07-20T10:30:00+08:00",
    "attestedContentSha256": "与顶层完全相同",
    "signedApprovalFile": "wechat/release-review-approval.pdf",
    "signedApprovalSha256": "64位SHA-256"
  }
}
```

三个域名数组按当前最小生产面都只能包含正式 API origin，后台域名不得进入小程序合法域名。截图只接受真实 PNG/JPEG，认证材料可为 PNG/JPEG/PDF；扩展名、文件签名、相对路径和 SHA-256 均会复算。主体负责人和发布复核人必须是不同人员，分别位于 `WECHAT_SUBJECT_REVIEWER_ALLOWLIST`、`WECHAT_RELEASE_REVIEWER_ALLOWLIST`，两份签字 PDF 必须共同绑定顶层 `attestedContentSha256`。该门禁不调用微信 token API，也不能仅凭自填 JSON 代替微信后台截图、认证审核材料和双人签字。

## 1. 法律文件（样票版必需）

将 `legal-documents.json` 放在本目录。清单必须包含非空 `manifestVersion`，并为 `service_agreement`、`privacy_policy` 各提供且仅提供一条当前版本、HTTPS 地址和 64 位原件 SHA-256。服务端不会生成或补写这些值。

## 2. 正式套餐表（仅 full 模式）

将 `subscription-plans.json` 放在本目录。必须且只能有三档，金额使用整数分，并包含：

```json
{
  "version": "签字版本",
  "approvalReference": "审批单/签字表编号",
  "approvalDocumentSha256": "签字凭证文件的64位SHA-256",
  "approvedBy": "业务负责人",
  "approvedAt": "ISO-8601时间",
  "currency": "CNY",
  "plans": [
    { "id": "basic", "name": "基础版", "monthlyPriceFen": 0, "invoiceQuota": 0 },
    { "id": "pro", "name": "专业版", "monthlyPriceFen": 0, "invoiceQuota": 0 },
    { "id": "enterprise", "name": "企业版", "monthlyPriceFen": 0, "invoiceQuota": 0 }
  ]
}
```

占位的 `0` 会被门禁拒绝，必须替换为已签字的正式价格和额度。

## 3. 税收分类目录

由内部税务人员从授权电子发票服务平台导出当前全量原始文件，不得使用已废止的历史附件或手工转造 CSV。原始导出、版本截图、候选目录和证据清单必须放在同一个受控证据目录内；将 `TAX_CLASSIFICATION_CATALOG_FILE` 指向其中尚不存在的 `tax-classification-catalog.candidate.json`，再执行：

```text
npm run tax-catalog:import -- <原始导出文件> --version=<平台显示版本> --source-url=<chinatax.gov.cn地址> --exported-at=<ISO时间> --operator=<经办人> --version-screenshot=<版本截图> --evidence-manifest=<tax-classification-catalog-evidence.json>
```

候选文件验证通过后才能连同证据清单、原始文件和版本截图一起晋级为只读生产证据挂载，不提交 Git。生产同时配置 `TAX_CLASSIFICATION_CATALOG_FILE` 和 `TAX_CLASSIFICATION_CATALOG_EVIDENCE_MANIFEST_FILE`；门禁会从清单解析受控目录内的相对路径并复算三个实际文件哈希。任一非空无效行、冲突编码、唯一编码数量小于 1001、版本/来源/内容绑定变化、缺失经办人或导出时间都会失败。导入器拒绝覆盖既有候选和证据清单。

导入器输出的是待签字候选清单，不能直接用于生产。税务负责人复核后须将证据清单晋级为 `manifestVersion: 2`，计算顶层 `attestedContentSha256`，并增加 `taxOwnerAttestation: { role: "tax_catalog_owner", reference, approvedBy, approvedAt, attestedContentSha256, signedApprovalFile, signedApprovalSha256 }`。生产还必须配置该 v2 清单原始字节的包外 `TAX_CLASSIFICATION_EVIDENCE_SHA256`，并将签字人列入 `TAX_CATALOG_OWNER_ALLOWLIST`；v1、无签字或包内自述哈希均不能放行。

## 4. 官方样票

在 `official-sample/` 下放置 v2 `manifest.json`、官方原件、逐变体同尺寸 PNG 和逐变体坐标文件；manifest 必须声明 `evidenceClass: "official_signed"`，所有证据文件引用必须使用 `official/` 前缀。`candidate/`、`*.candidate.*`、绝对/越界路径及通过符号链接逃出证据根目录的引用都会被拒绝。36 个非空验收 fixture 必须直接放在 manifest 的 `acceptanceFixtures[]` 中并由证据包哈希冻结。证据必须覆盖代码计算出的 14 个可见票种、22 个场景和 9 个模板族，不能由 manifest 自行缩减范围。

`capabilities` 必须恰好覆盖代码派生的 35 个唯一 `invoiceType + businessScenario` 能力；`templates` 和验收 fixture 必须恰好覆盖 36 个实际票面变体。额外的一项来自 `数电票（通行费）::normal` 的 `taxed`/`non_taxed` 双变体；`数电票（普通）::toll` 仍是独立的单一产品能力。出租车首期只能使用 `regionKey: "CN-32"` 的江苏 `127×44mm` 变体，其他地区不得复用该票面；卷票固定为 `76×177.8mm`。

清单顶层必须绑定税务负责人签署的 35 项字段交叉表 JSON 和签章 PDF，并记录二者 SHA-256。交叉表 JSON v1 顶层必须记录 `signedBy/signedAt`；签章 PDF 的哈希由 manifest 和 `humanAttestation` 后置绑定，交叉表本身不得反向包含 PDF 哈希，以免形成循环哈希。交叉表每行必须包含 `coverageKey/coverage/templateVariants/officialInvoiceType/sourcePage/pageSizeMm/applicableRegions/selectionCondition/forbiddenFieldPaths/scenarioFieldConclusion/fields`；每个字段映射必须包含 `fieldPath/officialTarget/requirement/disposition`。阻断字段不得标为 `not_applicable`；只采集不打印的字段必须标为 `workflow_only`。通行费必须写明双变体选择条件，出租车地区结论必须精确为 `CN-32`。不能以“校验器未报错”代替税务确认。

签字链按非循环顺序生成：先冻结字段交叉表、36 份坐标文件及其索引、模板与 fixture，计算 `attestedContentSha256`；税务负责人在 PDF 中确认该摘要、`fieldCrosswalkSha256` 和 `coordinatesIndexSha256`；随后 manifest 的 `humanAttestation` 记录 `kind=tax_owner_hash_attestation`、签字人/时间、上述三个哈希和 `signedApprovalSha256`。打包器最后计算包含签章 PDF 的 `evidenceBundleSha256`，并由生产环境变量 `OFFICIAL_SAMPLE_BUNDLE_SHA256` 在包外锚定。签章 PDF 不直接签包含自身哈希的最终 bundle，避免不可实现的自引用。

每个模板变体记录 `templateKey`、确定性的 `variantKey`、`coverage`、`variantDiscriminator`、`selectionCondition`、显式 `regionKey`、来源机构、正式 URL、下载时间、各文件相对路径及 SHA-256、`contractSha256`、绑定图片哈希的像素对照结果，以及 `renderProfile: { page, dpi, cropBox: { x, y, width, height }, outputSize: { width, height }, toolchain }`。`variantDiscriminator.allOf` 必须与服务端由票种、场景、通行费税务处理及销售方地区计算出的选择条件完全一致，客户端字段不能改变。相同官方原件可以复用，但每个变体必须独立验收。坐标统一使用毫米，误差不得超过 `0.5mm`；像素差异不得超过 1%。模板、schema、坐标或哈希变化后门禁会重新失败。

数电票、铁路、航空、传统电子普票/专票、机动车、卷票和江苏出租车变体必须分别匹配仓库列明的主管机构公告路径，不能只填写任意 `chinatax.gov.cn` 页面。其他纸票或行业伙伴补充原件仍须提供来源追溯、授权/审批文件和签字交叉表。

正式文件到位后，在已安装 Chromium 的受控 CI 中执行 `npm run sample:evidence:pack -- --manifest=<证据目录>\manifest.ready.json --output=<证据目录>\manifest.json --libreoffice-bin=<固定 soffice 路径> --poppler-bin=<固定 pdftoppm 路径> --pdftotext-bin=<同版 Poppler 的固定 pdftotext 路径>`。输入与输出必须是仓库外同一私有证据目录中的绝对路径。命令不会下载官方原件、生成坐标或制作签字件；它会校验签字交叉表和逐变体渲染记录，使用清单声明的精确 LibreOffice/Poppler 版本从官方原件重新渲染，并用 Playwright 按运行时坐标生成 36 张最终叠字样票，检查文本溢出、字段遮挡和水印层。签字 PDF 必须保留可检索文本层，且正文必须原样包含签字人、签字时间、`attestedContentSha256`、`fieldCrosswalkSha256` 和 `coordinatesIndexSha256`；打包器使用同版 `pdftotext` 复核，扫描图片式空文本 PDF 不通过。36 个背景 PNG 的 SHA-256 及全部布局检查一致后才写最终清单。生产 `sample_only` 必须显式配置 `OFFICIAL_SAMPLE_MANIFEST_FILE` 和打包命令输出的 `OFFICIAL_SAMPLE_BUNDLE_SHA256`；外部哈希与清单自算哈希不一致时拒绝启动，不得回退测试 fixture。

每个 `renderVerificationFile` 必须是 JSON v1，记录 `status=passed`、`recordedAt`、`runner`、输入/输出相对路径及 SHA-256、`renderProfileSha256`、与清单一致的工具链版本，以及结构化 `commands[{tool,argv}]`。PDF 至少记录 Poppler 命令；DOC/DOCX/ODT 还必须记录 LibreOffice 命令。记录文件本身也必须由 manifest 的 SHA-256 绑定。

每个坐标文件必须是 JSON v1 对象，而不是裸坐标数组，并如实记录 `status=agent_approved`、`coordinateUnit=mm`、`measurementMethod=agent_visual_annotation`、`generatedBy.kind=agent`、不同的 `annotatorAgentTaskId/reviewerAgentTaskId`、标注/复核人和时间、candidate/review/字段交叉表哈希、规范化 PNG SHA-256、`pageSizeMm` 和 `coordinates[]`。不得把 Agent 结果写成 `human`。每个坐标除毫米矩形外还必须保留 Agent 在官方 PNG 上标注的 `pixelRect`；门禁按 PNG 实际尺寸重新执行像素到毫米换算，四个维度误差均不得超过 `0.001mm`。

坐标辅助命令只在仓库外生成未签字 candidate，不会直接产生正式 manifest：

```text
npm run sample:coordinates:assist -- candidate --png=<规范化PNG> --contract=<签字字段交叉表JSON> --annotations=<标注人A像素框JSON> --output-dir=<仓库外候选目录>
npm run sample:coordinates:assist -- finalize --candidate=<coordinates.candidate.json> --review=<复核人B批准JSON> --output=<证据目录绝对路径>\official\coordinates\<变体>.json
node scripts/verify-sample-fixture-layout.js --manifest=<正式manifest绝对路径> --artifacts-dir=<仓库外布局验收目录>
```

`candidate` 的 `artifactKind=sample_evidence_candidate/candidateVersion=1/status=unsigned`不得改写为正式字段；`finalize` 会复算候选 SHA-256、像素/毫米换算，并同时拒绝相同人员或相同 Agent 任务完成标注和终审。`--artifacts-dir` 只导出 36 张合成预填图和 `layout-report.json`，不得作为官方底图或签字证据。

运行模板录入坐标时必须使用带 `coordinateUnit: "mm"` 的对象字段，再派生 `layoutPercent` 给小程序预览。模板内自写状态不构成正式批准；`agentApprovedCoordinateCount` 只能由外部 v2 坐标证据、字段合同和真人哈希签字共同验证后产生。旧数组/百分比坐标只保留开发兼容，任何 `legacy_percent` 或未获外部批准的候选都不得晋级。

备份、恢复及真实蓝红票证据必须由已有脚本/受控 API 从真实任务登记，手工空报告不计入 `prod:check`。样票版生产备份清单使用 schema v2，冻结 `backupId`、生产 PostgreSQL/COS 目标指纹、dump 哈希、manifest SHA-256 和 COS `VersionId`。隔离恢复必须显式提供 `RESTORE_BACKUP_REPORT_ID`、`RESTORE_BACKUP_ID`、`RESTORE_BACKUP_MANIFEST_SHA256`、`RESTORE_BACKUP_VERSION_ID`，并下载精确对象版本；四者须与已成功登记的备份报告完全一致。生产备份还必须记录 `rpo.ok=true`、不超过 15 分钟的目标与实测值及非空 PITR 证据引用；隔离恢复必须记录 `rto.ok=true`、不超过 120 分钟的目标与实测值，并使用同时区别于生产和备份的恢复 Bucket。readiness 会复算这些数值和目标指纹，不能只依赖脚本写入的成功状态。

## 5. 上线书面结论

放置 `launch-approvals.json`，包含版本及 `approvals` 数组。样票版必须同时具有 `sample_only_scope`、`privacy_and_data_processing`、`retention_and_security`、`tax_policy_baseline`、`production_data_isolation` 五项；full 模式将 `sample_only_scope` 替换为 `tax_and_rpa`。每项必须记录 `reference`、`approvedBy`、`approvedAt`、相对于清单目录的 JSON `documentFile` 和对应 `documentSha256`。JSON 声明统一使用 `statementVersion: 1`，并冻结 `approvalId/reference/scope/conclusion/approvedBy/approvedAt/attestedContentSha256/signedApprovalFile/signedApprovalSha256`；签字 PDF 的文件类型、SHA-256 和可检索正文都会复核，普通 TXT 或扫描式空文本 PDF 不再有效。生产还必须以包外 `LAUNCH_APPROVALS_SHA256` 锁定 `launch-approvals.json` 原始字节。

受控 CI 必须用固定 PDF 文本工具生成 `artifactKind: "launch_approval_pdf_text_verification"` 的校验报告，逐项冻结声明 JSON 哈希、签字 PDF 哈希、可检索文本哈希和 `bindingPassed=true`。生产通过 `LAUNCH_APPROVAL_PDF_REPORT_FILE`、`LAUNCH_APPROVAL_PDF_REPORT_SHA256` 引用报告及其包外哈希；缺报告、报告对应其他 `launch-approvals.json`、正文绑定失败或签字文件变化时均拒绝启动。

`tax_policy_baseline` 还必须精确记录 `policyVersion: "cn-vat-2026-02"` 和 `ruleIds: ["small-scale-real-estate-lease-2026"]`。其 UTF-8 JSON 正文必须冻结 `approvalId`、`policyVersion`、`ruleIds`、`ruleContractSha256`、`applicableEntity`、`sourceUrls`、`conclusion`、`approvedBy`、`approvedAt`、`signedApprovalFile` 和 `signedApprovalSha256`。`signedApprovalFile` 必须是同一受控目录内的真实 PDF 签章件，来源链接必须为税务官方 `chinatax.gov.cn` 域名。签字通过后由不同的 `platform_release_manager` 调用受控激活接口，不得直接改数据库状态。

样票版不要求价格表、VM 或真实蓝红票证据，但仍要求正式微信认证与 HTTPS 合法域名、法律文件、税码、全部样票证据、隐私审批和生产基础设施。不要把 `prod:check:sample-only` 通过解释为 full 模式通过。

## 6. 开发数据处置清单

当前 `data/store.sqlite` 和 `data/objects` 只用于开发回归，不是生产迁移源。在停止本地写入后，执行：

```powershell
npm run data:disposition:manifest -- --output=C:\受控证据\dev-data-disposition-<日期>.json --reviewed-by=<审核人> --dry-run
npm run data:disposition:manifest -- --output=C:\受控证据\dev-data-disposition-<日期>.json --reviewed-by=<审核人>
```

脚本只读取 SQLite 和对象目录，为每条记录写入 `sourceDbSha256` 和 `exclude_test`，不修改源库、不生成迁移包、不自动回填。输出必须位于代码仓库外，不得将真实处置清单提交 Git。

`production_data_isolation` 的 JSON 正文必须绑定处置清单和新生产空库报告的相对路径与 SHA-256，并冻结 `sourceDbSha256`、`recordCount`、`migrationPolicy: "none"`、`allowedMigrationCount: 0`、`approvedBy/approvedAt` 及真实 PDF 签章件。处置清单每项都必须包含 `reason/reviewedBy/reviewedAt`，分类汇总必须与逐条记录精确一致。空库报告必须记录 PostgreSQL TLS 协议/密码套件以及数据库、COS Bucket、Prefix 的非敏感指纹；日后发布会将这些指纹与当前在线目标重新计算比对。任一记录不是 `exclude_test`、目标变化或哈希变化都会失败。

新 PostgreSQL 仅执行 `db:migrate` 后，配置生产 PostgreSQL 和 COS 的只读检查凭证并直接执行在线空库检查：

```text
npm run db:assert-empty-production -- --output=<仓库外空库报告>
```

该命令不接受静态对象清单，而是分页列举实际生产 COS；它要求正式 PostgreSQL TLS、所有业务表为零、`app_state` 为零且生产 Bucket/Prefix 对象数为零。必须在创建两个平台账号和 UAT 之前执行，正式入口为仓库根目录的 `bootstrap-sample-only-production.yml`。报告中的数据库、Bucket 和 Prefix 指纹会被 `production_data_isolation` 签字正文及生产 readiness 共同绑定；签字报告若来自其他数据库或 COS 目标，门禁必须失败。
