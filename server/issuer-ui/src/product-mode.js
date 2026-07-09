export const SAMPLE_ONLY_MODE = 'sample_only';

export const SAMPLE_ONLY_BLOCKED_MODULES = new Set([
  'automation',
  'invoices',
  'inventory',
  'reporting',
  'subscription',
  'tenant'
]);

export function productModeFromHealth(health = {}) {
  return health?.modes?.product === 'full' ? 'full' : SAMPLE_ONLY_MODE;
}

export function isSampleOnlyMode(productMode) {
  return productMode !== 'full';
}

export function sampleRequestStatusInfo(request = {}) {
  const sellerStatus = request.sellerVerification?.status
    || request.sampleSnapshot?.sellerVerification?.status;
  if (request.status === 'cancelled') return { key: 'closed', label: '样票已关闭', color: 'default' };
  if (['needs_customer_info', 'rejected'].includes(request.status)) return { key: 'supplement', label: '待补资料', color: 'orange' };
  if (['pending', 'missing'].includes(sellerStatus)) return { key: 'seller_pending', label: '主体待核验', color: 'orange' };
  if (request.sampleSnapshot || request.samplePreview) return { key: 'saved', label: '样票已保存', color: 'green' };
  return { key: 'draft', label: '样票待生成', color: 'blue' };
}
