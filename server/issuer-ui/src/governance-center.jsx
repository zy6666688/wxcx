import React, { useEffect, useState } from 'react';
import { RefreshIcon } from 'tdesign-icons-react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Result,
  Space,
  Table,
  Tag,
  Tabs,
  Text
} from './ui.jsx';
import { displayDateTime } from './issuer-format.js';

const STATUS_LABELS = {
  pass: '通过',
  warn: '提醒',
  fail: '阻断',
  not_configured: '未配置',
  precheck: '待预检',
  verified: '已验证',
  auto_open: '已开放',
  paused: '已暂停',
  requested: '已登记',
  recorded: '已登记'
};

const CAPABILITY_LABELS = {
  precheck: '执行预检',
  verified: '验证通过',
  auto_open: '开放自动化',
  paused: '暂停能力'
};

function statusColor(status) {
  if (['pass', 'verified', 'auto_open'].includes(status)) return 'green';
  if (['fail', 'paused'].includes(status)) return 'red';
  if (['warn', 'precheck'].includes(status)) return 'orange';
  return 'default';
}

function capabilitySummary(binding = {}) {
  return [binding.regionKey, binding.invoiceType, binding.businessScenario, binding.actionType]
    .filter(Boolean)
    .join(' / ') || '能力绑定待观察';
}

function CapabilityRelease({ callApi, message, capabilities, transitions, onReload }) {
  const [forms, setForms] = useState({});
  const [saving, setSaving] = useState('');

  function formFor(key) {
    return forms[key] || { evidenceReference: '', evidenceHash: '', reason: '' };
  }

  function updateForm(key, field, value) {
    setForms((current) => ({
      ...current,
      [key]: { ...formFor(key), [field]: value }
    }));
  }

  async function transition(capability, status) {
    const form = formFor(capability.capabilityKey);
    setSaving(`${capability.capabilityKey}:${status}`);
    try {
      await callApi('/admin/api/automation/capabilities', {
        method: 'PUT',
        body: JSON.stringify({
          capabilityKey: capability.capabilityKey,
          status,
          evidenceReference: form.evidenceReference,
          evidenceHash: form.evidenceHash,
          reason: form.reason
        })
      });
      message.success('能力状态已更新');
      await onReload();
    } catch (error) {
      message.error(error.message);
    } finally {
      setSaving('');
    }
  }

  if (!capabilities.length) {
    return <Card className="content-card"><Empty description="暂无已观察能力；申请流程产生能力候选后会显示在这里。" /></Card>;
  }

  return (
    <div className="ops-grid module-grid">
      {capabilities.map((capability) => {
        const allowed = transitions?.[capability.status] || [];
        const form = formFor(capability.capabilityKey);
        return (
          <section className="ops-panel" key={capability.capabilityKey}>
            <div className="ops-panel-head">
              <div>
                <h2>{capabilitySummary(capability.binding)}</h2>
                <p>能力键：{capability.capabilityKey}</p>
              </div>
              <Tag color={statusColor(capability.status)}>{STATUS_LABELS[capability.status] || capability.status}</Tag>
            </div>
            <div className="ops-status-list">
              <div className="ops-status-row"><span>申请观察数</span><strong>{capability.count || 0}</strong></div>
              <div className="ops-status-row"><span>当前状态</span><span>{STATUS_LABELS[capability.status] || capability.status}</span></div>
            </div>
            <Space direction="vertical" style={{ width: '100%', marginTop: 14 }}>
              {allowed.some((status) => ['verified', 'auto_open'].includes(status)) ? (
                <>
                  <Input value={form.evidenceReference} placeholder="证据地址（验证/开放必填）" onChange={(event) => updateForm(capability.capabilityKey, 'evidenceReference', event.target.value)} />
                  <Input value={form.evidenceHash} placeholder="证据 SHA-256（64 位十六进制）" onChange={(event) => updateForm(capability.capabilityKey, 'evidenceHash', event.target.value)} />
                </>
              ) : null}
              {allowed.includes('paused') ? <Input value={form.reason} placeholder="暂停原因" onChange={(event) => updateForm(capability.capabilityKey, 'reason', event.target.value)} /> : null}
              <Space wrap>
                {allowed.map((status) => (
                  <Button
                    key={status}
                    type={status === 'auto_open' ? 'primary' : undefined}
                    danger={status === 'paused'}
                    loading={saving === `${capability.capabilityKey}:${status}`}
                    onClick={() => transition(capability, status)}
                  >
                    {CAPABILITY_LABELS[status] || status}
                  </Button>
                ))}
              </Space>
            </Space>
          </section>
        );
      })}
    </div>
  );
}

function Readiness({ data, sampleOnly }) {
  const checks = data?.checks || [];
  const passCount = checks.filter((check) => check.status === 'pass').length;
  const blockingCount = checks.filter((check) => check.status === 'fail').length;
  return (
    <div>
      <div className="ops-metrics">
        <div className="ops-metric green"><span>通过</span><strong>{passCount}</strong><em>检查项</em></div>
        <div className="ops-metric red"><span>阻断</span><strong>{blockingCount}</strong><em>必须处理</em></div>
        <div className="ops-metric orange"><span>提醒</span><strong>{checks.filter((check) => check.status === 'warn').length}</strong><em>非阻断项</em></div>
        <div className="ops-metric blue"><span>刷新时间</span><strong>{data?.generatedAt ? displayDateTime(data.generatedAt) : '-'}</strong><em>{sampleOnly ? '样票版生产门禁' : '严格生产门禁'}</em></div>
      </div>
      <section className="ops-panel">
        <div className="ops-panel-head"><div><h2>{sampleOnly ? '样票版上线门禁' : '严格 production-readiness'}</h2><p>阻断原因、负责人和最近证据时间来自服务端门禁结果。</p></div></div>
        <Table
          rowKey="name"
          dataSource={checks}
          locale={{ emptyText: <Empty description="暂无门禁检查项" /> }}
          columns={[
            { title: '检查项', dataIndex: 'name' },
            { title: '状态', render: (_, row) => <Tag color={statusColor(row.status)}>{STATUS_LABELS[row.status] || row.status}</Tag> },
            { title: '分类', dataIndex: 'category' },
            { title: '负责人', dataIndex: 'owner' },
            { title: '原因', render: (_, row) => row.message || row.reason || '-' },
            { title: '证据时间', render: (_, row) => row.latestAt ? displayDateTime(row.latestAt) : '-' }
          ]}
        />
      </section>
    </div>
  );
}

function Reports({ reports }) {
  return (
    <section className="ops-panel">
      <div className="ops-panel-head"><div><h2>运行证据</h2><p>只读展示现有脚本登记的备份、恢复、阶段 A 和真实蓝红票报告。</p></div></div>
      <Table
        rowKey="id"
        dataSource={reports}
        locale={{ emptyText: <Empty description="暂无运行证据报告" /> }}
        columns={[
          { title: '类型', render: (_, row) => row.type },
          { title: '状态', render: (_, row) => <Tag color={statusColor(row.status)}>{STATUS_LABELS[row.status] || row.status}</Tag> },
          { title: '摘要', render: (_, row) => row.summary || '-' },
          { title: '登记时间', render: (_, row) => displayDateTime(row.createdAt) }
        ]}
      />
    </section>
  );
}

export function GovernanceCenter({ callApi, message, sampleOnly }) {
  const [readiness, setReadiness] = useState(null);
  const [capabilityData, setCapabilityData] = useState({ states: [], transitions: {}, capabilities: [] });
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [readinessResult, capabilityResult, reportsResult] = await Promise.all([
        callApi(`/admin/api/system/production-readiness?strict=1&profile=${sampleOnly ? 'sample_only' : 'final'}`),
        sampleOnly ? Promise.resolve({ states: [], transitions: {}, capabilities: [] }) : callApi('/admin/api/automation/capabilities'),
        sampleOnly ? Promise.resolve({ reports: [] }) : callApi('/admin/api/ops/reports?limit=100')
      ]);
      setReadiness(readinessResult);
      setCapabilityData(capabilityResult);
      setReports(reportsResult.reports || []);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [sampleOnly]);

  const tabs = [
    { key: 'readiness', label: '上线门禁', children: readiness ? <Readiness data={readiness} sampleOnly={sampleOnly} /> : <Card className="content-card"><Text type="secondary">加载中...</Text></Card> },
    !sampleOnly ? { key: 'capabilities', label: '能力发布', children: <CapabilityRelease callApi={callApi} message={message} capabilities={capabilityData.capabilities || []} transitions={capabilityData.transitions} onReload={load} /> } : null,
    !sampleOnly ? { key: 'reports', label: '运行证据', children: <Reports reports={reports} /> } : null
  ].filter(Boolean);

  return (
    <div className="ops-page governance-page">
      <div className="ops-toolbar">
        <div><h1>生产治理</h1><p>{sampleOnly ? '样票版上线门禁和外部证据的统一只读观察。' : '全国上线门禁、能力状态和运行证据的统一只读观察与受控发布。'}</p></div>
        <div className="ops-toolbar-actions"><Button icon={<RefreshIcon />} loading={loading} onClick={load}>刷新</Button></div>
      </div>
      {error ? <div role="alert"><Card className="content-card"><Result status="error" title="生产治理加载失败" subTitle={error} /><Button onClick={load}>重试</Button></Card></div> : null}
      {sampleOnly ? <Alert type="info" showIcon message="当前版本未开放" description="自动执行、终端、税控和正式文件相关能力不在样票版开放范围内。" /> : null}
      <Tabs items={tabs} />
    </div>
  );
}

export function SubscriptionCenter({ callApi, message }) {
  const [subscription, setSubscription] = useState(null);
  const [error, setError] = useState('');

  async function load() {
    try {
      setError('');
      const data = await callApi('/admin/api/tenant/subscription');
      setSubscription(data.subscription || null);
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  useEffect(() => { load(); }, []);

  if (error) return <div role="alert"><Card className="content-card"><Result status="error" title="套餐与授权加载失败" subTitle={error} /><Button onClick={load}>重试</Button></Card></div>;
  if (!subscription) return <Card className="content-card"><Text type="secondary">加载中...</Text></Card>;

  const policy = subscription.automationPolicy || {};
  const runtime = subscription.runtime || {};
  return (
    <div className="ops-page">
      <div className="ops-toolbar"><div><h1>套餐与授权</h1><p>只展示当前租户的额度、长期自动授权和运行开关。</p></div><Button icon={<RefreshIcon />} onClick={load}>刷新</Button></div>
      <div className="ops-metrics">
        <div className="ops-metric blue"><span>当前套餐</span><strong>{subscription.planName || '未订阅'}</strong><em>{subscription.billingPeriod || '-'}</em></div>
        <div className="ops-metric green"><span>剩余额度</span><strong>{subscription.remaining ?? 0}</strong><em>本账期共 {subscription.limit ?? 0}</em></div>
        <div className="ops-metric orange"><span>长期自动授权</span><strong>{policy.enabled ? '已开启' : '未开启'}</strong><em>{policy.status || '未申请'}</em></div>
      </div>
      <div className="ops-grid module-grid">
        <section className="ops-panel"><div className="ops-panel-head"><div><h2>授权状态</h2><p>授权变更仍由现有审批流程控制。</p></div></div><div className="ops-status-list"><div className="ops-status-row"><span>授权状态</span><Tag color={policy.enabled ? 'green' : 'default'}>{policy.status || '未开启'}</Tag></div><div className="ops-status-row"><span>授权到期</span><span>{policy.expiresAt ? displayDateTime(policy.expiresAt) : '-'}</span></div></div></section>
        <section className="ops-panel"><div className="ops-panel-head"><div><h2>运行开关</h2><p>展示配置状态，不在此处执行灾备或税局操作。</p></div></div><div className="ops-status-list">{Object.entries(runtime).map(([key, value]) => <div className="ops-status-row" key={key}><span>{key}</span><span>{value || '-'}</span></div>)}</div></section>
      </div>
    </div>
  );
}
