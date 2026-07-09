import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { acceptSession, api, clearSession, restoreSession } from './api';
import SampleCoordinateEditor from './sample-coordinate-editor';
import './sample-styles.css';

async function requestJson(path, options = {}) {
  return api(path, options);
}

function roleHome(session) {
  const roles = session?.member?.roles || [];
  if (roles.includes('platform_release_manager')) return 'release';
  if (roles.includes('platform_onboarding_reviewer')) return 'subjects';
  return 'samples';
}

const SAMPLE_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'editable', label: '可编辑' },
  { key: 'readonly', label: '只读 / 异常' }
];

const SELLER_VERIFICATION_LABELS = {
  approved: '主体已核验',
  pending: '主体待核验',
  missing: '主体资料缺失'
};

const EXECUTION_MODE_LABELS = {
  capture_only: '仅采集样票',
  unavailable: '不可执行',
  manual: '人工处理',
  auto: '自动执行'
};

const EVIDENCE_LABELS = {
  business_license: '营业执照',
  taxpayer_status: '纳税人资格证明',
  applicant_authorization: '经办人授权材料'
};

const PROFILE_FIELDS = [
  ['companyName', '企业全称'], ['taxNumber', '统一社会信用代码'],
  ['taxpayerType', '纳税人类型'], ['taxMethod', '计税方式'],
  ['industry', '行业'], ['taxRegion', '税区'],
  ['address', '注册地址'], ['phone', '注册电话'],
  ['bankName', '开户银行'], ['bankAccount', '银行账号'],
  ['drawer', '开票人'], ['reviewer', '复核人'], ['payee', '收款人'],
  ['defaultInvoiceMedium', '默认票据介质'], ['defaultInvoiceKind', '默认票据种类'],
  ['defaultBusinessScenario', '默认业务场景']
];

function snapshotOf(request = {}) {
  return request.sampleSnapshot || {};
}

function sellerVerificationOf(request = {}) {
  return request.sellerVerification || snapshotOf(request).sellerVerification || {};
}

function executionDecisionOf(request = {}) {
  return request.executionDecision || snapshotOf(request).executionDecision || {};
}

function sampleRequestView(request = {}) {
  const status = String(request.status || '').trim();
  const productMode = request.productMode || snapshotOf(request).productMode || 'sample_only';
  const decisionMode = executionDecisionOf(request).mode || '';
  const impossibleStatus = ['queued', 'submitting', 'ready_to_issue', 'issued', 'issue_failed'].includes(status);
  const impossibleDecision = decisionMode && !['capture_only', 'unavailable'].includes(decisionMode);
  const abnormal = productMode !== 'sample_only' || impossibleStatus || impossibleDecision;
  const editable = !abnormal
    && request.canIssuerEditSample !== false
    && !['cancelled', 'closed'].includes(status);
  if (abnormal) return { key: 'readonly', label: '状态异常', tone: 'danger' };
  if (!editable) return { key: 'readonly', label: '只读', tone: 'muted' };
  return { key: 'editable', label: '可编辑', tone: 'success' };
}

function sampleEditBlockMessage(request = {}) {
  const code = String(request.editBlockReason || '').trim();
  return ({
    LEGAL_DOCUMENTS_NOT_CONFIGURED: '服务协议和隐私政策尚未配置，当前样票只能查看。',
    AGREEMENTS_REQUIRED: '租户尚未接受当前版本协议，当前样票只能查看。',
    AGREEMENT_VERSION_STALE: '租户需要重新接受最新版协议后才能编辑样票。',
    ONBOARDING_SUSPENDED: '租户已暂停，当前样票只能查看。',
    SAMPLE_STATUS_READ_ONLY: '当前样票状态不允许编辑。',
    ONBOARDING_ACTION_FORBIDDEN: '当前开户状态不允许编辑样票。'
  })[code] || (code ? `当前样票不可编辑：${code}` : '当前样票只能查看。');
}

function scalar(value) {
  return value === undefined || value === null ? '' : String(value);
}

function buildSampleDraftDiff(request = {}, buyer = {}, items = [], remark = '') {
  const beforeBuyer = request.buyer || snapshotOf(request).buyer || {};
  const beforeItems = request.items || snapshotOf(request).items || [];
  const beforeRemark = request.remark ?? snapshotOf(request).remark ?? '';
  const changes = [];
  [
    ['companyName', '购方名称'], ['taxNumber', '购方税号'], ['address', '购方地址'],
    ['phone', '购方电话'], ['bankName', '购方开户行'], ['bankAccount', '购方账号']
  ].forEach(([key, label]) => {
    if (scalar(beforeBuyer[key]) !== scalar(buyer[key])) {
      changes.push({ path: `buyer.${key}`, label, before: scalar(beforeBuyer[key]), after: scalar(buyer[key]) });
    }
  });
  const itemFields = [
    ['name', '名称'], ['specification', '规格'], ['unit', '单位'],
    ['quantity', '数量'], ['unitPrice', '单价']
  ];
  const itemCount = Math.max(beforeItems.length, items.length);
  for (let index = 0; index < itemCount; index += 1) {
    const before = beforeItems[index] || {};
    const after = items[index] || {};
    itemFields.forEach(([key, label]) => {
      if (scalar(before[key]) !== scalar(after[key])) {
        changes.push({
          path: `items.${index}.${key}`,
          label: `项目 ${index + 1} · ${label}`,
          before: scalar(before[key]),
          after: scalar(after[key])
        });
      }
    });
  }
  if (scalar(beforeRemark) !== scalar(remark)) {
    changes.push({ path: 'remark', label: '备注', before: scalar(beforeRemark), after: scalar(remark) });
  }
  return changes;
}

function evidenceCompleteness(item = {}) {
  const provided = Array.isArray(item.evidenceAttachments)
    ? item.evidenceAttachments
    : Array.isArray(item.evidence) ? item.evidence : [];
  const required = item.kind === 'initial'
    ? ['business_license', 'taxpayer_status', ...(item.applicantIsLegalRepresentative === false ? ['applicant_authorization'] : [])]
    : [];
  const types = Array.from(new Set([...required, ...provided.map((entry) => entry.type).filter(Boolean)]));
  const rows = types.map((type) => {
    const evidence = provided.find((entry) => entry.type === type);
    return {
      type,
      label: EVIDENCE_LABELS[type] || type,
      required: required.includes(type),
      evidence,
      complete: Boolean(evidence?.attachmentId)
    };
  });
  const requiredComplete = rows.filter((row) => row.required).every((row) => row.complete);
  const providedComplete = provided.every((entry) => Boolean(entry.type && entry.attachmentId));
  return {
    rows,
    requiredCount: required.length,
    completedRequiredCount: rows.filter((row) => row.required && row.complete).length,
    complete: requiredComplete && providedComplete
  };
}

function displayFileName(response, fallback) {
  const disposition = response.headers.get('content-disposition') || '';
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match) {
    try { return decodeURIComponent(utf8Match[1]); } catch { return fallback; }
  }
  const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1] || fallback;
}

function Login({ onLogin }) {
  const [tenantId, setTenantId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await requestJson('/admin/auth/login', {
        method: 'POST',
        body: JSON.stringify({ tenantId: tenantId.trim(), accountId: accountId.trim(), password })
      });
      onLogin(acceptSession(data));
    } catch (loginError) {
      setError(loginError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="sample-login-shell">
      <form className="sample-card sample-login" onSubmit={submit}>
        <div className="sample-brand">趣创样票管理</div>
        <h1>登录</h1>
        <p>仅用于主体审核、样票核对和发布治理。</p>
        <label>企业代码<input value={tenantId} onChange={(event) => setTenantId(event.target.value)} autoComplete="organization" required /></label>
        <label>账号<input value={accountId} onChange={(event) => setAccountId(event.target.value)} autoComplete="username" required /></label>
        <label>密码<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
        {error ? <div className="sample-error">{error}</div> : null}
        <button className="sample-primary" disabled={busy}>{busy ? '登录中…' : '登录'}</button>
      </form>
    </main>
  );
}

function Preview({ request }) {
  const template = request?.samplePreview?.sampleTemplate;
  const width = Number(template?.page?.width);
  const height = Number(template?.page?.height);
  const fields = Array.isArray(template?.fields) ? template.fields : [];
  const imageUrl = template?.imageUrl || template?.imagePath || '';
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [imageUrl]);
  const watermark = request?.samplePreview?.watermarkText || (
    sellerVerificationOf(request).status === 'pending'
      ? '主体未核验 · 样票 · 非正式发票 · 不可查验'
      : '样票 · 非正式发票 · 不可查验'
  );
  const valid = template?.coordinateUnit === 'mm' && template?.page?.unit === 'mm'
    && width > 0 && height > 0 && imageUrl && fields.length;
  if (!valid) return <div className="sample-empty">当前申请尚无可展示的冻结样票。</div>;
  if (imageFailed) {
    return <div className="sample-empty sample-template-error">正式样票底图未安装或哈希已失效，当前预览已关闭。请先完成证据包校验。</div>;
  }
  return (
    <div className="sample-preview" style={{ aspectRatio: `${width} / ${height}` }}>
      <img src={imageUrl} alt="冻结样票模板" onError={() => setImageFailed(true)} />
      <strong className="sample-watermark">{watermark}</strong>
      {fields.map((field, index) => (
        <span
          key={`${field.fieldPath || 'field'}-${index}`}
          style={{
            left: `${Number(field.x) / width * 100}%`,
            top: `${Number(field.y) / height * 100}%`,
            width: `${Number(field.w) / width * 100}%`,
            height: `${Number(field.h) / height * 100}%`
          }}
        >{field.value ?? ''}</span>
      ))}
    </div>
  );
}

function SampleEditor({ request, session, onSaved, editable }) {
  const [buyer, setBuyer] = useState(request?.buyer || {});
  const [items, setItems] = useState(request?.items || []);
  const [remark, setRemark] = useState(request?.remark || '');
  const [reason, setReason] = useState('样票字段核对');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const changes = useMemo(
    () => buildSampleDraftDiff(request, buyer, items, remark),
    [request, buyer, items, remark]
  );

  useEffect(() => {
    setBuyer(request?.buyer || {});
    setItems(request?.items || []);
    setRemark(request?.remark || '');
  }, [request?.id, request?.sampleSnapshot?.snapshotHash, request?.sampleRevision]);

  function changeItem(index, key, value) {
    setItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item));
  }

  async function save(event) {
    event.preventDefault();
    setNotice(null);
    if (!editable) {
      setNotice({ type: 'error', text: '当前样票为只读或异常状态，不能保存修订。' });
      return;
    }
    if (!changes.length) {
      setNotice({ type: 'info', text: '尚未修改任何白名单字段。' });
      return;
    }
    setBusy(true);
    try {
      const data = await requestJson(`/issuer/api/requests/${encodeURIComponent(request.id)}/sample`, {
        method: 'PATCH',
        body: JSON.stringify({
          buyer: {
            companyName: buyer.companyName || '', taxNumber: buyer.taxNumber || '',
            address: buyer.address || '', phone: buyer.phone || '',
            bankName: buyer.bankName || '', bankAccount: buyer.bankAccount || '',
            headerType: buyer.headerType || 'company'
          },
          items: items.map((item) => ({
            name: item.name || '', specification: item.specification || '', unit: item.unit || '',
            quantity: item.quantity ?? '', unitPrice: item.unitPrice ?? ''
          })),
          remark, reason, operator: session?.member?.displayName || session?.member?.accountId || '样票审核员'
        })
      });
      setNotice({ type: 'success', text: '样票已生成新修订版本。' });
      onSaved(data.request);
    } catch (saveError) {
      setNotice({ type: 'error', text: saveError.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={`sample-editor${editable ? '' : ' is-readonly'}`} onSubmit={save}>
      <div className="sample-section-heading">
        <div><h3>白名单字段编辑</h3><p>销售方、金额合计、票据元数据和开票人保持只读。</p></div>
        <span className={`sample-state ${editable ? 'success' : 'muted'}`}>{editable ? '可编辑' : '只读'}</span>
      </div>
      {!editable ? <div className="sample-notice error" role="status">{sampleEditBlockMessage(request)}</div> : null}
      <div className="sample-form-grid">
        <label>购方名称<input readOnly={!editable} value={buyer.companyName || ''} onChange={(event) => setBuyer({ ...buyer, companyName: event.target.value })} /></label>
        <label>购方税号<input readOnly={!editable} value={buyer.taxNumber || ''} onChange={(event) => setBuyer({ ...buyer, taxNumber: event.target.value })} /></label>
        <label>地址<input readOnly={!editable} value={buyer.address || ''} onChange={(event) => setBuyer({ ...buyer, address: event.target.value })} /></label>
        <label>电话<input readOnly={!editable} value={buyer.phone || ''} onChange={(event) => setBuyer({ ...buyer, phone: event.target.value })} /></label>
        <label>开户行<input readOnly={!editable} value={buyer.bankName || ''} onChange={(event) => setBuyer({ ...buyer, bankName: event.target.value })} /></label>
        <label>账号<input readOnly={!editable} value={buyer.bankAccount || ''} onChange={(event) => setBuyer({ ...buyer, bankAccount: event.target.value })} /></label>
      </div>
      <div className="sample-items">
        {items.map((item, index) => (
          <div className="sample-item" key={item.id || index}>
            <strong>项目 {index + 1}</strong>
            <input readOnly={!editable} aria-label={`项目${index + 1}名称`} value={item.name || ''} onChange={(event) => changeItem(index, 'name', event.target.value)} placeholder="名称" />
            <input readOnly={!editable} aria-label={`项目${index + 1}规格`} value={item.specification || ''} onChange={(event) => changeItem(index, 'specification', event.target.value)} placeholder="规格" />
            <input readOnly={!editable} aria-label={`项目${index + 1}单位`} value={item.unit || ''} onChange={(event) => changeItem(index, 'unit', event.target.value)} placeholder="单位" />
            <input readOnly={!editable} aria-label={`项目${index + 1}数量`} value={item.quantity ?? ''} onChange={(event) => changeItem(index, 'quantity', event.target.value)} placeholder="数量" />
            <input readOnly={!editable} aria-label={`项目${index + 1}单价`} value={item.unitPrice ?? ''} onChange={(event) => changeItem(index, 'unitPrice', event.target.value)} placeholder="单价" />
          </div>
        ))}
        {!items.length ? <div className="sample-empty compact">当前样票没有可编辑项目行。</div> : null}
      </div>
      <label>备注<textarea readOnly={!editable} value={remark} onChange={(event) => setRemark(event.target.value)} rows="3" /></label>
      <label>修订原因<input readOnly={!editable} value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
      <section className="sample-change-summary" aria-live="polite">
        <div className="sample-section-heading"><div><h4>将变更字段摘要</h4><p>提交前核对本次保存会写入的新值。</p></div><strong>{changes.length} 项</strong></div>
        {changes.length ? (
          <ul>{changes.map((change) => (
            <li key={change.path}><strong>{change.label}</strong><span>{change.before || '（空）'}</span><i>→</i><span>{change.after || '（空）'}</span></li>
          ))}</ul>
        ) : <p className="sample-muted">尚未检测到字段变化。</p>}
      </section>
      {notice ? <div className={`sample-notice ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.text}</div> : null}
      <button className="sample-primary" disabled={busy || !editable || !changes.length}>{busy ? '保存中…' : '保存并生成新修订'}</button>
    </form>
  );
}

function SampleContractSummary({ request }) {
  const snapshot = snapshotOf(request);
  const verification = sellerVerificationOf(request);
  const decision = executionDecisionOf(request);
  const view = sampleRequestView(request);
  const revision = snapshot.revision || request.sampleRevision || 1;
  const snapshotHash = snapshot.snapshotHash || '-';
  const productMode = request.productMode || snapshot.productMode || 'sample_only';
  return (
    <section className="sample-contract-summary" aria-label="样票冻结合同摘要">
      <div className="sample-contract-title">
        <div><strong>{request.requestNo || request.id}</strong><span>冻结样票合同</span></div>
        <span className={`sample-state ${view.tone}`}>{view.label}</span>
      </div>
      <dl>
        <div><dt>产品模式</dt><dd><strong>{productMode}</strong><small>仅样票</small></dd></div>
        <div><dt>主体核验</dt><dd><strong>{SELLER_VERIFICATION_LABELS[verification.status] || verification.status || '未知'}</strong><small>{verification.source || '未声明来源'}</small></dd></div>
        <div><dt>执行决策</dt><dd><strong>{EXECUTION_MODE_LABELS[decision.mode] || decision.mode || '未声明'}</strong><small>{decision.reasonCode || decision.reason || '无原因码'}</small></dd></div>
        <div><dt>Revision</dt><dd><strong>{revision}</strong><small>每次保存递增</small></dd></div>
        <div className="hash-field"><dt>Snapshot Hash</dt><dd><code title={snapshotHash}>{snapshotHash}</code></dd></div>
      </dl>
    </section>
  );
}

function Samples({ session }) {
  const [requests, setRequests] = useState([]);
  const [selected, setSelected] = useState(null);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState('all');
  const [error, setError] = useState('');
  const keywordRef = useRef(keyword);
  const selectedIdRef = useRef(selected?.id || '');
  keywordRef.current = keyword;
  selectedIdRef.current = selected?.id || '';
  const requestCounts = useMemo(() => requests.reduce((counts, item) => {
    const key = sampleRequestView(item).key;
    counts.all += 1;
    counts[key] += 1;
    return counts;
  }, { all: 0, editable: 0, readonly: 0 }), [requests]);
  const visibleRequests = useMemo(
    () => requests.filter((item) => filter === 'all' || sampleRequestView(item).key === filter),
    [requests, filter]
  );

  async function load(silent = false) {
    try {
      const data = await requestJson(`/issuer/api/requests?keyword=${encodeURIComponent(keywordRef.current)}`);
      setRequests(data.requests || []);
      if (!silent && selectedIdRef.current) {
        const refreshed = (data.requests || []).find((item) => item.id === selectedIdRef.current);
        if (refreshed) setSelected(refreshed);
      }
      setError('');
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  async function open(id) {
    try {
      const data = await requestJson(`/issuer/api/requests/${encodeURIComponent(id)}`);
      setSelected(data.request);
      setError('');
    } catch (openError) {
      setError(openError.message);
    }
  }

  function saved(updated) {
    setRequests((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
    open(updated.id);
  }

  useEffect(() => {
    load();
    const timer = setInterval(() => load(true), 15000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section>
      <div className="sample-toolbar"><div><h1>样票核对</h1><p>仅展示和编辑冻结样票，不执行真实税务提交。</p></div><div className="sample-search"><input aria-label="搜索样票" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="申请号或购方" /><button type="button" onClick={() => load()}>查询</button></div></div>
      {error ? <div className="sample-error">{error}</div> : null}
      <div className="sample-filter-bar" aria-label="样票状态筛选">
        {SAMPLE_FILTERS.map((item) => (
          <button type="button" key={item.key} className={filter === item.key ? 'active' : ''} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
            <span>{item.label}</span><strong>{requestCounts[item.key]}</strong>
          </button>
        ))}
      </div>
      <div className="sample-columns">
        <aside className="sample-card sample-list">
          {visibleRequests.length ? visibleRequests.map((item) => {
            const view = sampleRequestView(item);
            return (
              <button className={selected?.id === item.id ? 'active' : ''} key={item.id} onClick={() => open(item.id)}>
                <span className="sample-list-title"><strong>{item.requestNo || item.id}</strong><i className={`sample-state ${view.tone}`}>{view.label}</i></span>
                <span>{item.buyer?.companyName || '未填写购方'}</span>
                <em>{item.statusLabel || item.status || '未声明状态'}</em>
              </button>
            );
          }) : <div className="sample-empty">{requests.length ? '当前筛选下暂无样票' : '暂无样票申请'}</div>}
        </aside>
        <article className="sample-card sample-detail">
          {selected ? <><SampleContractSummary request={selected} /><Preview request={selected} /><SampleEditor key={selected.id} request={selected} session={session} onSaved={saved} editable={sampleRequestView(selected).key === 'editable'} /><details><summary>审计记录</summary><pre>{JSON.stringify(selected.auditTrail || selected.audit || [], null, 2)}</pre></details></> : <div className="sample-empty">请选择一条样票申请。</div>}
        </article>
      </div>
    </section>
  );
}

function SubjectReviewCard({ item, busy, downloading, onDecide, onDownload }) {
  const profile = item.requestedProfile || item.profile || {};
  const completeness = evidenceCompleteness(item);
  const canApprove = completeness.complete;
  return (
    <article className="sample-card subject-review-card">
      <div className="sample-section-heading subject-title">
        <div><h3>{profile.companyName || item.companyName || item.id}</h3><p>{item.kind === 'initial' ? '首次主体申请' : '主体资料变更'} · {item.tenantId || '未声明租户'}</p></div>
        <span className={`sample-state ${canApprove ? 'success' : 'danger'}`}>{canApprove ? '证据完整' : '证据缺失'}</span>
      </div>

      <dl className="subject-meta-grid">
        <div><dt>申请账号</dt><dd>{item.accountId || '-'}</dd></div>
        <div><dt>联系人</dt><dd>{item.contact?.name || '-'} · {item.contact?.phone || '-'}</dd></div>
        <div><dt>法定代表人经办</dt><dd>{item.applicantIsLegalRepresentative === false ? '否，需授权材料' : '是'}</dd></div>
        <div><dt>申请档案哈希</dt><dd><code title={item.requestedProfileHash || '-'}>{item.requestedProfileHash || '-'}</code></dd></div>
        <div><dt>申请原因</dt><dd>{item.reason || '-'}</dd></div>
        <div><dt>申请票种</dt><dd>{(item.requestedInvoiceTypes || []).join('、') || '-'}</dd></div>
      </dl>

      <section className="subject-section">
        <div className="sample-section-heading"><div><h4>主体资料</h4><p>按申请快照展示，不允许审核员直接改写。</p></div></div>
        <dl className="profile-grid">
          {PROFILE_FIELDS.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{Array.isArray(profile[key]) ? profile[key].join('、') : profile[key] || '-'}</dd></div>)}
        </dl>
      </section>

      <section className="subject-section">
        <div className="sample-section-heading">
          <div><h4>附件与证据完整性</h4><p>{completeness.requiredCount ? `必要材料 ${completeness.completedRequiredCount}/${completeness.requiredCount}` : '变更申请按提交范围核验'}</p></div>
          <span className={`sample-state ${canApprove ? 'success' : 'danger'}`}>{canApprove ? '可进入审核' : '阻断通过'}</span>
        </div>
        <div className="evidence-list">
          {completeness.rows.length ? completeness.rows.map((row) => (
            <div className={`evidence-row${row.complete ? '' : ' missing'}`} key={row.type}>
              <div><strong>{row.label}</strong><span>{row.required ? '必要材料' : '补充材料'} · {row.complete ? '已提供' : '缺失'}</span></div>
              {row.complete ? <code>{row.evidence.attachmentId}</code> : <span className="sample-state danger">缺失</span>}
              {row.complete ? (
                <button type="button" disabled={downloading === row.evidence.attachmentId} onClick={() => onDownload(item, row.evidence)}>
                  {downloading === row.evidence.attachmentId ? '下载中…' : '鉴权下载'}
                </button>
              ) : null}
            </div>
          )) : <div className="sample-empty compact">本次申请未提交附件。</div>}
        </div>
      </section>

      <section className="subject-section">
        <div className="sample-section-heading"><div><h4>字段变化</h4><p>审核通过后才会写入当前主体档案。</p></div><strong>{(item.diff || []).length} 项</strong></div>
        {(item.diff || []).length ? <div className="subject-diff-list">{item.diff.map((change, index) => (
          <div key={`${change.key || change.label}-${index}`}><strong>{change.label || change.key}</strong><span>{scalar(change.before) || '（空）'}</span><i>→</i><span>{scalar(change.after) || '（空）'}</span></div>
        ))}</div> : <p className="sample-muted">未返回字段变化明细。</p>}
      </section>

      {(item.auditTrail || []).length ? (
        <details><summary>审核轨迹（{item.auditTrail.length}）</summary><ol className="audit-list">{item.auditTrail.map((event, index) => (
          <li key={`${event.createdAt || 'event'}-${index}`}><strong>{event.action || '记录'}</strong><span>{event.operator || '-'}</span><time>{event.createdAt || '-'}</time><p>{event.reason || '-'}</p></li>
        ))}</ol></details>
      ) : null}

      <div className="subject-actions">
        <button type="button" className="sample-primary" disabled={busy || !canApprove} title={!canApprove ? '必要证据缺失，不能通过' : ''} onClick={() => onDecide(item, 'approve')}>{busy ? '处理中…' : '通过'}</button>
        <button type="button" className="sample-danger" disabled={busy} onClick={() => onDecide(item, 'reject')}>驳回</button>
      </div>
    </article>
  );
}

function SubjectReviews({ session }) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [downloading, setDownloading] = useState('');
  async function load() {
    try {
      const data = await requestJson('/issuer/api/seller-profile-change-requests?status=pending');
      setItems(data.requests || []);
      setError('');
    } catch (loadError) { setError(loadError.message); }
  }
  useEffect(() => { load(); }, []);
  async function decide(item, action) {
    const reason = action === 'approve'
      ? '已核对主体资料与附件'
      : window.prompt('请输入驳回原因', '主体资料或附件需要补充');
    if (!reason) return;
    setBusyId(item.id);
    try {
      await requestJson(`/issuer/api/seller-profile-change-requests/${encodeURIComponent(item.id)}/${action}`, {
        method: 'POST', body: JSON.stringify({ reason, reviewNote: reason })
      });
      await load();
    } catch (decisionError) { setError(decisionError.message); }
    finally { setBusyId(''); }
  }

  async function downloadEvidence(item, evidence) {
    if (!evidence?.attachmentId) return;
    setDownloading(evidence.attachmentId);
    setError('');
    try {
      const response = await fetch(`/issuer/api/seller-profile-change-requests/${encodeURIComponent(item.id)}/evidence/${encodeURIComponent(evidence.attachmentId)}/download`, {
        credentials: 'same-origin'
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.message || payload.displayMessage || '证明材料下载失败');
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = displayFileName(response, `${EVIDENCE_LABELS[evidence.type] || '主体证明材料'}.bin`);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
    } catch (downloadError) {
      setError(downloadError.message);
    } finally {
      setDownloading('');
    }
  }

  return (
    <section>
      <div className="sample-toolbar"><div><h1>主体审核</h1><p>平台审核员只能处理主体申请及其证据。</p></div><button type="button" onClick={load}>刷新</button></div>
      {error ? <div className="sample-error" role="alert">{error}</div> : null}
      <div className="sample-review-list">{items.map((item) => (
        <SubjectReviewCard key={item.id} item={item} busy={busyId === item.id} downloading={downloading} onDecide={decide} onDownload={downloadEvidence} />
      ))}</div>
      {!items.length ? <div className="sample-empty">暂无待审核主体</div> : null}
    </section>
  );
}

function governanceSummary(reports = {}) {
  const checks = Array.isArray(reports.readiness?.checks) ? reports.readiness.checks : [];
  const passedChecks = checks.filter((check) => check.status === 'pass');
  const failedChecks = checks.filter((check) => check.status === 'fail');
  const warningChecks = checks.filter((check) => check.status === 'warn');
  const probeFailures = [
    reports.health && reports.health.ok !== true ? { name: 'health', message: reports.health.fetchError || reports.health.errors?.join('；') || '健康检查未通过' } : null,
    reports.ready && reports.ready.ok !== true ? { name: 'readyz', message: reports.ready.fetchError || reports.ready.errors?.join('；') || '接流量检查未通过' } : null,
    reports.readiness?.fetchError ? { name: 'production_readiness', message: reports.readiness.fetchError } : null
  ].filter(Boolean);
  const incompleteGate = reports.readiness
    && reports.readiness.productionReady !== true
    && !reports.readiness.fetchError
    && !failedChecks.length
    && !warningChecks.length
      ? [{ name: 'production_readiness', message: '严格门禁未给出通过结论' }]
      : [];
  const releasePassed = reports.health?.ok === true
    && reports.ready?.ok === true
    && reports.readiness?.productionReady === true;
  return {
    releasePassed,
    checks,
    passedChecks,
    failedChecks,
    warningChecks,
    blockers: [...probeFailures, ...incompleteGate, ...failedChecks],
    blockingCount: probeFailures.length + incompleteGate.length + failedChecks.length + warningChecks.length
  };
}

function ReleaseGovernance({ session }) {
  const [reports, setReports] = useState({ health: null, ready: null, readiness: null });
  const [busy, setBusy] = useState(false);
  const summary = useMemo(() => governanceSummary(reports), [reports]);
  async function load() {
    setBusy(true);
    const safeRequest = (path) => requestJson(path).catch((error) => ({
      ...(error.payload || {}),
      ok: false,
      fetchError: error.message,
      errorCode: error.code || ''
    }));
    try {
      const [health, ready, readiness] = await Promise.all([
        safeRequest('/health'),
        safeRequest('/readyz'),
        safeRequest('/admin/api/system/production-readiness?strict=1&profile=sample_only')
      ]);
      setReports({ health, ready, readiness });
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { load(); }, []);
  const loaded = Boolean(reports.health || reports.ready || reports.readiness);
  return (
    <section>
      <div className="sample-toolbar"><div><h1>发布治理</h1><p>只读检查产品模式、证据哈希和运行不变量。</p></div><button type="button" disabled={busy} onClick={load}>{busy ? '检查中…' : '重新检查'}</button></div>
      <div className="governance-summary" aria-live="polite">
        <article className={`sample-card governance-kpi ${loaded && summary.releasePassed ? 'pass' : 'block'}`}>
          <span>放行结论</span><strong>{!loaded ? '检查中' : summary.releasePassed ? '通过' : '阻断'}</strong><small>{summary.releasePassed ? '满足 sample_only 严格门禁' : '不可开放新建与编辑'}</small>
        </article>
        <article className="sample-card governance-kpi pass"><span>通过项</span><strong>{summary.passedChecks.length}</strong><small>已满足的门禁检查</small></article>
        <article className="sample-card governance-kpi block"><span>阻断项</span><strong>{summary.blockingCount}</strong><small>含健康、就绪和严格门禁</small></article>
        <article className="sample-card governance-kpi warn"><span>警告项</span><strong>{summary.warningChecks.length}</strong><small>严格模式下同样不能放行</small></article>
      </div>

      <div className="sample-columns governance">
        <article className="sample-card governance-panel">
          <div className="sample-section-heading"><div><h3>阻断摘要</h3><p>先处理阻断，再查看原始响应。</p></div><span className={`sample-state ${summary.blockers.length ? 'danger' : 'success'}`}>{summary.blockers.length ? `${summary.blockers.length} 项` : '无阻断'}</span></div>
          {summary.blockers.length ? <ul className="governance-check-list">{summary.blockers.map((check, index) => (
            <li key={`${check.name || 'check'}-${index}`}><strong>{check.name || '未命名检查'}</strong><span>{check.message || '检查未通过'}</span>{check.owner ? <small>责任人：{check.owner}</small> : null}</li>
          ))}</ul> : <div className="sample-notice success">当前未发现阻断项。</div>}
          {summary.warningChecks.length ? <><h4>警告项</h4><ul className="governance-check-list warning">{summary.warningChecks.map((check, index) => <li key={`${check.name}-${index}`}><strong>{check.name}</strong><span>{check.message || '需复核'}</span></li>)}</ul></> : null}
        </article>
        <article className="sample-card governance-panel">
          <div className="sample-section-heading"><div><h3>通过摘要</h3><p>通过数量不覆盖任何阻断结论。</p></div><span className="sample-state success">{summary.passedChecks.length} 项</span></div>
          {summary.passedChecks.length ? <ul className="governance-check-list passed">{summary.passedChecks.map((check, index) => <li key={`${check.name}-${index}`}><strong>{check.name}</strong><span>{check.message || '已通过'}</span></li>)}</ul> : <div className="sample-empty compact">暂无通过项。</div>}
        </article>
      </div>

      <section className="sample-card governance-raw">
        <h3>原始检查响应</h3>
        <p>仅用于排障与审计，摘要结论以服务端字段为准。</p>
        <details><summary>兼容健康信息</summary><pre>{JSON.stringify(reports.health, null, 2)}</pre></details>
        <details><summary>接流量就绪状态</summary><pre>{JSON.stringify(reports.ready, null, 2)}</pre></details>
        <details><summary>sample_only 严格门禁</summary><pre>{JSON.stringify(reports.readiness, null, 2)}</pre></details>
      </section>
    </section>
  );
}

function App() {
  const [session, setSession] = useState(null);
  const [restoring, setRestoring] = useState(true);
  const [page, setPage] = useState('samples');
  const roles = session?.member?.roles || [];
  const allowedPage = useMemo(() => roleHome(session), [session]);
  useEffect(() => {
    let active = true;
    restoreSession()
      .then((restored) => {
        if (!active) return;
        setSession(restored);
        setPage(roleHome(restored));
      })
      .catch(() => clearSession())
      .finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => { setPage(allowedPage); }, [allowedPage]);
  if (restoring) return <main className="sample-login-shell"><div className="sample-card sample-login">正在恢复登录…</div></main>;
  if (!session) return <Login onLogin={(value) => { setSession(value); setPage(roleHome(value)); }} />;
  async function logout() {
    try { await requestJson('/admin/auth/logout', { method: 'POST', body: JSON.stringify({}) }); } catch { /* session still clears locally */ }
    clearSession();
    setSession(null);
  }
  return <div className="sample-app"><header><div className="sample-brand">趣创样票管理</div><nav>{allowedPage === 'samples' ? <button className={page === 'samples' ? 'active' : ''} onClick={() => setPage('samples')}>样票核对</button> : null}{roles.includes('platform_onboarding_reviewer') ? <button className={page === 'subjects' ? 'active' : ''} onClick={() => setPage('subjects')}>主体审核</button> : null}{roles.includes('platform_release_manager') ? <><button className={page === 'release' ? 'active' : ''} onClick={() => setPage('release')}>发布治理</button><button className={page === 'coordinates' ? 'active' : ''} onClick={() => setPage('coordinates')}>坐标校准</button></> : null}</nav><button onClick={logout}>退出</button></header><main className="sample-content">{page === 'subjects' ? <SubjectReviews session={session} /> : page === 'release' ? <ReleaseGovernance session={session} /> : page === 'coordinates' && roles.includes('platform_release_manager') ? <SampleCoordinateEditor /> : <Samples session={session} />}</main></div>;
}

createRoot(document.getElementById('root')).render(<App />);
