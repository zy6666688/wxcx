# 开票平台 TODO

基线目标：把企业开票身份证作为租户级销售方主档，通过二维码入口带出租户、客户和默认开票上下文。后台编辑仅作为兜底维护入口，用强校验防止初始化或开发端录错。

## 1. 扫码自动识别租户并进入开票

### P0

- [ ] 二维码 `scene` 从 `source=invoice` 升级为携带 `tenantId + entryCode`，例如 `t=tenantId&e=entryCode`。
- [ ] 开票页入口解析支持 `tenantId` 和 `entryCode`，并把它们写入当前开票上下文。
- [ ] `/v1/customer-entry` 支持按 `tenantId + entryCode` 查客户入口，不能只依赖当前登录租户。
- [ ] 扫码租户与当前登录租户不一致时，明确提示进入该企业开票入口，避免静默串租户。
- [ ] 创建开票申请时，后端校验 `entryCode` 属于当前 `tenantId`，不能只信前端字段。
- [ ] 继续使用客户入口状态 `active / paused / archived` 控制二维码是否可用。

### P1

- [ ] 后台支持刷新客户入口码，并停用旧码。
- [ ] 当一个客户需要多个入口模板时，再引入 `templateId`；现阶段先复用客户默认字段。

## 2. 字段完整性和模块联动

### P0

- [ ] 企业身份证保存时强校验税率决策最小集：`companyName`、`taxNumber`、`taxpayerType`、`taxMethod`、`industry`、`taxRegion`、`defaultInvoiceMedium`、`defaultInvoiceKind`、`defaultBusinessScenario`。
- [ ] 企业身份证保存时校验票面销售方字段：`address`、`phone`、`bankName`、`bankAccount`、`drawer`、`reviewer`、`payee`；按票种决定 warning 或 blocking。
- [ ] 保存时校验统一社会信用代码格式、纳税人身份、计税方式、默认票种和默认业务场景是否合法。
- [ ] 客户入口返回企业身份证状态：`sellerProfileReady`、`sellerProfileUpdatedAt`、后续可加 `sellerProfileVersion`。
- [ ] 税率联动明确使用：`taxpayerType + taxMethod + industry + taxRegion + businessScenario + itemName`。
- [ ] 税率结果展示默认税率、政策依据、是否需要开票员或会计人工确认。
- [ ] 提交前检查从“销售方名称/税号非空”升级为按票种、业务场景检查销售方必填字段。

### P1

- [ ] 客户入口继续保存默认字段：`defaultBusinessScenario`、`defaultInvoiceMedium`、`defaultInvoiceKind`、`taxMethod`、`scenarioDefaults`。
- [ ] 企业身份证增加来源留痕：`source`、`verifiedBy`、`verifiedAt`、`updatedBy`。
- [ ] 管理端展示企业身份证状态：可开票、缺票面字段、缺税率决策字段、需会计确认。

## 建议落地顺序

1. 先改二维码 `scene`，带 `tenantId + entryCode`。
2. 后端入口解析支持指定租户。
3. 企业身份证保存加最小强校验。
4. 客户入口返回企业身份证 ready 状态和更新时间。
5. 提交前检查按票种补销售方字段校验。

跳过：新建模板系统。等一个客户确实需要多个二维码模板时再加。

---

# 批量开票老板体验 TODO

基线目标：在现有批量导入、校验、提交、开票员处理和自动化链路上补“字段结构化保留 + 批次聚合 + 风险分流 + 样票返回”。不重写批量系统，不新建大模板系统，不让系统自动替老板或会计做税务判断。

## 1. Excel 自定义字段完整识别

### P0

- [ ] 未命中固定别名但有值的 Excel 列，不再只拼进 `remark`；结构化保存为 `task.customFields` 或 `item.customFields`。
- [ ] 自定义字段记录 `key`、`label`、`value`、`source`、`originalHeader`、`rowNumber / rowNumbers`、`scope`、`confidence`。
- [ ] 支持 `自定义:xxx`、`custom.xxx`、`扩展字段.xxx` 这类表头直接识别为自定义字段。
- [ ] 多行合并同一张票时，区分发票级自定义字段和明细级自定义字段，保留原 Excel 行号。
- [ ] `importReport` 增加 `customColumns`，展示自定义列、未映射列、映射结果和保留状态。
- [ ] 自定义字段继续可摘要展示在备注里，但备注只做兼容展示，不能作为唯一存储。

### P1

- [ ] 导入报告支持把自定义列手动映射到 `buyer`、`items`、`scenarioFields`、`special`、`transport`。
- [ ] 按租户保存 Excel 表头映射模板，下次导入自动复用。
- [ ] Excel 模板增加证据列：合同号、订单号、收款状态、业务负责人、开票要求来源、附件编号、客户确认截图、是否急单、期望开票日期。

## 2. 批量任务分配和风险分流

### P0

- [ ] 批次任务按四个处理池分流：老板确认池、会计复核池、开票员执行池、异常池。
- [ ] 老板确认池聚合：未知列、备注冲突、同一发票序号购方不一致、疑似重复、金额异常、业务场景不明确、客户要求不清。
- [ ] 会计复核池聚合：税率/政策、税收分类编码、会计科目、专票信息、特殊业务、建筑/运输/租赁/农产品等场景资料。
- [ ] 开票员执行池只接收字段完整、老板授权、会计无阻断、可录入或可自动化预检的任务。
- [ ] 异常池聚合：导入错误、缺必填字段、授权过期、税局登录失败、字段比对失败、自动化失败。
- [ ] 提交前清单继续区分“系统阻断 / 老板确认 / 会计关注 / 系统提示”，避免老板被税务判断淹没。

### P1

- [ ] 给每张票生成复核结论：自动通过、老板确认后可开、会计确认后可开、必须补资料、禁止自动化。
- [ ] 增加批次 SLA 和优先级：急单、金额大、专票、月底结账、已收款优先。

## 3. 批量返回样票和开票结果

### P0

- [ ] 批次提交后，把每个 task 对应的 `invoiceRequestId`、`requestNo`、`issuerStatus` 回填到批次任务。
- [ ] 增加批次结果接口：`GET /v1/batches/:batchId/results`。
- [ ] 开票员端增加同源结果接口：`GET /issuer/api/batches/:batchId/results`。
- [ ] 结果返回每张票的 `taskId`、`sequence`、`invoiceRequestId`、`requestNo`、`status`、`buyerName`、`totalAmount`、`samplePreview`、正式发票号码、正式票文件、失败原因。
- [ ] 前端复用现有 `invoice-preview` 展示样票，不新建票面引擎。
- [ ] 批次详情页 submitted 后增加“开票结果/样票返回”区域，保留原任务列表。

### P1

- [ ] 支持批次结果导出 CSV/Excel。
- [ ] 增加样票差异核对：导入样票、税局预填 payload、正式票结果三方对比。

## 4. 自动化任务区按批次加载和调度

### P0

- [ ] `/issuer/api/requests` 支持 `sourceBatchId` 过滤。
- [ ] `/issuer/api/automation-queue` 支持 `sourceBatchId` 过滤。
- [ ] automation job public 数据带上 `sourceBatchId`、`sourceTaskId`、`batchSequence`。
- [ ] 增加批次级创建自动化任务接口：`POST /issuer/api/batches/:batchId/automation-jobs`。
- [ ] 批量创建 automation jobs 保持幂等：已有 job 不重复创建，不满足入队条件返回 skipped reason。
- [ ] 增加批次级暂停、恢复、分配 VM wrapper，内部复用现有单 job 生命周期。
- [ ] 自动化任务区按批次展示：总张数、已入队、执行中、已完成、失败、待老板授权、待会计复核、待人工处理。

### P1

- [ ] 自动化队列按账号、地区、票种、场景分桶，避免一个 VM 被不适配任务卡住。
- [ ] 批次级 owner approval 分组，避免一批 100 张票发 100 条授权。
- [ ] SSE 继续复用现有 `automation-job` 事件，前端按 `sourceBatchId` 增量刷新。

## 建议落地顺序

1. 先做 Excel 自定义字段结构化保留，防止信息丢失。
2. 再做批次提交后的 request 反向索引回填。
3. 增加批次 results 接口，复用现有样票组件。
4. 自动化队列加 `sourceBatchId` 过滤。
5. 增加批次级自动化 job 创建和暂停/恢复/分配 wrapper。

跳过：新建模板系统、重写票面引擎、自动判断交易真实性、自动决定免税/零税率/差额征税/简易计税。等真实客户数据证明需要时再加。

---

# 开票主流程懒人化与责任分层 TODO

基线目标：懒人入口并入主开票流程，老板先丢材料、一句话、入口码或复用上次开票记录，系统生成草稿；提交前按“必须补齐 / 老板确认事实 / 会计复核税务 / 系统提示”分层。老板只确认经营事实，会计和系统继续约束税务判断与自动开票。

## P0

- [x] 首屏合并懒人开票动作：一句话、上传截图/资料、入口码、上次这样开。
- [x] 提交前检查增强 `owner / severity / category / ackRequired / fieldPaths / sourceIds`。
- [x] 样票确认页按四组责任清单展示。
- [x] `submissionChecks / submissionSummary / responsibilitySummary` 随开票申请透传。
- [x] 会计复核项允许提交给会计，但不能被老板确认绕过自动真实开票门禁。
- [x] 修复 automation preflight 中 `detail.ok` 覆盖检查结果的问题。
- [x] 外部 PDF 自动化样本测试改为 `AUTOMATION_SAMPLE_PDF` 可选。

## P1

- [ ] 主开票页底部按钮展示“还差 N 项”，点击跳转到第一个缺项。
- [ ] 附件和截图进一步抽取合同号、订单号、收付款金额、客户要求等结构化线索。
- [ ] “上次这样开”增加差异摘要：沿用字段、变化字段、仍缺字段。
- [ ] 购买方摘要继续降噪：税号、地址电话、开户行账号仅异常或编辑时展开。
- [ ] 会计端列表和详情展示 `responsibilitySummary`，按待老板、待会计、可开票分流。

## 后续复杂模块

- [ ] 自动化后端单独规划：批量入队、税局预填、字段比对、税务授权、真实提交门禁。
- [ ] OCR/附件深度解析单独规划：先做线索和证据，不自动判断交易真实性。

---

# 样票开具编辑与回退（人工后端）TODO

基线目标：把“客户提交样票 -> 开票员人工审核 -> 退回补资料 -> 重提 -> 人工开票 -> 正式票回传”做成老板看得懂、会计可追责、后端可审计的闭环。自动化后端先不展开，只保留人工后端可接入的状态和数据基础。

## 当前链路判断

- 小程序端已有提交前样票生成和可编辑样票，编辑通过 `sample-field-writeback` 写回表单，再重新计算、重新检查。
- 开票申请后端已有状态流转：`pending / claimed / needs_customer_info / reviewing / ready_to_issue / issuing / issue_failed / rejected / issued`。
- 开票员端已有申请详情、状态更新、退回原因、失败原因、正式发票号码和正式票文件回传。
- 客户端已有补资料和重新提交接口，正式发票可通过文件接口下载。
- 现有“回退”更多是状态回退和补资料，不是明确的样票版本回退；缺少改动 diff、版本快照、回退原因结构化和老板端可读时间线。

## P0

- [ ] 开票申请详情增加“当前样票快照”字段，复用现有 `invoice-preview` 票面组件展示，不新建票面引擎。
- [ ] 人工后端支持样票级小范围编辑：购买方地址电话、开户行账号、备注、特殊票种资料、运输资料、附件引用。
- [ ] 人工编辑后必须重新运行政策锁税、金额计算、提交检查和合规评估；不能直接覆盖税率。
- [ ] 人工编辑生成 `sampleRevision`：版本号、编辑人、编辑原因、改动字段、编辑前摘要、编辑后摘要、创建时间。
- [ ] 回退动作结构化：目标状态、原因、需要客户补什么、是否需要重新提交、是否通知老板。
- [ ] 允许的人工回退先限制为：`ready_to_issue / issuing / issue_failed -> reviewing`，`reviewing / claimed -> needs_customer_info`。
- [ ] `issued` 不走普通回退；已开正式票后另走红冲/作废/重开流程，避免把税务动作伪装成状态回退。
- [ ] 老板端申请详情展示“退回原因 + 需要补的资料 + 最新样票 + 历史版本摘要”。
- [ ] 开票员端退回时必须填写原因，选择缺项类型：购买方信息、业务事实、附件资料、税务/会计复核、开票系统失败。

## P1

- [ ] 增加 `POST /issuer/api/requests/:id/sample` 或等价小接口，专门处理人工样票编辑，避免状态接口承担字段编辑。
- [ ] 增加 `POST /issuer/api/requests/:id/rollback`，把状态回退、原因、审计、通知封装成明确动作。
- [ ] 样票版本支持一键恢复上一版，恢复后仍重新校验和重算。
- [ ] 客户补资料时支持同时改明细项目和金额；现阶段补资料主要覆盖 buyer/seller/special/transport/attachments。
- [ ] 开票员详情页按责任分层展示：老板缺资料、会计待判断、系统阻断、自动化暂不可用。
- [ ] 退回消息支持模板化，避免老板看到会计内部术语。

## 后续复杂模块

- [ ] 自动化后端作为下一模块单独设计：自动化任务入队、税局预填、票面比对、失败回退、人工接管。
- [ ] 正式发票作废、红冲、重开不并入普通回退，需要独立税务流程和权限。

## 建议落地顺序

1. 先把申请详情中的样票快照和责任摘要展示清楚。
2. 再加人工样票编辑接口，复用现有字段白名单和重算逻辑。
3. 增加样票版本审计和回退原因结构化。
4. 老板端补资料页展示最新样票、缺项、退回说明。
5. 最后再接自动化后端，避免自动化直接吃到不可追责的脏状态。

---

# 会计科目、税务状态与会计复核 TODO

边界：P0 只覆盖企业开具增值税发票主流程，不扩展成老板所有票据管理、报销、入账系统。

## P0

- [x] 默认科目库追加开票业务科目扩展包，补齐 tax-mapping 使用的明细科目。
- [x] 默认科目库追加常用增值税税费科目：应交增值税、销项税额、进项税额、进项税额转出、已交税金、未交增值税、简易计税、待认证进项税额、待抵扣进项税额。
- [x] 发票明细增加税务状态字段：`taxTreatmentCode / taxTreatmentLabel / taxTreatmentReason / taxTreatmentSourceIds / taxTreatmentReviewRequired`。
- [x] 区分 `0%` 税率数字和免税、不征税、零税率等税务语义。
- [x] 建筑简易计税、不动产租赁、农产品、医疗免税、技术转让免税、差额征税、混合销售、兼营、跨境零税率/免税进入会计复核。
- [x] Excel 导入、历史记忆、导出和自动化 payload 透传税务状态字段。

## P1

- [ ] 非企业增值税开具票种暂不扩展：财政票据、医疗收费票据、非税收入票据、定额发票、通用机打发票、海关缴款书、银行/保险/金融单据只作为后续票据管理/报销/入账模块候选。
- [ ] 会计端增加税务状态筛选和批量复核结论。
- [ ] 结合真实客户样本补充更多行业科目别名和映射置信度。

---

# 自动化税局登录与企业身份证 TODO

## P0

- [x] 企业身份证增加租户级税局登录账号元信息：`taxPortalLogin.account / region / loginMode / portalUrl / passwordEnvKey`。
- [x] 自动化 payload 透传企业身份证上的税局账号元信息，VM agent 登录优先使用当前租户账号。
- [x] 不把税局密码、短信验证码、人脸授权结果作为普通企业身份证字段保存；P0 密码只通过 VM 本机环境变量或后续密钥库引用。
- [ ] 企业身份证管理页增加税局账号输入和“发送验证码前确认”提示。
- [ ] 自动化任务区按租户税局账号分组，避免一个 VM 用错企业账号。
