# Agent B 独立官方候选页映射

status=unsigned_candidate_only

- reviewerTaskId: `/root/sample_agent_b`
- 输入：官方原件候选索引、26 张 300DPI 整页候选、21 页导航总览、35 行未签字字段交叉表
- 输出覆盖：35 个能力、36 个变体
- 正式批准：0
- 禁止：不得复制到 `production-evidence/`，不得标记 `agent_approved`、`official_signed` 或真人签字

## 独立映射

置信度表示“变体与候选页/图块的匹配把握”，不表示来源当前适用性、裁切或坐标已经批准。

| # | 能力 / 变体 | 官方候选页或图片 | 图块 | 置信度 | 当前结论 |
|---:|---|---|---|---|---|
| 1 | 数电票（专用）::normal | `digital-sample-01.png` p1 | 上：电子发票（增值税专用发票） | 高 | 可进入裁切候选 |
| 2 | 数电票（普通）::normal | `digital-sample-01.png` p1 | 下：电子发票（普通发票） | 高 | 可进入裁切候选 |
| 3 | digital-toll-taxed | `digital-sample-14.png` p14 | 上：通行费（征税） | 高 | 标题跨页，选择规则未冻结 |
| 4 | digital-toll-non-taxed | `digital-sample-13.png` p13 | 中：通行费（不征税） | 高 | 选择规则未冻结 |
| 5 | digital-vehicle | `digital-sample-02.png` p2 | 上：机动车销售统一发票 | 高 | 可进入裁切候选 |
| 6 | 增值税专用发票::normal | `paper-special-sample-1.png` p1 | 多联叠放中的前景发票联 | 中 | 2014 北京转载，当前适用性需税务负责人签字 |
| 7 | 增值税电子专用发票::normal | `electronic-special-sample-1.png` p1 | 单一票样 | 高 | 需排除标题和页边空白 |
| 8 | 增值税电子普通发票::normal | `electronic-normal-sample-2.png` p2 | 尺寸标注票样 | 中 | 是技术尺寸图，不是干净底图 |
| 9 | 增值税普通发票::normal | `paper-normal-sample-1.png` p1 | 多联叠放中的前景发票联 | 中 | 2014 北京转载，当前适用性需税务负责人签字 |
| 10 | 增值税普通发票（卷式）::normal | `roll-sample-1.png` p1 | 左：76mm×177.8mm | 高 | 必须与右侧 57mm 票样隔离 |
| 11 | motor-vehicle-uniform | `motor-vehicle-sample-1.png` p1 | 旋转的完整票样 | 高 | 需固定旋转和票面边界，排除 p2 说明 |
| 12 | used-vehicle-uniform | `used-vehicle-sample-page4.gif` | 第四联：发票联 | 低 | 低分辨率、五联选择、2005 适用性未签字 |
| 13 | 火车票::normal | `rail-sample-1.png` p1 | 单一铁路电子客票 | 高 | 数电附件 p3 下部可交叉印证 |
| 14 | 航空运输电子客票行程单::normal | `air-sample-1.png` p1 | 单一航空行程单 | 高 | 数电附件 p3 上部可交叉印证 |
| 15 | taxi-cn-32 | 无 | 无可用江苏出租车票样 | 低 | 只有 127×44mm 规格，正式阻断 |
| 16 | construction | `digital-sample-04.png` p4 | 上：建筑服务 | 高 | 可进入裁切候选 |
| 17 | cargo_transport | `digital-sample-05.png` p5 | 中：货物运输服务 | 高 | 可进入裁切候选 |
| 18 | real_estate_lease | `digital-sample-06.png` p6 | 中：不动产经营租赁服务 | 高 | 可进入裁切候选 |
| 19 | tax_service | `digital-sample-01.png` p1 | 下：普通发票，仅基础版式回退 | 低 | 16 页附件无涉税服务专用票样 |
| 20 | agricultural_purchase | `digital-sample-07.png` p7 | 上：农产品收购 | 高 | 需核对购销角色反转 |
| 21 | refined_oil | `digital-sample-04.png` p4 | 中：成品油 | 高 | 可进入裁切候选 |
| 22 | recycled_product_purchase | `digital-sample-05.png` p5 | 上：报废产品收购 | 高 | 标题在 p4、票样续至 p5 |
| 23 | passenger_transport | `digital-sample-10.png` p10 | 上：旅客运输服务 | 高 | 标题在 p9、票样续至 p10 |
| 24 | real_estate_sale | `digital-sample-06.png` p6 | 上：不动产销售 | 高 | 标题在 p5、票样续至 p6 |
| 25 | photovoltaic_purchase | `digital-sample-07.png` p7 | 中：光伏收购 | 高 | 可进入裁切候选 |
| 26 | vehicle_vessel_tax | `digital-sample-08.png` p8 | 上：代收车船税 | 高 | 标题在 p7、票样续至 p8 |
| 27 | self_produced_agricultural_sale | `digital-sample-08.png` p8 | 中：自产农产品销售 | 高 | 可进入裁切候选 |
| 28 | differential_taxation | `digital-sample-09.png` p9 | 上/下：差额开票、全额开票 | 低 | 单变体对应两个官方模式，需拆分或加选择器 |
| 29 | vehicle | `digital-sample-10.png` p10 | 中：机动车增值税专用发票 | 中 | `vehicle` 场景名不足以证明此票样选择 |
| 30 | used_vehicle | `digital-sample-11.png` p11 | 下：二手车发票；上部反向统一票为备选 | 中 | 必须区分普通二手车票与反向统一票 |
| 31 | agency_invoice | `digital-sample-12.png` p12、`digital-sample-13.png` p13 | 税务代开/委托代开/汇总代开 | 低 | 单变体对应三个模式 |
| 32 | toll | `digital-sample-13.png` p13、`digital-sample-14.png` p14 | 不征税/征税 | 低 | 单变体无选择器，且与专门通行费能力重复 |
| 33 | medical_service | `digital-sample-14.png` p14、`digital-sample-15.png` p15 | 门诊/住院 | 低 | 单变体对应两个模式 |
| 34 | tractor_harvester | `digital-sample-15.png` p15 | 中：拖拉机和联合收割机 | 高 | 可进入裁切候选 |
| 35 | rare_earth | `digital-sample-16.png` p16 | 上：稀土 | 高 | 标题在 p15、票样续至 p16 |
| 36 | special | `digital-sample-01.png` p1 | 下：普通发票，仅基础版式回退 | 低 | `businessScenario=special` 没有同名官方票样 |

置信度计数：高 23、 中 5、低 8。

## 裁切与正式批准阻断

- 当前交叉表 35 行的 `sourcePage` 全写为 `1`，与独立识别出的 p1-p16 映射冲突，必须逐行修正并补 `blockId`。
- 数电附件多页含 2-3 个票样，且有“标题在前页、票样在后页”的分页续接；只能从 300DPI 整页按票面外边界裁切，不能按整页缩放。
- 纸质专票/普票为多联叠放图，机动车票面旋转，卷票同页有 76mm/57mm 两种规格，电子普票是带尺寸线的技术图；这些都需要单独裁切决定和像素边界复核。
- 差额征税、代开、通行费、医疗服务目前一变体对应多个官方图块；出租车无可用原图；涉税服务和 `special` 只有普通票回退，均不可正式批准。
- 纸质专票/普票、二手车旧 GIF 的当前适用性仍需税务负责人签字；本报告不构成人工确认。

最终状态：`formallyApprovedCount=0`，`agentApproved=false`，`officialSigned=false`。
