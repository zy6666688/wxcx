# 样票-only 上线审批签字输入摘要

候选草案 / 未签字 / 不得用于生产门禁

生成日期：2026-07-21

产品模式：sample_only

真实开票、支付、VM、Agent、税局凭证：本期全部关闭。

负责人必须填写真实姓名、岗位和签署时间，并通过 OA 或电子签章形成最终 PDF。本草案本身不能作为签字件。

## 1. sample_only_scope

确认公开版本仅允许注册、主体审核、样票创建、编辑和查看；不得真实提交、红冲、支付、生成正式号码、二维码或正式文件。

负责人：________________　岗位：________________　签署时间：________________

## 2. privacy_and_data_processing

确认微信身份、主体资料、联系人、营业执照、购方、商品和样票数据的处理目的、最小化范围、授权访问、第三方处理和用户权利。

负责人：________________　岗位：________________　签署时间：________________

## 3. retention_and_security

确认保存期限、到期删除、私有对象存储、病毒扫描、审计、事件响应、备份及隔离恢复要求。

负责人：________________　岗位：________________　签署时间：________________

## 4. tax_policy_baseline

policyVersion: cn-vat-2026-02

ruleIds: small-scale-real-estate-lease-2026

ruleContractSha256: 37ff220adce9c3c7678b4a73c1a992ae1874c1d53084b7a17b2608bf1405a661

结论：企业小规模纳税人不动产经营租赁场景仅允许 3%，保留销售方确认；签字后由独立发布经理激活。

负责人：________________　岗位：________________　签署时间：________________

## 5. production_data_isolation

sourceDbSha256: 43101c7771f10b758159c4a1ba32b4f957f4f704d24099d2d040f8e4393934c1

recordCount: 1170

migrationPolicy: none

allowedMigrationCount: 0

结论：962 条数据库记录和 208 个对象全部 exclude_test；空生产 PostgreSQL/COS 报告哈希须在云资源创建后补入。

负责人：________________　岗位：________________　签署时间：________________

## 6. 样票字段与证据包摘要（另行签署）

fieldCrosswalkSha256: 9d40f8fafe11b44fc5b18b5b155a242fb44d90c4c5ff27f1daafd643cba3acbb

officialSourceIndexCandidateSha256: fd028554f5528ffe5183400e0caa97a024e448e3589bbfc54505095ce1403525

normalizedPageIndexSha256: c6d43f68c77a077be2d8eead2995a6e45019ad149a640e0b862526072ff0768a

agentABPageMapResult: 33 个变体首选原件文件与页码一致；1 个江苏出租车原件缺失；2 个票面选择分歧待税务负责人裁决。

coordinatesIndexSha256: 待 Agent A/B 完成

evidenceBundleSha256: 待 v2 打包完成

缺少后两个哈希时不得签署最终样票证据包。

负责人：________________　岗位：________________　签署时间：________________

## 正式签署前必填检查

- 五项 approvalId、reference、scope、conclusion 完整。
- approvedBy 与 approvedAt 为真实值。
- 各声明 attestedContentSha256 已按最终 JSON 复算。
- 签字 PDF 具有可检索文本层。
- 生产数据隔离已绑定真实空库报告。
- 样票证据已绑定最终 coordinatesIndexSha256 和 evidenceBundleSha256。
- 签署人和发布激活人不是同一权限角色。
