# 官方票样原件候选（2026-07-21）

本目录仅用于来源复核和坐标标注准备，不属于 `production-evidence/official`，不能被 `sample:evidence:pack` 或生产镜像引用。

`official-doc-pages-contact-sheet.candidate.png` 是上述 DOC 经 LibreOffice `26.2.4.2` 转 PDF、再由 Poppler 以 100 DPI 导出的 21 页审阅总览，SHA-256 为 `8e15caea9efddd3eb23571b6d469491e2b4a36dc810634c499e56a3ec08a6d7e`。它只用于确认页码和裁切范围，不是 300 DPI 正式底图。

`normalized-pages-300dpi-candidate/` 已包含 DOC/PDF 原件重新渲染得到的 26 张 300 DPI 整页候选，当前候选索引 SHA-256 为 `c6d43f68c77a077be2d8eead2995a6e45019ad149a640e0b862526072ff0768a`。这些整页图仍需按官方票面裁切、绑定页码和通过 Agent A/B 复核，不能直接晋级。

## Agent A/B 独立页码复核

- `agent-a-official-page-map.candidate.json` 和 `agent-b-independent-official-map.candidate.json` 均覆盖 35 项能力、36 个变体，且保持候选、不可生产状态。
- 两者对 33 个变体的首选原件文件和页码完全一致；新增纸质专票、纸质普票原件后，共同确认只剩江苏出租车 1 个变体缺少精确原件。
- `used-vehicle-uniform` 与 `数电票（普通）::toll` 存在实质分歧；差额征税、代开、通行费和医疗服务还存在一个运行变体对应多个官方票面的合同问题。
- 详见 `agent-ab-page-map-comparison.candidate.md`。这些结果不能替代税务负责人对票面选择条件和最终哈希的签字。

## 已取得并通过文件魔数检查

| 文件 | 官方来源 | SHA-256 | 状态 |
|---|---|---|---|
| `digital-sample.doc` | 国家税务总局公告 2024 年第 11 号附件 1 | `857682705d164d03de1567bcc29b9c8330ac577dd3b1e1c177cee6474f75fc42` | OLE Word 原件候选 |
| `rail-sample.doc` | 国家税务总局等公告 2024 年第 8 号附件 1 | `aa55bd73aeb063c8d69fea064cf6b90277f4340e6523042e3ea74f26a94b9373` | OLE Word 原件候选 |
| `air-sample.doc` | 国家税务总局等公告 2024 年第 9 号附件 1 | `3dc823ca376222c40d680484d74115474752fefd089b767ac34b1555bc11802f` | OLE Word 原件候选 |
| `roll-sample.doc` | 国家税务总局公告 2016 年第 82 号附件 | `75b7a5be822e0c488c5c1094baa7aacb291f60ed60525c4854ffe90d46955adf` | OLE Word 原件候选 |
| `electronic-normal-sample.doc` | 国家税务总局公告 2020 年第 1 号附件 | `3ca136c68e70b41730b8b47e2ad7006f3f8f1ce7987c643f2a56fb0ffc53128e` | OLE Word 原件候选 |
| `electronic-special-sample.pdf` | 国家税务总局公告 2020 年第 22 号附件 | `122543cc1bad3376dbc9e80e5f2ac1ef4566fdd8e731e6c3e6deb35e3f097212` | PDF 原件候选 |
| `motor-vehicle-sample.pdf` | 国家税务总局《机动车发票使用办法》票样附件 | `9fd2e22c9a888d4b4e8c4a54704f2149043ae320d46eb119e28016ea94aaf8b9` | PDF 原件候选 |
| `paper-special-sample.doc` | 国家税务总局公告 2014 年第 43 号附件 1（上海税务局官方转载） | `13246cff0b0d783deab3643620dbf52aa50e146dce34709226ad01242208f63d` | OLE Word 原件候选；需复核当前适用性 |
| `paper-normal-sample.doc` | 国家税务总局公告 2014 年第 43 号附件 2（上海税务局官方转载） | `8a44077abb13b0733c6dacb147f426a8891d6210a8f280289b2921cb0dd8cf56` | OLE Word 原件候选；需复核当前适用性 |
| `used-vehicle-sample-page1.gif` 至 `page5.gif` | 国家税务总局国税函〔2005〕693号正文所附五联票样 | 见 `source-index.candidate.json` | 官方页面原图候选，仍需确认当前适用性 |
| `toll-vat-invoice-sample.png` | 交通运输部公告 2020 年第 24 号附件 1 | `76cfce627b54142ecfbdcee7fd474f2945335c2c7a78174994c14ac519ca58e1` | 官方页面原图候选 |
| `toll-fiscal-invoice-sample.jpg` | 交通运输部公告 2020 年第 24 号附件 2 | `086c53f153ba250bb0aacc2c30802941e7242d3315d8931fbcc33d7c65cdc379` | 官方页面原图候选 |
| `toll-aggregate-sample.jpg` | 交通运输部公告 2020 年第 24 号附件 3 | `a59f742f5dde0882a595a1b41c9e1c462ed779c49394f87bac6bd06d113a5470` | 官方页面原图候选 |

来源页面：

- https://fgk.chinatax.gov.cn/zcfgk/c100012/c5236067/content.html
- https://fgk.chinatax.gov.cn/zcfgk/c100012/c5235333/content.html
- https://fgk.chinatax.gov.cn/zcfgk/c100012/c5235729/content.html
- https://fgk.chinatax.gov.cn/zcfgk/c100012/c5194701/content.html
- https://fgk.chinatax.gov.cn/zcfgk/c100012/c5194907/content.html
- https://fgk.chinatax.gov.cn/zcfgk/c100012/c5194955/content.html
- https://www.chinatax.gov.cn/chinatax/202012/c5205086/content.html
- https://www.chinatax.gov.cn/n810341/n810765/n812188/n812920/c1199919/content.html
- https://fgk.chinatax.gov.cn/zcfgk/c100013/c5194922/content.html
- https://shanghai.chinatax.gov.cn/zcfw/zcfgk/swzsgl/201407/t408959.html

## 已拒绝的响应

`rejected-*-challenge.html` 是首次下载时收到的官网短期反爬挑战页，不是 DOC/PDF；后续取得的同类真实附件已另行通过文件魔数和哈希检查。`rejected-jiangsu-page-icon.png` 是网页图标，不是出租车票样。拒绝项不能改名后晋级。

## 尚需外部补齐

- 二手车统一票的五联官方页面原图已取得，但仍需税务负责人结合后续保持票样一致的政策文件签署当前适用性结论。
- 纸质专票、纸质普票的官方历史票样原件候选已经取得并完成 300 DPI 重渲染，但公告存在部分条款废止注释，仍需税务负责人确认当前票面适用性。
- 江苏出租车公告只确认 `127×44mm` 规格，没有提供可用于 1:1 测量的票面原图；仍需江苏当前渠道脱敏实票和授权材料。
- 上述原件经来源复核后，才可用固定 LibreOffice/Poppler 规范化、进入 Agent A/B 坐标流程并由税务负责人签署最终哈希摘要。
- 35 行字段交叉表草案位于 `../../sample-ai-candidates/2026-07-21-v3/field-crosswalk.draft.json`，当前 SHA-256 为 `9d40f8fafe11b44fc5b18b5b155a242fb44d90c4c5ff27f1daafd643cba3acbb`，状态仍为 `unsigned`。
