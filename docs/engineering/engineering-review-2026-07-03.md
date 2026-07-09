# 趣创开票工程审查与稳定化记录（2026-07-03）

本记录使用本地插件 `engineering-review-skills` 的 5 个 Skill 作为审查框架：`software-design-review`、`code-quality-review`、`reliability-review`、`delivery-readiness-review`、`security-and-data-review`。

## 结论

- 当前先不做大重构。工作区已有大量未提交改动，第一轮只做体检、门禁和低风险稳定化。
- 项目中文名和默认销售方继续使用 `趣创开票测试企业有限公司`。本地 SQLite 已确认 `default` 与试点租户销售方均为中文；源码中英文销售方仅出现在测试夹具 `Issuer Adapter Seller Co Ltd`。
- 主要工程风险集中在 4 个区域：小程序发票页体积过大、WXSS 视觉规则过大、前端请求服务边界不够统一、开票员 Agent/VM/控制台高风险链路需要固定回归矩阵。
- 后续读写中文源码必须显式 UTF-8。PowerShell 查看文件统一使用：

```powershell
Get-Content -Encoding UTF8 path\file.js
```

## Skill 审查清单

### software-design-review

- Major：`pages/invoice/index.js`、`index.wxml`、`index.wxss` 承载了表单、样票、附件、项目、状态、底部栏等多个变更原因。
  - 建议：只沿真实变更边界拆分，不按行数拆分；优先把已存在的 `invoice-page-model`、`invoice-item-helper`、`invoice-submit-helper` 继续作为边界。
- Major：接收端存在 React 控制台、静态控制台、后端 route、command service 多层入口。
  - 建议：高风险写操作继续收敛到 `control-center-command-service`，页面只做展示和命令入口。
- Minor：小程序 `services/*` 多数走 `services/request.js`，但登录、健康检查、小程序码仍直接用 `wx.request`。
  - 建议：保留这些明确例外；其余新增服务默认走统一 request 包装。

### code-quality-review

- Major：`pages/invoice/index.wxss` 约 4600 行，未来 UI 修复容易互相覆盖。
  - 建议：下一轮只清理本轮触达的重复规则；不要做全量格式化。
- Major：`pages/invoice/index.js` 约 2100 行，业务行为和页面状态混在同一入口。
  - 建议：新增逻辑优先放入已有 helper/model；页面文件只保留生命周期、事件转发和 setData 汇总。
- Minor：测试文件大量重复临时目录和 `ADMIN_KEY` 初始化。
  - 建议：暂不抽公共测试框架；等重复初始化影响新增测试时再收一个小 helper。

### reliability-review

- Critical：真实开票、VM 自动化、最终确认属于不可轻易重试的高风险链路。
  - 建议：Agent 通过不等于自动真实开票；继续保留税控登录、字段比对、截图预检、人工最终确认和真实提交开关。
- Major：合规 verdict 依赖请求快照。
  - 建议：认领、预检、最终确认都必须校验快照 hash；审批后内容变化必须重新审核或阻断。
- Major：批量导入、VM 队列、异常任务需要可恢复状态。
  - 建议：失败必须进入可见队列或异常任务，不允许只在前端显示 `request:fail`。

### delivery-readiness-review

- Major：当前仓库没有根 `package.json`，后端脚本集中在 `server/package.json`。
  - 建议：本项目回归命令从项目根运行时显式写 `node server/test/...`；需要 npm 脚本时先 `cd server`。
- Major：当前改动跨小程序、后端、控制台、测试和生成产物。
  - 建议：后续按“文档/数据修复 -> 小程序 UI -> 开票链路 -> 控制台安全”分批提交，避免一个提交承载所有风险。
- Minor：微信开发者工具 320/375/414 人工验收仍未执行。
  - 建议：触达 UI 后再验收，重点看胶囊按钮、安全区、长企业名、税号、金额、底部栏、弹层。

### security-and-data-review

- Critical：生产/准生产不能依赖 `ADMIN_KEY` 后门。
  - 建议：继续保留生产配置检查，确认 `ADMIN_KEY` 在生产模式下阻断。
- Critical：控制台人工干预、真实开票状态修改、正式发票文件下载都必须经过后端 RBAC 和审计。
  - 建议：任何新增入口不得绕过 `requireIssuer`、租户归属校验和 command service。
- Major：销售方档案、税号、银行账号属于敏感企业资料。
  - 建议：UI 可展示必要字段，但日志、错误消息和导出不应无条件打印完整资料。

## 最小修复路线

1. 低风险稳定化
   - 保留中文销售方默认档案。
   - 保留 README UTF-8 提醒，并以本文件作为开发检查入口。
   - 固定下方最小回归命令。

2. 小程序结构收敛
   - 发票页只清理本轮触达的 WXML/WXSS/JS 重复。
   - 胶囊按钮和顶部安全区适配优先于继续做视觉细节。
   - 新增服务默认使用 `services/request.js`，只保留登录、健康检查、小程序码等原生请求例外。

3. 开票链路门禁
   - 开票员 Agent、销售方档案、VM 认领、预检、最终确认、RBAC 手动干预必须在同一回归矩阵中。
   - verdict 展示只用于开票员/控制台理解，不作为绕过现有审批或真实提交开关的依据。

## 固定回归命令

从项目根执行：

```powershell
node --check pages/invoice/index.js
node --check pages/batch/index.js
node server/test/invoice-page-model.test.js
node server/test/invoice-issuer-adapter.test.js
node server/test/issuer-compliance-agent.test.js
node server/test/automation-job.test.js
node server/test/control-center-console.test.js
node server/test/v09-readiness.test.js
```

若触达小程序 UI，再打开微信开发者工具检查 320/375/414 宽度。若触达后端安全或数据路径，再补测普通用户越权、跨租户访问、`ADMIN_KEY` 生产禁用、人工干预审计、合规 verdict 快照失效。
