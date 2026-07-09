# 趣创开票前端清理清单

本轮已按清单清理小程序旧页；后续删除前仍必须重新跑路由引用检查。

## 已清理

| 页面 | 当前状态 | 处理建议 |
| --- | --- | --- |
| 旧手工申请页 | 无业务入口引用 | 已从 `app.json` 移除并删除页面文件；手工填开统一走 `pages/invoice/index?mode=manual` |
| 旧购买方选择页 | 无业务入口引用 | 已从 `app.json` 移除并删除页面文件；购买方选择已并入手工填开 |
| 旧审核页 | 无业务入口引用 | 已从 `app.json` 移除并删除页面文件；审核状态由待办/中控承接 |

## 必须保留

- Tab 根页：`pages/daily/index`、`pages/todo/index`、`pages/notice/index`、`pages/me/index`。
- 开票入口：`pages/invoice/index`、`pages/scan/index`、`pages/batch/index`。
- 深层业务页：`pages/business/index`、`pages/company-settings/index`、`pages/profile/index`、`pages/record/index`、`pages/red-letter/index`、`pages/inventory/index`、`pages/tax-reporting/index`。
- 中控入口：`server/public/issuer.html` 仅作为新版 React 工作台跳转页，实际工作台统一由 `server/public/issuer-app` 提供；旧 `issuer-control-center.js` 已删除，禁止恢复第二套控制台逻辑。
- 系统管理参考易开开只落真实入口；当前没有小程序打印机配置页面或接口，所以不放打印机假入口。

## 删除前检查

```powershell
rg -n "pages/(apply|company-select|audit)|/pages/(apply|company-select|audit)" . --glob "!node_modules/**" --glob "!server/public/issuer-app/**"
node --check pages/invoice/index.js
node --check pages/batch/index.js
node --check pages/profile/index.js
node server/test/control-center-console.test.js
```
