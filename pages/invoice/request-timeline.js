function buildRequestTimeline(request, files) {
  if (!request) return [];
  const createdAt = request.createdAt || '';
  const updatedAt = request.updatedAt || '';
  const auditTrail = request.auditTrail || [];
  const auditTime = (actions) => {
    const entry = auditTrail.find((item) => actions.includes(item.action));
    return entry ? entry.createdAt : '';
  };
  const status = request.status;
  const sampleOnly = request.productMode === 'sample_only'
    || require('../../services/product-mode-service').isSampleOnly();
  if (sampleOnly) {
    const verification = request.sellerVerification || {};
    const approved = verification.status === 'approved';
    return [
      {
        label: '样票草稿已保存',
        desc: '已保留当前字段和样票快照',
        time: createdAt,
        done: true
      },
      {
        label: approved ? '主体已核验' : '主体待核验',
        desc: approved ? '销方来自已审核企业档案' : '当前使用待审核首次主体申请快照',
        time: approved ? updatedAt : '',
        done: approved
      },
      {
        label: '可查看和编辑',
        desc: '当前仅为样票，不会进入正式提交或文件回传',
        time: updatedAt,
        done: Boolean(request.sampleSnapshot)
      }
    ];
  }
  const hasFile = Boolean((files || []).length || request.formalInvoiceUrl);
  return [
    {
      label: '已提交',
      desc: '申请已送达会计',
      time: createdAt,
      done: true
    },
    {
      label: '会计审核',
      desc: status === 'rejected' || status === 'needs_customer_info'
        ? '需要补充资料后继续审核'
        : '核对购买方、项目和附件',
      time: auditTime(['claim', 'status_changed', 'rejected']) || updatedAt,
      done: !['pending'].includes(status)
    },
    {
      label: '待开票',
      desc: '会计按样票去税务系统开票',
      time: auditTime(['status_changed', 'provider_submit']),
      done: ['ready_to_issue', 'issuing', 'issued'].includes(status)
    },
    {
      label: '已开票',
      desc: status === 'issue_failed' ? '开票失败，等待处理' : '正式票号和文件已回传',
      time: auditTime(['issued', 'manual_complete', 'provider_callback']) || (status === 'issued' ? updatedAt : ''),
      done: status === 'issued'
    },
    {
      label: '可下载',
      desc: '在下方下载正式发票文件',
      time: hasFile ? updatedAt : '',
      done: hasFile
    }
  ];
}

function requestTrustText(request, files) {
  if (!request) return '';
  const sampleOnly = request.productMode === 'sample_only'
    || require('../../services/product-mode-service').isSampleOnly();
  if (sampleOnly) {
    return request.sellerVerification && request.sellerVerification.status === 'pending'
      ? '销方主体尚未核验，本样票带有未核验水印，不可查验或用于报销。'
      : '当前是免费样票版：可保存和修订样票，不会提交税局或回传正式发票。';
  }
  if (request.status === 'issued' && ((files || []).length || request.formalInvoiceUrl)) {
    return '正式发票文件已由开票员回传，可在下方下载。';
  }
  if (request.status === 'issued') return '已标记开票完成，会计正在补充正式发票文件。';
  if (request.status === 'rejected' || request.status === 'needs_customer_info') return '会计需要你补充资料，按提示上传后会重新进入处理队列。';
  if (request.status === 'issue_failed') return '开票遇到问题，会计会按补救动作继续处理。';
  return '申请已进入开票流程，正式发票会在会计回传后显示。';
}

module.exports = {
  buildRequestTimeline,
  requestTrustText
};
