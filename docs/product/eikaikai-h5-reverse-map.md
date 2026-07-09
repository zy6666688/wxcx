# 趣创开票大版本前端逆向映射

参考文件：`1.易开开用户基础操作手册-H5版(2020.12.31).pdf`

## 模块映射

| 易开开 H5 模块 | 趣创开票落地页面 | 当前边界 |
| --- | --- | --- |
| 开票终端：销方信息、开票配置、商品管理 | 首页「开票终端」+ 中控台「终端配置」「商品/规则」 | 后台维护，客户侧只读 |
| 发票开具：手工填开 | `pages/invoice` | 客户提交申请，开票员复核 |
| 发票开具：扫码开票 | 新 scene `t=<tenantId>&e=<entryCode>` + `pages/invoice` | 兼容旧 `entry=` |
| 发票开具：自助开票 | `pages/invoice?mode=self` | 首期不打印小票，直接小程序提交 |
| 发票管理：负数发票、开票订单、发票查询 | `pages/record` + `pages/red-letter` | `record` 已接真实申请列表 |
| 发票库存：库存、网上申领、网络分发、空白作废 | `pages/inventory` + 中控台「库存管理」 | 小程序只读，中控台人工台账 |
| 抄报管理：抄报清卡、汇总统计 | `pages/tax-reporting` + 中控台「抄报管理」 | 小程序只读，中控台人工台账 |

## 本轮落地

- `pages/record` 从空占位改为开票订单/补退回/发票查询三栏，读取 `/v1/invoice-requests`。
- `pages/inventory` 改为读取 `/v1/invoice-inventory`，展示库存四子项和最新台账。
- `pages/tax-reporting` 改为读取 `/v1/tax-reporting`，展示抄报四子项和最新记录。
- `pages/red-letter`、`pages/inventory`、`pages/tax-reporting` 已按易开开菜单口径收口为负数发票、库存管理、抄报管理。
- 新增客户端只读接口 `/v1/invoice-inventory`、`/v1/tax-reporting`；写操作继续留在中控台。

## 下一批最小闭环

- `pages/red-letter` 接入已开票记录，形成负数票申请入口。
- `pages/company-settings` 接后台企业身份和码牌状态，不再只做静态上传页。
- `pages/business` 的批量上传入口直接跳转 `pages/batch`，红字入口跳转 `pages/red-letter`。
