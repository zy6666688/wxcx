# Agent B 独立复核报告

status=uat_candidate_only

- reviewerRole: `Agent B`
- reviewerTaskId: `/root/sample_agent_b`
- reviewDate: `2026-07-21`
- reviewedScope: `contact-sheet.png`、33 张 `variants/*.png`、36 张 `coordinate-overlays/*.png`、36 份坐标候选、35 行 `field-crosswalk.draft.json`
- prohibitedStatus: 不得写成 `agent_approved`、`official_signed`，不得复制到 `official/`

## 结论

33 张 AI 候选底图已经实际生成，36 个候选坐标文件合计 742 项，35 行字段交叉表也存在；JSON 均可正常解析。但这批资产只能用于“文件能否加载、变体能否切换、预览链路是否连通”的烟雾 UAT，不能用于票面字段、坐标准确度、税务语义或生产放行验收。

本次独立复核不批准任何坐标，也不冻结字段交叉表。

## 阻断问题

1. **票种语义明显错误。** `digital-normal.png` 的标题是“电子发票（增值税专用发票）”，却同时提供给普通数电票、`tax_service` 和 `special` 场景；普通票与专票语义冲突。
2. **机动车类不是中国机动车/二手车票面。** `digital-vehicle.png`、`digital-vehicle-vessel-tax.png`、`digital-used-vehicle.png`、`motor-vehicle-uniform.png`、`used-vehicle-uniform.png` 均采用英文通用 `VEHICLE SALES INVOICE`，无法验证中文法定栏位和购销角色；叠框跨越英文标签、横线和错误分区。
3. **航空、铁路不是目标票据。** `air.png` 是英文通用行程收据；`rail.png` 是产品信息卡而非火车电子客票版式。航空叠框把证件号放到 `ISSUING OFFICE/SALES CHANNEL` 区，铁路的乘客、证件、站点、车次等叠框与底图输入格明显错位。
4. **出租车坐标整体错位。** `taxi-cn-32.png` 只有车牌、上下车时间、里程、单价、等待费、合计等格子，但 F001 日期框落在票面上方空白区，F002 车号跨越上下车时间区，F003-F005 也未落入对应栏位。
5. **卷票购销角色和税额栏不匹配。** 卷票叠框中 `form.companyName/form.taxNumber` 落在“卖方信息”，`seller.companyName/seller.taxNumber` 落在“买方信息”；底图商品表没有独立税率/税额栏，但候选仍投射税额坐标。
6. **通行费坐标与栏位语义不一致。** 车辆类型、车牌、起止时间、购方、金额等 F001-F013 多数落在项目名、车辆类型、表格空白或其他字段区域，无法执行通行费字段 UAT。
7. **通用数电票坐标存在系统性偏移。** 例如购方/销方名称框落在地址电话行，销方地址电话和银行账号框进入商品表头；发票号码、日期区域没有底图标签；开票人框进入底部红色候选警示条。
8. **场景专用底图没有对应专用栏位。** construction、cargo_transport、real_estate_lease 等多数只是同一通用底图加场景名称，新增场景字段漂浮在商品区或备注区，不能证明专用字段真实可见或位置正确。
9. **字段交叉表尚未冻结。** 35 行共 1,014 个字段映射全部为 `tax_owner_confirmation_required`；729 个 `printed`、276 个 `remark`、2 个 `variant_selector`、7 个 `workflow_only`，35 行 `forbiddenFieldPaths` 全为空。大量无关字段共同映射到 `form.remark`，最多一行有 19 个字段共用备注坐标，无法判定拼接顺序、条件和溢出。
10. **关键业务语义仍未决。** 通行费变体只写“由服务端按业务字段选择”，未在交叉表中给出明确征税/不征税判定；机动车 VIN/发动机号、货运承运人、房地产租赁金额、涉税服务事项、农产品销售方及数量金额等必填字段被压入备注，不能视为专用栏位已设计完成。

## 可接受的最简 UAT 范围

- 允许：33 个候选文件存在性、图片解码、预览打开、36 个变体路由切换、候选水印可见、不会误认为正式样票。
- 不允许：字段名称/角色验收、坐标验收、文本溢出验收、票种 1:1 验收、税务负责人签字、生产门禁放行。
- UAT 页面必须持续显示“AI候选 / 仅供UAT / 不可开票 / 不作为官方样票证据”，并与正式证据入口隔离。

## official/ 隔离核验

复核时 `server/production-evidence/` 下仅有 `.gitignore` 和 `README.md`，没有 `official/` 目录、正式 manifest、PNG 或坐标文件；在该目录中也未发现对 `2026-07-21-v3`、`sample-ai-candidates` 或 `uat_candidate_only` 的引用。当前候选没有进入正式证据区。

## Agent B 决定

`status=uat_candidate_only`

`agentApprovedCoordinateCount=0`

`officialSignedEvidenceCount=0`

仅批准作为受控烟雾 UAT 候选保留；不得升级状态，不得以本报告替代税务负责人确认或官方底图证据。
