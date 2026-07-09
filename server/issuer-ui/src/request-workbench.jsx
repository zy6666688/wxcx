import React, { useEffect, useState } from 'react';
import { RefreshIcon } from 'tdesign-icons-react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Divider,
  Empty,
  Image,
  Input,
  List,
  Modal,
  QRCode,
  Result,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Text,
  Upload
} from './ui.jsx';
import {
  displayActor,
  displayBusinessScenario,
  displayBusinessText,
  displayCustomerName,
  displayDateTime,
  displayFieldLabel,
  displayGeneralStatus,
  displayInvoiceMode,
  displayNote,
  displaySourceValue,
  displayTechnicalId,
  fileToBase64,
  isForbidden,
  money,
  nextActionInfo,
  sourceLabel
} from './issuer-format.js';
import { sampleRequestStatusInfo } from './product-mode.js';

function RequestsWorkbench(props) {
  const {
    callApi,
    keyword,
    loading,
    loadRequestDetail,
    loadRequests,
    requests,
    selectedId,
    selectedRequest,
    setKeyword,
    setSelectedRequest,
    setStatus,
    status,
    sampleOnly
  } = props;

  const metrics = sampleOnly ? [
    ['待核对', requests.filter((item) => ['pending', 'claimed', 'reviewing'].includes(item.status)).length, '样票资料', 'warn'],
    ['待资料补全', requests.filter((item) => ['rejected', 'needs_customer_info'].includes(item.status)).length, '等客户补充', 'gold'],
    ['已保存样票', requests.filter((item) => Boolean(item.sampleSnapshot || item.samplePreview)).length, '可查看/修订', 'green'],
    ['主体待核验', requests.filter((item) => item.sellerVerification?.status === 'pending').length, '仅限手动样票', 'orange']
  ] : [
    ['待我处理', requests.filter((item) => ['pending', 'claimed', 'reviewing'].includes(item.status)).length, '待审核/处理中', 'warn'],
    ['待资料补全', requests.filter((item) => ['rejected', 'needs_customer_info'].includes(item.status)).length, '等客户补充', 'gold'],
    ['待回传', requests.filter((item) => item.status === 'ready_to_issue').length, '审核通过', 'blue'],
    ['今日开票', requests.filter((item) => item.status === 'issued').length, '已回传', 'green'],
    ['负数待处理', requests.filter((item) => item.sourceChannel === 'red_letter' && item.status !== 'issued').length, '红字/负数', 'red'],
    ['异常预警', requests.filter((item) => ['issue_failed', 'cancelled'].includes(item.status)).length, '失败/作废', 'orange']
  ];
  const queueTabs = sampleOnly ? [
    { label: '全部样票', value: '', count: requests.length },
    { label: '待核对', value: 'pending', count: metrics[0][1] },
    { label: '待补资料', value: 'needs_customer_info', count: metrics[1][1] },
    { label: '已退回', value: 'rejected', count: requests.filter((item) => item.status === 'rejected').length }
  ] : [
    { label: '待处理', value: '', count: metrics[0][1] },
    { label: '待补资料', value: 'needs_customer_info', count: metrics[1][1] },
    { label: '待回传', value: 'ready_to_issue', count: metrics[2][1] },
    { label: '已退回', value: 'rejected', count: requests.filter((item) => item.status === 'rejected').length }
  ];

  useEffect(() => {
    if (requests.length && !selectedId && !selectedRequest && !loading) {
      loadRequestDetail(requests[0].id);
    }
  }, [requests, selectedId, selectedRequest, loading]);

  return (
    <div className="ops-page ops-workbench">
      {sampleOnly ? (
        <Alert
          className="ops-alert"
          type="info"
          showIcon
          message="当前为样票版"
          description="仅支持主体审核、样票查看与字段修订；正式签发、红字、支付和自动执行当前版本未开放。"
        />
      ) : null}
      <div className="quick-filter">
        <label><span>状态</span><Select value={status} onChange={(value) => setStatus(value)} options={[
          { value: '', label: '全部状态' },
          { value: 'pending', label: '待审核' },
          { value: 'claimed', label: '已认领' },
          { value: 'reviewing', label: '审核中' },
          ...(!sampleOnly ? [{ value: 'ready_to_issue', label: '审核通过' }] : []),
          { value: 'needs_customer_info', label: '待补资料' },
          ...(!sampleOnly ? [{ value: 'issue_failed', label: '失败待处理' }] : []),
          { value: 'rejected', label: '已退回' },
          { value: 'cancelled', label: '已作废' },
          ...(!sampleOnly ? [{ value: 'issued', label: '已开票' }] : [])
        ]} /></label>
        <label><span>关键字</span><Input.Search placeholder={sampleOnly ? '样票编号 / 购买方' : '申请编号 / 购买方 / 票号'} value={keyword} onChange={(event) => setKeyword(event.target.value)} onSearch={() => loadRequests()} /></label>
        <Button className="filter-button" onClick={() => { setKeyword(''); setStatus(''); }}>重置</Button>
        <Button className="filter-button" type="primary" onClick={() => loadRequests()}>查询</Button>
      </div>

      <div className="ops-metrics">
        {metrics.map(([label, value, note, tone]) => (
          <div className={`ops-metric ${tone}`} key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
            <em>{note}</em>
          </div>
        ))}
      </div>

      <div className="request-layout">
        <Card className="request-list-card" title={`${sampleOnly ? '样票队列' : '申请队列'}（${requests.length}）`} extra={<Button size="small" onClick={() => loadRequests()}>刷新</Button>}>
          <div className="queue-tabs">
            {queueTabs.map((tab) => (
              <button className={status === tab.value ? 'active' : ''} key={tab.label} onClick={() => setStatus(tab.value)}>
                {tab.label} <b>{tab.count}</b>
              </button>
            ))}
          </div>
          <div className="queue-head">
            <span>申请单信息</span>
            <span>金额(元)</span>
            <span>状态</span>
            <span>提交时间</span>
          </div>
          <List
            loading={loading}
            dataSource={requests}
            locale={{ emptyText: <Empty description="暂无匹配申请" /> }}
            renderItem={(item) => {
              const next = sampleOnly ? sampleRequestStatusInfo(item) : nextActionInfo(item);
              return (
                <List.Item className={`request-item ${selectedId === item.id ? 'active' : ''}`} onClick={() => loadRequestDetail(item.id)}>
                  <List.Item.Meta
                    title={<Space><Text strong>{item.requestNo}</Text><Tag color={next.color}>{next.label}</Tag></Space>}
                    description={<Space direction="vertical" size={2}><Text>{displayCustomerName(item.buyer?.companyName)}</Text><Text type="secondary">{sourceLabel(item)} · {money(item.totalAmount)}</Text></Space>}
                  />
                </List.Item>
              );
            }}
          />
        </Card>
        <RequestDetail {...props} callApi={callApi} selectedRequest={selectedRequest} setSelectedRequest={setSelectedRequest} />
      </div>
    </div>
  );
}

function setNestedValue(target, path, value) {
  const keys = String(path || '').split('.').map((item) => item.trim()).filter(Boolean);
  if (!keys.length) return target;
  let cursor = target;
  keys.slice(0, -1).forEach((key) => {
    cursor[key] = cursor[key] && typeof cursor[key] === 'object' ? cursor[key] : {};
    cursor = cursor[key];
  });
  cursor[keys[keys.length - 1]] = value;
  return target;
}

function parseSamplePatch(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  if (text.startsWith('{')) return JSON.parse(text);
  const lines = text.split(/\n|;/).map((line) => line.trim()).filter(Boolean);
  return lines.reduce((patch, line) => {
    const separator = line.includes('=') ? '=' : '：';
    const index = line.indexOf(separator);
    if (index <= 0) throw new Error('请按“字段=内容”的格式填写样票修订内容');
    return setNestedValue(patch, line.slice(0, index), line.slice(index + 1).trim());
  }, {});
}

function FixedInvoiceTemplateSample({ request }) {
  const template = request.samplePreview?.sampleTemplate;
  const sellerVerification = request.sellerVerification || request.sampleSnapshot?.sellerVerification || {};
  const watermarkText = request.samplePreview?.watermarkText || (
    ['pending', 'missing'].includes(sellerVerification.status)
      ? '主体未核验 · 样票 · 非正式发票 · 不可查验'
      : '样票 · 非正式发票 · 不可查验'
  );
  const pageWidth = Number(template?.page?.width);
  const pageHeight = Number(template?.page?.height);
  const imageUrl = template?.imageUrl || template?.imagePath || '';
  const fields = Array.isArray(template?.fields) ? template.fields : [];
  const validTemplate = template?.coordinateUnit === 'mm'
    && template?.page?.unit === 'mm'
    && Number.isFinite(pageWidth)
    && pageWidth > 0
    && Number.isFinite(pageHeight)
    && pageHeight > 0
    && Boolean(imageUrl)
    && fields.length > 0
    && fields.every((field) => field.coordinateUnit === 'mm'
      && ['x', 'y', 'w', 'h'].every((key) => Number.isFinite(Number(field[key]))));

  if (!validTemplate) {
    return (
      <div className="fixed-invoice-empty">
        <Empty description="样票模板快照缺失或坐标单位无效，请重新生成样票" />
      </div>
    );
  }

  const percent = (value, total) => `${(Number(value) / total) * 100}%`;

  return (
    <div className={`fixed-invoice-sample template-${template.key}`} style={{ aspectRatio: `${pageWidth} / ${pageHeight}` }}>
      <img className="fixed-invoice-bg" src={imageUrl} alt="后端冻结的发票样票模板" />
      <div className="fixed-invoice-watermark">
        {watermarkText}
      </div>
      <div className="fixed-invoice-layer">
        {fields.filter((field) => field.fieldPath !== 'form.invoiceName').map((field, index) => {
          const displayValue = field.value === undefined || field.value === null || field.value === '' ? '-' : field.value;
          return (
          <span
            className={`fixed-invoice-field ${field.align ? `align-${field.align}` : ''}`}
            key={`${field.fieldPath || 'field'}-${index}`}
            style={{
              left: percent(field.x, pageWidth),
              top: percent(field.y, pageHeight),
              width: percent(field.w, pageWidth),
              height: percent(field.h, pageHeight)
            }}
            title={String(displayValue)}
          >
            {displayValue}
          </span>
          );
        })}
      </div>
    </div>
  );
}

function RequestDetail({ askUser, auth, callApi, eventStreamConnected, loadRequestDetail, loadRequests, message, modal, operator, selectedId, selectedRequest, setModuleKey, sampleOnly }) {
  const [formalFile, setFormalFile] = useState(null);
  const [automationPayload, setAutomationPayload] = useState(null);
  const [automationLoading, setAutomationLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [redConfirmation, setRedConfirmation] = useState({ redConfirmationNo: '', evidenceReference: '', reason: '' });
  const [automationEvidence, setAutomationEvidence] = useState(null);
  const [automationEvidenceUrl, setAutomationEvidenceUrl] = useState('');

  useEffect(() => {
    if (!selectedId) return undefined;
    const timer = setInterval(
      () => loadRequestDetail(selectedId),
      eventStreamConnected ? 30000 : 5000
    );
    return () => clearInterval(timer);
  }, [selectedId, eventStreamConnected]);

  useEffect(() => () => {
    if (automationEvidenceUrl) URL.revokeObjectURL(automationEvidenceUrl);
  }, [automationEvidenceUrl]);

  if (!selectedRequest) {
    return <Card className="content-card"><Empty description={sampleOnly ? '选择左侧申请查看样票资料' : '选择左侧申请查看开票资料'} /></Card>;
  }

  const buyer = selectedRequest.buyer || {};
  const seller = selectedRequest.seller || {};
  const items = selectedRequest.items || [];

  async function patch(body) {
    setActionError('');
    const data = await callApi(`/issuer/api/requests/${encodeURIComponent(selectedId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ operator, expectedVersion: selectedRequest.version, ...body })
    });
    await loadRequests(true);
    await loadRequestDetail(selectedId);
    return data;
  }

  async function commandStatus(status, payload, reason) {
    setActionError('');
    const data = await callApi('/issuer/api/control-center/commands', {
      method: 'POST',
      body: JSON.stringify({
        command: 'request_status_transition',
        requestId: selectedId,
        operator,
        reason,
        payload: {
          ...payload,
          status,
          expectedVersion: selectedRequest.version,
          action: payload.action || status
        }
      })
    });
    await loadRequests(true);
    await loadRequestDetail(selectedId);
    return data;
  }

  async function runAction(label, action, successText) {
    setActionError('');
    try {
      await action();
      if (successText) message.success(successText);
    } catch (error) {
      const text = error.message || `${label}失败`;
      setActionError(text);
      message.error(text);
    }
  }

  async function reject() {
    const reason = await askUser('退回原因', selectedRequest.rejectionReason || '资料不完整，请补充');
    if (!reason) return;
    await commandStatus('rejected', { rejectionReason: reason }, reason);
  }

  async function cancel() {
    const reason = await askUser('作废原因', '客户取消或重复申请');
    if (!reason) return;
    await commandStatus('cancelled', { manualActionRequired: reason }, reason);
  }

  async function uploadFormal() {
    if (!formalFile) {
      message.warning('请先上传正式发票文件');
      return '';
    }
    const data = await callApi(`/issuer/api/requests/${encodeURIComponent(selectedId)}/files`, {
      method: 'POST',
      body: JSON.stringify({
        role: 'formal_invoice',
        fileName: formalFile.name,
        mimeType: formalFile.type || 'application/pdf',
        contentBase64: await fileToBase64(formalFile)
      })
    });
    return data.file.downloadUrl;
  }

  async function markIssued() {
    const formalInvoiceNumber = await askUser('正式发票号码', selectedRequest.formalInvoiceNumber || '');
    if (!formalInvoiceNumber) return;
    let formalInvoiceUrl = selectedRequest.formalInvoiceUrl || '';
    if (formalFile) formalInvoiceUrl = await uploadFormal();
    if (!formalInvoiceUrl) formalInvoiceUrl = await askUser('PDF/OFD/XML 地址', formalInvoiceUrl || '') || '';
    if (!formalInvoiceUrl) {
      message.warning('请上传正式发票文件或填写正式文件地址');
      return;
    }
    await commandStatus('issued', { formalInvoiceNumber, formalInvoiceUrl }, '人工回传正式发票');
  }

  async function failIssue() {
    const reason = await askUser('开票失败原因', selectedRequest.issueFailureReason || '');
    if (!reason) return;
    await commandStatus('issue_failed', { issueFailureReason: reason }, reason);
  }

  async function sendCustomerMessage() {
    const content = await askUser('发送给客户的消息', selectedRequest.rollbackInfo?.customerMessage || selectedRequest.manualActionRequired || '');
    if (!content) return;
    await callApi(`/issuer/api/requests/${encodeURIComponent(selectedId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        sender: operator,
        type: 'status',
        title: sampleOnly ? '样票进度提醒' : '开票进度提醒',
        content,
        actionRequired: false
      })
    });
    await loadRequestDetail(selectedId);
  }

  async function loadAutomationPayload() {
    setAutomationLoading(true);
    try {
      const data = await callApi(`/issuer/api/requests/${encodeURIComponent(selectedId)}/automation-payload`);
      setAutomationPayload(data.payload || data);
      message.success('已生成核对明细');
    } catch (error) {
      message.error(error.message);
    } finally {
      setAutomationLoading(false);
    }
  }

  async function showBatchResults() {
    try {
      const data = await callApi(`/issuer/api/batches/${encodeURIComponent(selectedRequest.sourceBatchId)}/results`);
      modal.info({
        title: `批量结果 ${data.batch?.name || '批量任务'}`,
        width: 900,
        content: (
          <Table
            size="small"
            rowKey={(row, index) => row.id || row.requestNo || index}
            dataSource={data.results || []}
            pagination={false}
            columns={[
              { title: '申请编号', render: (_, row) => row.requestNo || displayTechnicalId(row.invoiceRequestId, '已关联申请') },
              { title: '购买方', render: (_, row) => displayCustomerName(row.buyer?.companyName || row.buyerCompanyName) },
              { title: '金额', render: (_, row) => money(row.totalAmount || row.amount) },
              { title: '状态', render: (_, row) => displayGeneralStatus(row.status) }
            ]}
          />
        )
      });
    } catch (error) {
      message.error(error.message);
    }
  }

  async function editSample() {
    const reason = await askUser('样票修订原因', '样票字段修订');
    if (!reason) return;
    const raw = await askUser('样票修订内容，例如 buyer.bankName=测试银行', '');
    if (!raw) return;
    try {
      const patchBody = parseSamplePatch(raw);
      await callApi(`/issuer/api/requests/${encodeURIComponent(selectedId)}/sample`, {
        method: 'PATCH',
        body: JSON.stringify({ ...patchBody, operator, reason })
      });
      await loadRequestDetail(selectedId);
    } catch (error) {
      throw error;
    }
  }

  async function rollbackSample() {
    const reason = await askUser('退回补充原因', '请补充资料');
    if (!reason) return;
    const missingTypes = (await askUser('缺失类型，逗号分隔', 'attachment') || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    try {
      await callApi(`/issuer/api/requests/${encodeURIComponent(selectedId)}/rollback`, {
        method: 'POST',
        body: JSON.stringify({
          operator,
          reason,
          customerMessage: reason,
          missingTypes,
          nextStatus: 'needs_customer_info'
        })
      });
      await loadRequests(true);
      await loadRequestDetail(selectedId);
    } catch (error) {
      throw error;
    }
  }

  async function submitRedConfirmation(action, endpoint, method) {
    const reason = redConfirmation.reason.trim();
    const evidenceReference = redConfirmation.evidenceReference.trim();
    const redConfirmationNo = redConfirmation.redConfirmationNo.trim();
    if (!reason || !evidenceReference || (action.status === 'confirmation_required' && !redConfirmationNo)) {
      message.warning('请填写确认单编号、证据引用和处理原因');
      return;
    }
    await runAction('红字确认', async () => {
      await callApi(`/issuer/api/lifecycle-actions/${encodeURIComponent(action.id)}/${endpoint}`, {
        method,
        body: JSON.stringify(action.status === 'confirmation_required'
          ? { redConfirmationNo, evidenceReference, reason }
          : { counterpartyEvidenceReference: evidenceReference, reason })
      });
      setRedConfirmation({ redConfirmationNo: '', evidenceReference: '', reason: '' });
      await loadRequestDetail(selectedId);
    }, action.status === 'confirmation_required' ? '确认单已登记，等待对方确认' : '对方确认已登记');
  }

  async function startAutomation() {
    await runAction('发起 VM 预检', async () => {
      await callApi(`/issuer/api/requests/${encodeURIComponent(selectedId)}/automation-jobs`, {
        method: 'POST',
        body: JSON.stringify({ operator, region: 'jiangsu-suzhou' })
      });
      await loadRequestDetail(selectedId);
    }, '自动化任务已创建，等待老板授权');
  }

  async function loadAutomationEvidence(job) {
    await runAction('加载预检证据', async () => {
      const data = await callApi(`/issuer/api/automation-jobs/${encodeURIComponent(job.id)}/evidence`);
      setAutomationEvidence(data);
      const evidence = (data.evidence || []).slice().reverse().find((item) => item.file?.previewUrl);
      if (!evidence) return;
      const response = await fetch(evidence.file.previewUrl, {
        credentials: 'same-origin'
      });
      if (!response.ok) throw new Error('预检证据图片加载失败');
      if (automationEvidenceUrl) URL.revokeObjectURL(automationEvidenceUrl);
      setAutomationEvidenceUrl(URL.createObjectURL(await response.blob()));
    });
  }

  async function confirmAutomation(job) {
    await runAction('最终放行', async () => {
      await callApi(`/issuer/api/automation-jobs/${encodeURIComponent(job.id)}/confirm-submit`, {
        method: 'POST',
        body: JSON.stringify({ operator, reason: '已核对税局提交前截图和字段差异' })
      });
      await loadRequestDetail(selectedId);
    }, '已放行税局最终提交');
  }

  const next = sampleOnly ? sampleRequestStatusInfo(selectedRequest) : nextActionInfo(selectedRequest);
  const status = selectedRequest.status;
  const automationJob = (selectedRequest.automationJobs || [])[0] || null;
  const automationActive = automationJob && ['waiting_owner_approval', 'approved', 'vm_assigned', 'waiting_tax_auth', 'creating_confirmation', 'waiting_counterparty', 'confirmed', 'filling', 'precheck_waiting_confirm', 'submitting', 'result_unknown'].includes(automationJob.status);
  const primaryActions = {
    pending: { label: '认领', action: () => patch({ status: 'claimed', action: 'claim' }), success: '已认领' },
    claimed: { label: '开始审核', action: () => patch({ status: 'reviewing', action: 'status_changed' }), success: '已开始审核' },
    reviewing: { label: '审核通过，待开票', action: () => patch({ status: 'ready_to_issue', action: 'status_changed' }), success: '已进入待开票' },
    ready_to_issue: !automationActive ? { label: automationJob ? '重新发起 VM 预检' : '发起 VM 预检', action: startAutomation } : null
  };
  const primaryAction = sampleOnly
    ? (!['issued', 'cancelled'].includes(status) ? { label: '修订样票', action: editSample, success: '样票已修订' } : null)
    : primaryActions[status];
  const secondaryActions = [
    !sampleOnly && status === 'ready_to_issue' ? { label: '标记开票失败', action: failIssue, success: '已标记开票失败' } : null,
    ['pending', 'claimed', 'reviewing'].includes(status) ? { label: '退回补资料', action: rollbackSample, success: '已退回客户补资料' } : null,
    selectedRequest.sourceBatchId ? { label: '批量结果', action: showBatchResults } : null
  ].filter(Boolean);
  const moreActions = [
    !sampleOnly ? { label: '查看核对明细', action: loadAutomationPayload, loading: automationLoading } : null,
    !sampleOnly ? { label: '修订样票', action: editSample, success: '样票已修订' } : null,
    { label: '发送客户消息', action: sendCustomerMessage, success: '客户消息已发送' },
    ['pending', 'claimed', 'reviewing'].includes(status) ? { label: '驳回并留言', action: reject, danger: true, success: '已驳回并留言' } : null,
    !['cancelled'].includes(status) ? {
      label: sampleOnly ? '关闭样票' : '作废',
      action: cancel,
      danger: true,
      success: sampleOnly ? '样票已关闭' : '已作废'
    } : null
  ].filter(Boolean);
  const readonlyAction = ['issued', 'cancelled'].includes(status);
  const checklist = sampleOnly ? [
    ['核对购方信息', buyer.companyName && buyer.taxNumber ? '通过' : '需确认'],
    ['项目与税码匹配', items.length ? '需确认' : '待核对'],
    ['金额与税额核对', selectedRequest.totalAmount ? '待核对' : '待补充'],
    ['样票快照与水印', selectedRequest.sampleSnapshot || selectedRequest.samplePreview ? '完成' : '待生成'],
    ['样票修订记录', (selectedRequest.sampleRevisions || []).length ? '完成' : '可选']
  ] : [
    ['核对购方信息', buyer.companyName && buyer.taxNumber ? '通过' : '需确认'],
    ['项目与税率匹配', items.length ? '需确认' : '待核对'],
    ['金额与税额核对', selectedRequest.totalAmount ? '待核对' : '待补充'],
    ['样票预览与确认', selectedRequest.samplePreview ? '待确认' : '待生成'],
    ['开票与结果处理', selectedRequest.status === 'issued' ? '完成' : '待执行']
  ];
  const redLifecycle = (selectedRequest.lifecycleActions || []).find((item) => item.actionType === 'red_letter');
  const canManualIntervene = (auth?.session?.permissions || []).some((permission) => permission === '*' || permission === 'invoice.request.manual_intervene');

  return (
    <div className="request-detail-grid">
      <Card
        className="content-card request-detail-card"
        title={<Space><span>{sampleOnly ? '样票详情' : '申请详情'}</span><Tag color={next.color}>{next.label}</Tag></Space>}
      >
        {sampleOnly ? <Alert className="ops-alert" type="info" showIcon message="样票不可查验" description="本记录不会生成正式号码、查验二维码或正式文件。" /> : null}
        <div className="detail-tabs">
          <button className="active">{sampleOnly ? '样票/字段核对' : '发票样票/核对明细'}</button>
          <button>资料附件</button>
          <button>审批记录</button>
          <button>操作日志</button>
        </div>
        <FixedInvoiceTemplateSample request={selectedRequest} />
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <Descriptions bordered size="small" column={2} title="业务来源">
          <Descriptions.Item label="来源">{sourceLabel(selectedRequest)}</Descriptions.Item>
          <Descriptions.Item label="入口类型">{selectedRequest.entryCode ? '客户专属码' : sourceLabel(selectedRequest)}</Descriptions.Item>
          <Descriptions.Item label="客户入口码">{selectedRequest.entryCode ? '已绑定' : '-'}</Descriptions.Item>
          <Descriptions.Item label="金额">{money(selectedRequest.totalAmount)}</Descriptions.Item>
        </Descriptions>
        <Descriptions bordered size="small" column={2} title="购买方与收票信息">
          <Descriptions.Item label="购买方">{displayCustomerName(buyer.companyName)}</Descriptions.Item>
          <Descriptions.Item label="税号">{buyer.taxNumber || '-'}</Descriptions.Item>
          <Descriptions.Item label="邮箱">{selectedRequest.recipientEmail || '-'}</Descriptions.Item>
          <Descriptions.Item label="手机号">{selectedRequest.recipientPhone || '-'}</Descriptions.Item>
        </Descriptions>
        <Descriptions bordered size="small" column={2} title="销售方">
          <Descriptions.Item label="销售方">{displayBusinessText(seller.companyName)}</Descriptions.Item>
          <Descriptions.Item label="税号">{seller.taxNumber || '-'}</Descriptions.Item>
          <Descriptions.Item label="地址电话">{displayBusinessText([seller.address, seller.phone].filter(Boolean).join(' '))}</Descriptions.Item>
          <Descriptions.Item label="开户行账号">{displayBusinessText([seller.bankName, seller.bankAccount].filter(Boolean).join(' '))}</Descriptions.Item>
        </Descriptions>
        <Table
          size="small"
          rowKey={(row, index) => `${row.name}-${index}`}
          pagination={false}
          dataSource={items}
          columns={[
            { title: '项目', render: (_, row) => displayBusinessText(row.name) },
            { title: '规格', render: (_, row) => displayBusinessText(row.specification) },
            { title: '单位', render: (_, row) => displayBusinessText(row.unit) },
            { title: '数量', dataIndex: 'quantity' },
            { title: '单价', dataIndex: 'unitPrice' },
            { title: '税率', dataIndex: 'taxRate' },
            { title: '不含税金额', dataIndex: 'amountWithoutTax' },
            { title: '税额', dataIndex: 'taxAmount' }
          ]}
        />
        <Card size="small" title="税率政策依据">
          {selectedRequest.taxPolicyVerificationStatus === 'conflict' ? <Alert type="error" showIcon message="高风险政策冲突" description={selectedRequest.taxPolicyConflictMessage || '当前规则尚未完成正式核验，只能会计留痕后用于预检。'} /> : null}
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="锁定税率">{selectedRequest.riskSummary?.taxRate || items[0]?.taxRate || '-'}</Descriptions.Item>
            <Descriptions.Item label="政策版本">{selectedRequest.riskSummary?.taxPolicyVersion || selectedRequest.taxPolicyVersion || '-'}</Descriptions.Item>
            <Descriptions.Item label="复核状态">{selectedRequest.riskSummary?.requiresIssuerConfirmation ? '需会计确认适用条件' : '系统锁定'}</Descriptions.Item>
            <Descriptions.Item label="政策来源">{(selectedRequest.riskSummary?.taxPolicySource || selectedRequest.taxPolicySource || []).join?.('、') || selectedRequest.taxPolicySource || '-'}</Descriptions.Item>
          </Descriptions>
          {(selectedRequest.riskSummary?.taxPolicySourceDetails || selectedRequest.taxPolicySourceDetails || []).length ? (
            <List
              dataSource={(selectedRequest.riskSummary?.taxPolicySourceDetails || selectedRequest.taxPolicySourceDetails || []).slice(0, 4)}
              renderItem={(source) => (
                <List.Item>
                  <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url}</a>
                  <Text type="secondary">　{source.issuer || ''} · 核验 {source.verifiedAt || '-'}</Text>
                </List.Item>
              )}
            />
          ) : null}
        </Card>
        {!sampleOnly && redLifecycle ? (
          <Card size="small" title="红字确认流程">
            <Alert
              type={redLifecycle.status === 'confirmed' || redLifecycle.status === 'issued' ? 'success' : 'warning'}
              showIcon
              message={`当前状态：${displayGeneralStatus(redLifecycle.status)}`}
              description={redLifecycle.status === 'confirmation_required'
                ? '受票方已用途确认或入账确认，必须先创建红字信息确认单。'
                : redLifecycle.status === 'waiting_counterparty'
                  ? `确认单 ${redLifecycle.redConfirmationNo || '-'} 已创建，必须取得对方确认后才能继续。`
                  : '确认流程已留痕；正式提交仍受系统级生产门禁控制。'}
            />
            {canManualIntervene && !automationActive && ['confirmation_required', 'waiting_counterparty'].includes(redLifecycle.status) ? (
              <Space direction="vertical" size={8} style={{ width: '100%', marginTop: 12 }}>
                {redLifecycle.status === 'confirmation_required' ? (
                  <Input
                    value={redConfirmation.redConfirmationNo}
                    placeholder="红字信息确认单编号"
                    onChange={(event) => setRedConfirmation((current) => ({ ...current, redConfirmationNo: event.target.value }))}
                  />
                ) : null}
                <Input
                  value={redConfirmation.evidenceReference}
                  placeholder={redLifecycle.status === 'confirmation_required' ? '确认单截图、流水或工单引用' : '对方确认截图、流水或工单引用'}
                  onChange={(event) => setRedConfirmation((current) => ({ ...current, evidenceReference: event.target.value }))}
                />
                <Input
                  value={redConfirmation.reason}
                  placeholder="处理原因（必填）"
                  onChange={(event) => setRedConfirmation((current) => ({ ...current, reason: event.target.value }))}
                />
                <Button
                  type="primary"
                  onClick={() => submitRedConfirmation(
                    redLifecycle,
                    redLifecycle.status === 'confirmation_required' ? 'confirmation-sheet' : 'confirmation',
                    redLifecycle.status === 'confirmation_required' ? 'POST' : 'PATCH'
                  )}
                >
                  {redLifecycle.status === 'confirmation_required' ? '登记确认单' : '登记对方确认'}
                </Button>
              </Space>
            ) : null}
            {(automationActive || !canManualIntervene) && ['confirmation_required', 'waiting_counterparty'].includes(redLifecycle.status)
              ? <Text type="secondary">{automationActive ? '已进入 VM 自动化，只接受税局页面回传的确认状态。' : '需要人工干预权限的操作员处理。'}</Text>
              : null}
          </Card>
        ) : null}
        {!sampleOnly && (status === 'ready_to_issue' || automationJob) ? (
          <Card size="small" title="VM 自动化联动">
            {automationJob ? <>
              <Alert
                type={['precheck_completed', 'issued'].includes(automationJob.status) ? 'success' : automationJob.status === 'result_unknown' ? 'warning' : 'info'}
                showIcon
                message={`当前状态：${displayGeneralStatus(automationJob.status)}`}
                description={automationJob.lastStep?.message || '任务状态由 VM Agent 自动回传。'}
              />
              <Space wrap style={{ marginTop: 12 }}>
                <Button onClick={() => loadAutomationEvidence(automationJob)}>查看中央证据</Button>
                {automationJob.status === 'precheck_waiting_confirm' && (auth?.session?.permissions || []).some((permission) => permission === '*' || permission === 'invoice.request.issue')
                  ? <Button type="primary" onClick={() => confirmAutomation(automationJob)}>核对后最终放行</Button>
                  : null}
              </Space>
              {automationEvidenceUrl ? <Image src={automationEvidenceUrl} alt="税局提交前中央证据" style={{ width: '100%', marginTop: 12 }} /> : null}
              {automationEvidence?.fieldComparison ? (
                <Text type="secondary">字段比对：{automationEvidence.fieldComparison.passed ? '通过' : '未通过'}；证据已保存到中央对象存储。</Text>
              ) : null}
            </> : <Alert type="info" showIcon message="尚未创建 VM 预检任务" description="审核通过后由开票员发起，老板通过企业微信授权，VM 才能领取。" />}
          </Card>
        ) : null}
        {!sampleOnly ? <Card size="small" title="正式发票回传">
          <Space wrap>
            <Upload beforeUpload={(file) => { setFormalFile(file); return false; }} maxCount={1}>
              <Button>选择 PDF/OFD/XML</Button>
            </Upload>
            <Text type="secondary">选择文件后，在右侧主动作中回传正式票号和文件。</Text>
          </Space>
        </Card> : null}
        <Card size="small" title="样票修订与回退">
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="样票版本">{selectedRequest.sampleRevision || 0}</Descriptions.Item>
            <Descriptions.Item label="修订次数">{(selectedRequest.sampleRevisions || []).length}</Descriptions.Item>
            <Descriptions.Item label="回退原因">{selectedRequest.rollbackInfo?.reason || '-'}</Descriptions.Item>
            <Descriptions.Item label="客户提示">{selectedRequest.rollbackInfo?.customerMessage || '-'}</Descriptions.Item>
          </Descriptions>
          {(selectedRequest.sampleRevisions || []).length ? (
            <Table
              size="small"
              rowKey={(row, index) => row.id || index}
              pagination={false}
              dataSource={selectedRequest.sampleRevisions || []}
              columns={[
                { title: '版本', dataIndex: 'version' },
                { title: '操作人', render: (_, row) => displayActor(row.operator) },
                { title: '原因', render: (_, row) => displayNote(row.reason) },
                { title: '时间', render: (_, row) => displayDateTime(row.createdAt) }
              ]}
            />
          ) : <Empty description="暂无样票修订" />}
        </Card>
        {!sampleOnly && automationPayload ? (
          <Card size="small" title="字段明细">
            <Descriptions bordered size="small" column={2}>
              <Descriptions.Item label="申请编号">{automationPayload.requestNo || '-'}</Descriptions.Item>
              <Descriptions.Item label="业务场景">{displayBusinessScenario(automationPayload.businessScenario)}</Descriptions.Item>
              <Descriptions.Item label="购买方">{displayCustomerName(automationPayload.buyer?.companyName)}</Descriptions.Item>
              <Descriptions.Item label="销售方">{displayBusinessText(automationPayload.seller?.companyName)}</Descriptions.Item>
              <Descriptions.Item label="收票邮箱">{selectedRequest.recipientEmail || '-'}</Descriptions.Item>
              <Descriptions.Item label="收票手机">{selectedRequest.recipientPhone || '-'}</Descriptions.Item>
            </Descriptions>
            <Table
              size="small"
              rowKey="fieldKey"
              pagination={false}
              dataSource={automationPayload.automationFields || []}
              columns={[
                { title: '票面字段', render: (_, row) => displayFieldLabel(row.fieldKey) || row.label || '-' },
                { title: '值', render: (_, row) => displayBusinessText(row.value) },
                { title: '来源', render: (_, row) => displaySourceValue(row.source) },
                { title: '必填', render: (_, row) => row.required ? <Tag color="red">必填</Tag> : <Tag>可选</Tag> }
              ]}
            />
          </Card>
        ) : null}
        </Space>
      </Card>

      <aside className="ops-action-panel">
        <div className="action-status">
          <Tag color={next.color}>当前状态：{next.label}</Tag>
          <span>提交时间：{selectedRequest.createdAt || '-'}</span>
        </div>
        <h3>处理清单（按顺序）</h3>
        {checklist.map(([label, state], index) => (
          <div className="check-step" key={label}>
            <b>{index + 1}</b>
            <span>{label}</span>
            <em className={state.includes('通过') || state.includes('完成') ? 'ok' : state.includes('确认') ? 'warn' : ''}>{state}</em>
          </div>
        ))}
        <div className="action-buttons">
          {actionError ? <Alert className="action-error" type="warning" showIcon message={actionError} /> : null}
          {primaryAction ? (
            <Button type="primary" onClick={() => runAction(primaryAction.label, primaryAction.action, primaryAction.success)}>{primaryAction.label}</Button>
          ) : null}
          {!sampleOnly && readonlyAction ? (
            <Button type="primary" onClick={() => setModuleKey?.('invoices')}>去发票管理</Button>
          ) : null}
          {secondaryActions.slice(0, 2).map((action) => (
            <Button key={action.label} loading={action.loading} onClick={() => runAction(action.label, action.action, action.success)}>{action.label}</Button>
          ))}
          {moreActions.length ? (
            <details className="more-actions">
              <summary>更多操作</summary>
              <div className="more-action-list">
                {[...secondaryActions.slice(2), ...moreActions].map((action) => (
                  <Button key={action.label} danger={action.danger} onClick={() => runAction(action.label, action.action, action.success)}>{action.label}</Button>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      </aside>

      <div className="summary-bar">
        <span>申请单号：{selectedRequest.requestNo}</span>
        <span>购买方：{displayCustomerName(buyer.companyName)}</span>
        <span>价税合计：{money(selectedRequest.totalAmount)}</span>
        <span>发票类型：{displayBusinessText(selectedRequest.invoiceType)}</span>
      </div>
    </div>
  );
}

export { RequestsWorkbench };
