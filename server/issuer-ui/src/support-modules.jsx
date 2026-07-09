import React, { useEffect, useState } from 'react';
import { FileExcelIcon, RefreshIcon } from 'tdesign-icons-react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  List,
  Result,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Text
} from './ui.jsx';
import {
  displayActor,
  displayCustomerName,
  displayDateTime,
  displayFieldLabel,
  displayGeneralStatus,
  displayNote,
  displayTechnicalId,
  isForbidden,
  money,
  nextActionInfo
} from './issuer-format.js';

const POLICY_RULE_LABELS = {
  'small-scale-real-estate-lease-2026': '小规模不动产租赁',
  'small-scale-real-estate-sale-2026': '小规模不动产销售',
  'small-scale-used-vehicle-2026': '二手车经销',
  'small-scale-self-produced-agricultural-exempt': '自产农产品免税',
  'small-scale-one-percent-2026-2027': '小规模 1% 优惠',
  'small-scale-three-percent': '小规模 3% 征收率',
  'general-simple-real-estate-housing': '住房出租简易计税',
  'general-simple-real-estate-lease': '不动产租赁简易计税',
  'general-simple-three-percent': '一般纳税人简易计税',
  'general-building-transport-lease-nine-percent': '建筑/运输/不动产 9%',
  'general-goods-thirteen-percent': '货物/动产租赁 13%',
  'general-services-six-percent': '生产生活服务 6%'
};

const POLICY_SCENARIO_LABELS = {
  '*': '通用项目',
  normal: '通用项目',
  construction: '建筑服务',
  cargo_transport: '货物运输',
  real_estate_lease: '不动产租赁',
  real_estate_sale: '不动产销售',
  used_vehicle: '二手车',
  agricultural_purchase: '农产品收购',
  self_produced_agricultural_sale: '自产农产品'
};

const RULE_CATEGORY_LABELS = {
  invoice_field: '票面资料',
  tax_rate: '税率政策',
  account_subject: '编码/科目',
  evidence: '业务资料'
};

const RULE_SEVERITY_LABELS = {
  info: { label: '提示', color: 'blue' },
  warning: { label: '需关注', color: 'orange' },
  blocking: { label: '必须补齐', color: 'red' },
  accountant_review: { label: '会计复核', color: 'orange' }
};

function coverageLabel(item) {
  if (typeof item === 'string') return POLICY_SCENARIO_LABELS[item] || item;
  return item?.label || item?.name || POLICY_SCENARIO_LABELS[item?.scenario] || '待补覆盖场景';
}

function compactFieldLabels(fieldKeys = []) {
  const labels = Array.from(new Set((fieldKeys || []).map(displayFieldLabel).filter(Boolean)));
  if (!labels.length) return '-';
  return labels.slice(0, 4).join('、') + (labels.length > 4 ? `等 ${labels.length} 项` : '');
}

function policyRuleLabel(row = {}) {
  if (POLICY_RULE_LABELS[row.id]) return POLICY_RULE_LABELS[row.id];
  if (row.reason) return String(row.reason).split(/[；。]/)[0];
  return '税率政策';
}

function policyScenarioLabel(value) {
  return String(value || '*')
    .split(',')
    .map((item) => POLICY_SCENARIO_LABELS[item.trim()] || item.trim())
    .filter(Boolean)
    .join('、') || '通用项目';
}

const sellerEvidenceLabels = {
  business_license: '营业执照',
  taxpayer_status: '纳税人资格证明',
  applicant_authorization: '申请人授权材料'
};

function SellerProfileChanges({ callApi, message, operator }) {
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState('pending');
  const [loading, setLoading] = useState(false);
  const [reasons, setReasons] = useState({});

  async function loadChanges() {
    setLoading(true);
    try {
      const params = status ? `?status=${encodeURIComponent(status)}` : '';
      const data = await callApi(`/issuer/api/seller-profile-change-requests${params}`);
      setItems(data.requests || []);
    } catch (error) {
      message.error(error.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadChanges();
  }, [status]);

  async function runCommand(command, item) {
    const approve = command === 'approve';
    const reason = String(reasons[item.id] || (approve ? '资料核对通过' : '')).trim();
    if (!reason) {
      message.warning('请先填写驳回原因');
      return;
    }
    await callApi(`/issuer/api/seller-profile-change-requests/${encodeURIComponent(item.id)}/${command}`, {
      method: 'POST',
      body: JSON.stringify({ operator, reason })
    });
    message.success(approve ? '已通过并写入已核验主体档案' : '已驳回');
    setReasons((current) => ({ ...current, [item.id]: '' }));
    await loadChanges();
  }

  async function downloadEvidence(item, evidence) {
    try {
      const response = await fetch(`/issuer/api/seller-profile-change-requests/${encodeURIComponent(item.id)}/evidence/${encodeURIComponent(evidence.attachmentId)}/download`, { credentials: 'same-origin' });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || data.displayMessage || '证明材料下载失败');
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = sellerEvidenceLabels[evidence.type] || '主体证明材料';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      message.error(error.message);
    }
  }

  const pending = items.filter((item) => item.status === 'pending').length;
  const approved = items.filter((item) => item.status === 'approved').length;
  const rejected = items.filter((item) => item.status === 'rejected').length;
  const activeItem = items.find((item) => item.status === 'pending') || items[0];

  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>主体审核</h1>
          <p>首次主体申请、后续资料变更、证明材料和审核动作集中处理。</p>
        </div>
        <div className="ops-toolbar-actions">
          <Select
            value={status}
            style={{ width: 150 }}
            onChange={setStatus}
            options={[
              { label: '待审核', value: 'pending' },
              { label: '已通过', value: 'approved' },
              { label: '已驳回', value: 'rejected' },
              { label: '全部', value: '' }
            ]}
          />
          <Button icon={<RefreshIcon />} onClick={loadChanges}>刷新</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric warn"><span>待审核</span><strong>{pending}</strong><em>需管理员确认</em></div>
        <div className="ops-metric green"><span>已通过</span><strong>{approved}</strong><em>已写入身份</em></div>
        <div className="ops-metric red"><span>已驳回</span><strong>{rejected}</strong><em>需补资料</em></div>
        <div className="ops-metric blue"><span>当前队列</span><strong>{items.length}</strong><em>{status || '全部状态'}</em></div>
      </div>

      <div className="ops-grid module-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>申请队列</h2>
              <p>申请字段逐项展示，首次开户与后续变更保持同一审核路径。</p>
            </div>
          </div>
          <Table
            rowKey="id"
            loading={loading}
            dataSource={items}
            locale={{ emptyText: <Empty description="暂无待审核主体申请。" /> }}
            columns={[
              { title: '申请', render: (_, row) => <div><strong>{row.kind === 'initial' ? '首次主体申请' : '主体资料变更'}</strong><div className="muted">{row.tenantId || '-'} · {displayDateTime(row.createdAt || row.updatedAt)}</div></div> },
              { title: '变更内容', render: (_, row) => <div className="diff-list">{(row.diff || []).map((item) => <div key={item.key}>{item.label}: {item.before || '-'} → {item.after || '-'}</div>)}</div> },
              { title: '原因', dataIndex: 'reason' },
              { title: '状态', render: (_, row) => <Tag color={row.status === 'pending' ? 'orange' : row.status === 'approved' ? 'green' : 'red'}>{displayGeneralStatus(row.status)}</Tag> }
            ]}
            pagination={false}
          />
        </section>
        <aside className="ops-panel ops-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>审核操作</h2>
              <p>{activeItem ? '待核对企业资料' : '暂无待处理申请'}</p>
            </div>
          </div>
          {activeItem ? (
            <>
              <div className="ops-status-list">
                <div className="ops-status-row"><span>申请类型</span><Tag color="blue">{activeItem.kind === 'initial' ? '首次主体' : '资料变更'}</Tag></div>
                <div className="ops-status-row"><span>申请租户</span><strong>{activeItem.tenantId || '-'}</strong></div>
                <div className="ops-status-row"><span>联系人</span><span>{activeItem.contact?.name || '-'} / {activeItem.contact?.phone || '-'}</span></div>
                {(activeItem.diff || []).slice(0, 6).map((item) => (
                  <div className="ops-status-row" key={item.key}>
                    <span>{item.label}</span>
                    <Tag color="blue">{item.after || '-'}</Tag>
                  </div>
                ))}
              </div>
              {(activeItem.evidence || []).length ? (
                <Space wrap style={{ marginTop: 12 }}>
                  {(activeItem.evidence || []).map((evidence) => (
                    <Button key={evidence.attachmentId} size="small" onClick={() => downloadEvidence(activeItem, evidence)}>
                      查看{sellerEvidenceLabels[evidence.type] || '证明材料'}
                    </Button>
                  ))}
                </Space>
              ) : <Alert className="ops-alert" type="warning" showIcon message="该申请未包含证明材料" />}
              {activeItem.status === 'pending' ? (
                <div className="action-buttons compact">
                  <Input value={reasons[activeItem.id] || ''} onChange={(event) => setReasons((current) => ({ ...current, [activeItem.id]: event.target.value }))} placeholder="审核意见/驳回原因" />
                  <Button type="primary" onClick={() => runCommand('approve', activeItem)}>通过并写入</Button>
                  <Button danger onClick={() => runCommand('reject', activeItem)}>驳回</Button>
                </div>
              ) : <Text type="secondary">{displayDateTime(activeItem.reviewedAt || activeItem.updatedAt)}</Text>}
            </>
          ) : (
            <Alert className="ops-alert" type="info" showIcon message="没有待审核身份变更；无需处理时保持当前企业身份。" />
          )}
        </aside>
      </div>
    </div>
  );
}

function RulesCenter({ callApi, message }) {
  const [menuData, setMenuData] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [rules, setRules] = useState([]);
  const [coverage, setCoverage] = useState(null);
  const [forbidden, setForbidden] = useState(false);

  async function load() {
    setForbidden(false);
    try {
      const [menu, policy, compliance, scenarioCoverage] = await Promise.all([
        callApi('/issuer/api/invoice-menu'),
        callApi('/issuer/api/tax-policies'),
        callApi('/issuer/api/compliance/rules'),
        callApi('/issuer/api/compliance/scenario-coverage')
      ]);
      setMenuData(menu.categories || []);
      setPolicies(policy.rules || []);
      setRules(compliance.rules || []);
      setCoverage(scenarioCoverage);
    } catch (error) {
      if (isForbidden(error)) setForbidden(true);
      else message.error(error.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (forbidden) return <Card className="content-card"><Result status="403" title="需要财务管理员权限" subTitle="项目库、税率政策和会计规则由财务管理员维护。" /></Card>;

  const items = menuData.flatMap((category) => (category.items || []).map((item) => ({ ...item, categoryName: category.name })));
  const uncovered = coverage?.uncoveredScenarios || coverage?.missing || [];
  const formatRate = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '-';
    if (raw.endsWith('%')) return raw;
    const number = Number(raw);
    return Number.isFinite(number) ? `${number * 100}%` : raw;
  };
  const sourceTitle = (source) => source?.title || source?.url || '-';
  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>商品/规则</h1>
          <p>项目库、税率政策、会计规则和场景覆盖统一维护。</p>
        </div>
        <div className="ops-toolbar-actions">
          <Button icon={<RefreshIcon />} onClick={load}>刷新</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric blue"><span>项目库</span><strong>{items.length}</strong><em>商品服务</em></div>
        <div className="ops-metric green"><span>税率政策</span><strong>{policies.length}</strong><em>税码/税率</em></div>
        <div className="ops-metric gold"><span>会计规则</span><strong>{rules.length}</strong><em>审核条件</em></div>
        <div className="ops-metric red"><span>未覆盖场景</span><strong>{uncovered.length}</strong><em>需补规则</em></div>
      </div>

      <div className="ops-grid module-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>规则工作台</h2>
              <p>客户只选择项目和填写事实；税率、税码和开票标准由这里支撑审核。</p>
            </div>
          </div>
          <Tabs items={[
            { key: 'menu', label: `项目库 ${items.length}`, children: <Table size="small" rowKey={(row) => row.id || `${row.categoryName}-${row.title}`} dataSource={items} columns={[
              { title: '分类', dataIndex: 'categoryName' },
              { title: '项目', dataIndex: 'title' },
              { title: '商品服务', dataIndex: 'itemName' },
              { title: '税率', render: (_, row) => formatRate(row.defaultTaxRate) },
              { title: '状态', render: (_, row) => row.enabled === false ? <Tag>停用</Tag> : <Tag color="green">启用</Tag> }
            ]} /> },
            { key: 'policy', label: `开票标准 ${policies.length}`, children: <Table size="small" rowKey={(row) => row.id || row.businessScenario} dataSource={policies} columns={[
              { title: '政策口径', render: (_, row) => <div><strong>{policyRuleLabel(row)}</strong><div className="muted">{row.effectiveStart} 起适用</div></div> },
              { title: '适用业务', render: (_, row) => policyScenarioLabel(row.businessScenario) },
              { title: '税率', render: (_, row) => formatRate(row.defaultTaxRate) },
              { title: '复核', render: (_, row) => row.reviewRequired || row.requiresIssuerConfirmation ? <Tag color="orange">需复核</Tag> : <Tag color="green">已锁定</Tag> },
              { title: '官方依据', render: (_, row) => {
                const sources = row.sourceDetails || [];
                if (!sources.length) return '-';
                return (
                  <div className="diff-list">
                    {sources.slice(0, 2).map((source) => (
                      <div key={source.id || source.url}>
                        <a href={source.url} target="_blank" rel="noreferrer">{sourceTitle(source)}</a>
                        <div className="muted">{source.issuer} · 核验 {source.verifiedAt || '-'}</div>
                      </div>
                    ))}
                  </div>
                );
              } },
              { title: '原因', dataIndex: 'reason' }
            ]} /> },
            { key: 'rules', label: `会计规则 ${rules.length}`, children: <Table size="small" rowKey={(row) => row.id || row.label} dataSource={rules} columns={[
              { title: '规则', dataIndex: 'label' },
              { title: '核对范围', render: (_, row) => RULE_CATEGORY_LABELS[row.category] || '业务规则' },
              { title: '处理方式', render: (_, row) => {
                const severity = RULE_SEVERITY_LABELS[row.severity] || { label: '会计复核', color: 'orange' };
                return <Tag color={severity.color}>{severity.label}</Tag>;
              } },
              { title: '核对内容', render: (_, row) => compactFieldLabels(row.fieldKeys) }
            ]} /> },
            { key: 'coverage', label: `场景覆盖 ${uncovered.length}`, children: uncovered.length ? <List dataSource={uncovered} renderItem={(item) => <List.Item><Text>{coverageLabel(item)}</Text></List.Item>} /> : <Result title="当前没有发现未覆盖场景" /> }
          ]} />
        </section>
        <aside className="ops-panel ops-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>规则状态</h2>
              <p>上线前优先补齐阻断场景。</p>
            </div>
          </div>
          <div className="ops-status-list">
            <div className="ops-status-row"><span>项目库</span><Tag color="green">{items.length} 项</Tag></div>
            <div className="ops-status-row"><span>政策规则</span><Tag color="green">{policies.length} 条</Tag></div>
            <div className="ops-status-row"><span>会计规则</span><Tag color="blue">{rules.length} 条</Tag></div>
            <div className="ops-status-row"><span>场景缺口</span><Tag color={uncovered.length ? 'red' : 'green'}>{uncovered.length}</Tag></div>
          </div>
          <Alert className="ops-alert" type="info" showIcon message="小程序端不开放客户自选税率，由政策库和会计端锁定。" />
        </aside>
      </div>
    </div>
  );
}

function InvoiceManagement({ requests, loadRequestDetail }) {
  const rows = requests.filter((item) => ['issued', 'cancelled', 'issue_failed'].includes(item.status));
  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>发票管理</h1>
          <p>正式发票查询、失败补救、红字和作废入口。</p>
        </div>
        <div className="ops-toolbar-actions">
          <Input placeholder="申请编号 / 购买方 / 票号" style={{ width: 260 }} />
          <Button type="primary">查询</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric green"><span>已完成</span><strong>{rows.filter((item) => item.status === 'issued').length}</strong><em>正式票</em></div>
        <div className="ops-metric red"><span>失败待处理</span><strong>{rows.filter((item) => item.status === 'issue_failed').length}</strong><em>需补救</em></div>
        <div className="ops-metric gold"><span>已作废申请</span><strong>{rows.filter((item) => item.status === 'cancelled').length}</strong><em>保留记录</em></div>
        <div className="ops-metric blue"><span>当前列表</span><strong>{rows.length}</strong><em>可查详情</em></div>
      </div>

      <div className="ops-grid module-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>订单 / 查询 / 红冲入口</h2>
              <p>从正式票记录进入红冲、作废、重开和文件回看。</p>
            </div>
          </div>
          <Table rowKey="id" dataSource={rows} columns={[
            { title: '申请编号', dataIndex: 'requestNo' },
            { title: '购买方', render: (_, row) => displayCustomerName(row.buyer?.companyName) },
            { title: '金额', render: (_, row) => money(row.totalAmount) },
            { title: '状态', render: (_, row) => <Tag color={nextActionInfo(row).color}>{nextActionInfo(row).label}</Tag> },
            { title: '正式票号', dataIndex: 'formalInvoiceNumber' },
            { title: '操作', render: (_, row) => <Button size="small" onClick={() => loadRequestDetail(row.id)}>查看详情</Button> }
          ]} />
        </section>
        <aside className="ops-panel ops-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>处理规则</h2>
              <p>电子票异常优先走红字流程。</p>
            </div>
          </div>
          <div className="check-step"><b>1</b><span>查询正式票文件</span><em className="ok">可用</em></div>
          <div className="check-step"><b>2</b><span>判断红字/作废路径</span><em className="warn">需确认</em></div>
          <div className="check-step"><b>3</b><span>回到申请详情处理</span><em>待执行</em></div>
          <Alert className="ops-alert" type="info" showIcon message="红冲、作废和重开从已开票记录进入；负数票仅是红冲结果，不作为独立票种。" />
        </aside>
      </div>
    </div>
  );
}

const reportingTypeLabels = {
  clear_card: '抄报清卡',
  disk_sync: '税控盘信息',
  monitoring: '监控信息',
  summary: '汇总统计'
};

function TaxReportingCenter({ askUser, callApi, message }) {
  const [data, setData] = useState({ records: [], summary: {} });
  const [forbidden, setForbidden] = useState(false);
  const [autoRunning, setAutoRunning] = useState(false);

  async function load() {
    try {
      setForbidden(false);
      setData(await callApi('/issuer/api/tax-reporting'));
    } catch (error) {
      if (isForbidden(error)) setForbidden(true);
      else message.error(error.message);
    }
  }

  async function addRecord(type) {
    const period = await askUser('期间', new Date().toISOString().slice(0, 7));
    if (!period) return;
    const reason = await askUser('记录说明');
    if (!reason) return;
    await callApi('/issuer/api/tax-reporting/records', {
      method: 'POST',
      body: JSON.stringify({ type, period, reason, status: 'done', operator: localStorage.getItem('issuerOperator') || '' })
    });
    await load();
    message.success('抄报记录已登记');
  }

  async function runAutoReport() {
    const bridge = data.bridge || {};
    const period = data.summary?.currentPeriod || new Date().toISOString().slice(0, 7);
    if (!bridge.configured) {
      message.warning('设备桥未配置，请先配置真实税控设备命令');
      return;
    }
    if (!window.confirm(`确认调用 ${bridge.command || '税控设备桥'} 执行 ${period} 自动抄报？`)) return;
    setAutoRunning(true);
    try {
      await callApi('/issuer/api/tax-reporting/auto-report', {
        method: 'POST',
        body: JSON.stringify({
          type: 'clear_card',
          period,
          operator: localStorage.getItem('issuerOperator') || ''
        })
      });
      await load();
      message.success('税控设备已确认抄报成功');
    } catch (error) {
      await load();
      message.error(error.message);
    } finally {
      setAutoRunning(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (forbidden) return <Card className="content-card"><Result status="403" title="需要财务管理员权限" subTitle="抄报清卡、税控盘信息和汇总统计由财务管理员登记。" /></Card>;

  const records = data.records || [];
  const summary = data.summary || {};
  const bridge = data.bridge || {};

  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>抄报清卡</h1>
          <p>抄报、清卡、税控盘信息和汇总统计的人工登记台账。</p>
        </div>
        <div className="ops-toolbar-actions">
          <Button icon={<RefreshIcon />} onClick={load}>刷新</Button>
          <Button
            aria-disabled={!bridge.configured || autoRunning}
            loading={autoRunning}
            disabled={!bridge.configured || autoRunning}
            onClick={runAutoReport}
          >
            {bridge.configured ? '自动抄报' : '设备桥未配置'}
          </Button>
          <Button type="primary" onClick={() => addRecord('clear_card')}>登记清卡</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric blue"><span>抄报记录</span><strong>{records.length}</strong><em>全部期间</em></div>
        <div className="ops-metric green"><span>已完成</span><strong>{records.filter((item) => item.status === 'done').length}</strong><em>人工确认</em></div>
        <div className="ops-metric gold"><span>当前税期</span><strong>{summary.currentPeriod || '-'}</strong><em>本期 {summary.currentPeriodCount || 0} 条</em></div>
        <div className="ops-metric warn"><span>待检查</span><strong>{records.filter((item) => item.status !== 'done').length}</strong><em>需跟进</em></div>
      </div>

      <div className="ops-grid module-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>抄报记录</h2>
              <p>保留期间、状态、操作人、说明和登记时间。</p>
            </div>
          </div>
          <Table rowKey="id" dataSource={records} columns={[
            { title: '类型', render: (_, row) => reportingTypeLabels[row.type] || row.type },
            { title: '期间', dataIndex: 'period' },
            { title: '状态', render: (_, row) => displayGeneralStatus(row.status) },
            { title: '操作人', render: (_, row) => displayActor(row.operator) },
            { title: '说明', render: (_, row) => displayNote(row.reason) },
            { title: '时间', render: (_, row) => displayDateTime(row.createdAt) }
          ]} />
        </section>
        <aside className="ops-panel ops-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>登记操作</h2>
              <p>不代替税局确认页面，只记录结果。</p>
            </div>
          </div>
          <div className="action-buttons compact">
            {Object.entries(reportingTypeLabels).map(([type, label]) => <Button key={type} onClick={() => addRecord(type)}>{label}</Button>)}
          </div>
          <Alert
            className="ops-alert"
            type={bridge.configured ? 'success' : 'warning'}
            showIcon
            message={bridge.configured
              ? `设备桥已配置：${bridge.command || '真实税控设备'}；自动结果仍以税局返回为准。`
              : '设备桥未配置：当前只允许人工登记，不会伪造自动抄报成功。'}
          />
        </aside>
      </div>
    </div>
  );
}

const exceptionTypeLabels = {
  invoice_issue_failed: '开票失败',
  provider_mismatch: '服务商对账异常',
  supplement_required: '客户补资料',
  manual_required: '需人工处理',
  compliance_blocked: '规则阻断',
  file_missing: '文件待补'
};

function exceptionTypeLabel(value) {
  return exceptionTypeLabels[String(value || '').trim()] || '异常事项';
}

function ExceptionCenter({ askUser, callApi, message, loadRequests, operator, sampleOnly }) {
  const [tasks, setTasks] = useState([]);
  const [status, setStatus] = useState('open');

  async function load() {
    try {
      const data = await callApi(`/issuer/api/exception-tasks?status=${encodeURIComponent(status)}`);
      setTasks(data.tasks || []);
    } catch (error) {
      message.error(error.message);
    }
  }

  async function reconcileProvider() {
    try {
      const data = await callApi('/issuer/api/provider-reconcile', {
        method: 'POST',
        body: JSON.stringify({ operator: operator || localStorage.getItem('issuerOperator') || '中控台', limit: 20 })
      });
      await loadRequests(true);
      message.success(`服务商对账完成：检查 ${data.checked} 条，更新 ${data.updated} 条，失败 ${data.failed} 条`);
    } catch (error) {
      if (error.code === 'ISSUER_MANUAL_MODE') message.warning(error.message);
      else message.error(error.message);
    }
  }

  async function resolveTask(task) {
    const reason = await askUser('处理说明');
    if (!reason) return;
    await callApi(`/issuer/api/exception-tasks/${encodeURIComponent(task.id)}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify({ operator: localStorage.getItem('issuerOperator') || '', reason })
    });
    await load();
    message.success('异常已处理');
  }

  useEffect(() => {
    load();
  }, [status]);

  const openCount = tasks.filter((item) => item.status !== 'resolved').length;
  const resolvedCount = tasks.filter((item) => item.status === 'resolved').length;

  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>异常/审计</h1>
          <p>{sampleOnly ? '样票阻断任务、审计导出和人工处理说明。' : '阻断任务、服务商对账、导出和人工处理说明。'}</p>
        </div>
        <div className="ops-toolbar-actions">
          <Select value={status} style={{ width: 140 }} onChange={setStatus} options={[{ value: 'open', label: '待处理' }, { value: 'resolved', label: '已处理' }, { value: '', label: '全部' }]} />
          <Button icon={<RefreshIcon />} onClick={load}>刷新</Button>
          {!sampleOnly ? <Button type="primary" onClick={reconcileProvider}>服务商对账</Button> : null}
          <Button icon={<FileExcelIcon />} onClick={() => window.open('/issuer/api/requests/export.csv', '_blank')}>导出 CSV</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric red"><span>当前异常</span><strong>{tasks.length}</strong><em>{status || '全部状态'}</em></div>
        <div className="ops-metric warn"><span>待处理</span><strong>{openCount}</strong><em>阻断任务</em></div>
        <div className="ops-metric green"><span>已处理</span><strong>{resolvedCount}</strong><em>有处理说明</em></div>
        <div className="ops-metric blue"><span>导出</span><strong>CSV</strong><em>申请明细</em></div>
      </div>

      <div className="ops-grid module-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>异常任务（{tasks.length}）</h2>
              <p>{sampleOnly ? '只处理样票阻断任务和审计导出。' : '只处理阻断任务和导出，不混入规则维护或自动化控制。'}</p>
            </div>
          </div>
          <Table rowKey="id" dataSource={tasks} locale={{ emptyText: <Empty description="暂无异常任务；这表示当前没有阻断处理。" /> }} columns={[
            { title: '异常事项', render: (_, row) => <div><strong>{exceptionTypeLabel(row.type)}</strong><div className="muted">{displayNote(row.code)}</div></div> },
            { title: '客户说明', render: (_, row) => row.userMessage || '-' },
            { title: '处理建议', render: (_, row) => row.operatorSuggestion || '-' },
            { title: '关联申请', render: (_, row) => displayTechnicalId(row.invoiceRequestId, '相关申请') },
            { title: '状态', render: (_, row) => <Tag color={row.status === 'resolved' ? 'green' : 'orange'}>{displayGeneralStatus(row.status)}</Tag> },
            { title: '操作', render: (_, row) => row.status === 'resolved' ? '-' : <Button size="small" onClick={() => resolveTask(row)}>标记处理</Button> }
          ]} />
        </section>
        <aside className="ops-panel ops-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>处理与审计</h2>
              <p>高风险动作保留后台审计路径。</p>
            </div>
          </div>
          <div className="check-step"><b>1</b><span>定位异常申请</span><em className={openCount ? 'warn' : 'ok'}>{openCount ? '需处理' : '完成'}</em></div>
          <div className="check-step"><b>2</b><span>补充处理说明</span><em>待执行</em></div>
          <div className="check-step"><b>3</b><span>导出留档</span><em className="ok">可用</em></div>
          <Alert className="ops-alert" type="info" showIcon message={sampleOnly ? '样票版不执行服务商对账或正式业务补救。' : '异常页只处理阻断任务和导出，不把规则维护、自动化控制混在这里。'} />
        </aside>
      </div>
    </div>
  );
}

export { ExceptionCenter, InvoiceManagement, RulesCenter, SellerProfileChanges, TaxReportingCenter };
