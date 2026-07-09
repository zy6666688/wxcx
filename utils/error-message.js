'use strict';

const FRIENDLY_ERROR_MESSAGES = {
  AUTH_REQUIRED: '登录状态已失效，请重新进入小程序或点击重新连接。',
  SESSION_EXPIRED: '登录已过期，请重新进入小程序后再操作。',
  BACKEND_UNAVAILABLE: '本地后端没有连接成功，请先启动趣创开票后端或运行本地启动脚本，等待后端就绪后重试。',
  REQUEST_INVALID: '提交的信息不完整或格式不正确，请按页面提示补充后重试。',
  FORBIDDEN: '当前账号没有权限执行这个操作，请联系管理员确认权限。',
  RBAC_FORBIDDEN: '当前后台账号没有该操作权限，请让企业管理员调整角色。',
  NOT_FOUND: '要操作的数据不存在，可能已被处理或不属于当前账号。',
  CONFLICT: '当前数据状态已变化，请刷新后再试。',
  RATE_LIMITED: '操作太频繁，请稍等一分钟后再试。',
  PAYLOAD_TOO_LARGE: '上传内容过大，请压缩文件或减少附件后再试。',
  SERVICE_UNAVAILABLE: '外部服务暂时不可用，请稍后重试。',
  INTERNAL_ERROR: '服务器内部异常，请联系管理员查看后端日志。',
  DAILY_QUOTA_EXCEEDED: '今日企业查询额度已用完，请联系管理员增加额度或明天再试。',
  PAYMENT_REQUIRED: '批量提交前需要先完成支付。',
  PRODUCT_SAMPLE_ONLY: '当前为免费样票版，该功能未开放。',
  CLIENT_SELLER_FIELDS_FORBIDDEN: '销售方资料只能来自已审核主体档案，不能在样票中直接修改。',
  ONBOARDING_ACTION_FORBIDDEN: '当前开户状态不允许此操作，请先到企业资料页完成协议或主体审核。',
  AGREEMENTS_REQUIRED: '请先阅读并接受当前服务协议和隐私政策。',
  AGREEMENT_VERSION_STALE: '协议版本已更新，请重新查看并接受当前版本。',
  SELLER_PROFILE_INITIAL_INCOMPLETE: '主体资料不完整，请补齐页面标注的必填内容。',
  SELLER_PROFILE_EVIDENCE_REQUIRED: '请上传营业执照、纳税人资格证明及适用的授权材料。',
  SELLER_PROFILE_EVIDENCE_NOT_CLEAN: '证明材料尚未通过安全扫描，请稍后重试或重新上传。',
  SAMPLE_DAILY_LIMIT_REACHED: '今日新建样票额度已用完；编辑已有样票不占用新额度。',
  SAMPLE_VARIANT_REGION_UNAVAILABLE: '当前地区尚无通过审核的官方票面，暂不能生成该类样票。',
  TOLL_TAX_TREATMENT_REQUIRED: '请选择通行费票面的征税或不征税类型。',
  RISK_ACKNOWLEDGEMENT_REQUIRED: '批量任务存在风险提示，请先确认风险后再继续。',
  SELLER_PROFILE_ADMIN_ONLY: '企业开票身份证只能由后台账号维护，小程序端仅可查看。',
  SELLER_PROFILE_INVALID: '企业开票身份证不完整，请让管理员在后台维护销售方企业信息。',
  BUYER_NOT_VERIFIED: '请先查询并确认购买方企业信息，避免简称、错别字或错误税号导致误开。',
  BUYER_SELLER_CONFLICT: '购买方和销售方不能是同一企业，请重新核对。',
  INVOICE_ITEMS_INVALID: '商品或服务明细不完整，请补齐名称、单位、数量、单价和税率。',
  INVOICE_AMOUNT_INVALID: '价税合计必须大于 0，请填写真实交易金额后再提交。',
  INVOICE_REQUIRED_FIELDS_MISSING: '当前票种还有必填字段未补齐，请按页面提示补充地址电话、银行账号或专属字段。',
  INVOICE_MATERIAL_REQUIRED: '当前开票项目要求上传交易资料，请先上传合同、截图或付款凭证。',
  SUBMISSION_BLOCKED: '提交前检查还有必须处理的问题，请回到样票页查看红色阻断项。',
  INVOICE_DUPLICATE_RISK: '系统检测到疑似重复开票申请，请先到最近申请或接收端确认，避免重复开票。',
  QCC_ERROR: '企业查询服务暂时不可用，系统已尽量展示本地兜底候选，本次不扣企查查额度。',
  QCC_TIMEOUT: '企业查询服务响应超时，系统已尽量展示本地兜底候选，本次不扣企查查额度。',
  QCC_UNAVAILABLE: '企业查询服务连接失败，系统已尽量展示本地兜底候选，本次不扣企查查额度。',
  QCC_REQUEST_FAILED: '企业查询服务返回异常，系统已尽量展示本地兜底候选，本次不扣企查查额度。',
  QCC_EMPTY_RESULT: '企查查没有返回匹配企业，系统已展示本地兜底候选，请人工核对后再选择。',
  ISSUER_MANUAL_MODE: '当前是人工开票模式，系统不会自动调用服务商；请开票员按样票去税务系统开票后回填正式票号。',
  ISSUER_STATUS_NOT_READY: '当前申请还没有审核通过，请先在接收端点击“审核通过”，进入待开票状态后再提交服务商。',
  ISSUER_ALREADY_ISSUED: '这张申请已经标记为已开票，请勿重复提交服务商。',
  ISSUER_PROVIDER_ALREADY_SUBMITTED: '这张申请已经提交过开票服务商，请点击“查询服务商状态”，不要重复提交。',
  ISSUE_JOB_ALREADY_ACTIVE: '这张申请已有开票任务正在处理中，请先同步状态，不要重复提交。',
  ISSUER_PROVIDER_NOT_CONFIGURED: '开票服务商接口尚未配置，请先在后端配置服务商名称、接口地址和访问令牌。',
  ISSUER_PROVIDER_TASK_MISSING: '还没有服务商任务号，请先提交服务商开票，再查询状态。',
  ISSUER_PROVIDER_FAILED: '服务商开票失败，请查看失败原因，必要时改为人工处理。',
  ISSUER_PROVIDER_INVALID_RESPONSE: '开票服务商返回数据不完整，请联系管理员检查服务商接口映射。',
  ISSUER_PROVIDER_TIMEOUT: '开票服务商响应超时，请稍后查询状态或联系服务商确认。',
  ISSUER_PROVIDER_UNAVAILABLE: '开票服务商暂时不可用，请稍后重试或改为人工开票。',
  ISSUER_CALLBACK_UNAUTHORIZED: '服务商回调认证失败，请检查回调令牌配置。',
  UNKNOWN_ERROR: '操作没有成功，请稍后重试；如果反复出现，请联系管理员。'
};

function normalizeErrorCode(code) {
  const value = String(code || '').trim();
  return value || 'UNKNOWN_ERROR';
}

function getFriendlyErrorText(code, fallbackText) {
  const normalizedCode = normalizeErrorCode(code);
  return FRIENDLY_ERROR_MESSAGES[normalizedCode]
    || String(fallbackText || '').trim()
    || FRIENDLY_ERROR_MESSAGES.UNKNOWN_ERROR;
}

function formatErrorMessage(code, fallbackText) {
  const normalizedCode = normalizeErrorCode(code);
  return getFriendlyErrorText(normalizedCode, fallbackText);
}

module.exports = {
  FRIENDLY_ERROR_MESSAGES,
  formatErrorMessage,
  getFriendlyErrorText,
  normalizeErrorCode
};
