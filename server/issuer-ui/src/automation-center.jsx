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

function AutomationCenter({ auth, callApi, message, tenantId }) {
  const [queue, setQueue] = useState({ jobs: [], agents: [] });
  const [vms, setVms] = useState({ vms: [], summary: {} });
  const [preflight, setPreflight] = useState(null);
  const [runtime, setRuntime] = useState(null);
  const [automationPolicy, setAutomationPolicy] = useState(null);
  const [policyApproval, setPolicyApproval] = useState(null);
  const [policyForm, setPolicyForm] = useState({
    allowBlue: true,
    allowRed: false,
    singleBlueLimitYuan: '10000',
    singleRedLimitYuan: '5000',
    dailyAutoLimitYuan: '100000',
    validityDays: '90'
  });
  const [runtimeReason, setRuntimeReason] = useState('');
  const [credential, setCredential] = useState(null);
  const [unknownJob, setUnknownJob] = useState(null);
  const [unknownFiles, setUnknownFiles] = useState([]);
  const [unknownForm, setUnknownForm] = useState({ outcome: 'manual_required', evidenceReference: '', reason: '', formalInvoiceNumber: '', formalInvoiceFileId: '' });
  const [taxBinding, setTaxBinding] = useState({ account: '', portalUrl: '', loginMode: 'password_sms', password: '' });
  const [terminals, setTerminals] = useState([]);
  const [terminalForm, setTerminalForm] = useState({ id: '', sellerTaxNumber: '', sellerCompanyName: '', agentId: '', vmId: '' });
  const permissions = auth?.session?.permissions || [];
  const can = (permission) => permissions.includes('*') || permissions.includes(permission);

  async function load() {
    try {
      const [queueData, vmData, preflightData, runtimeData, bindingData, terminalData, settingsData, approvalData] = await Promise.all([
        callApi('/issuer/api/automation-queue'),
        callApi('/issuer/api/automation-vms'),
        callApi('/issuer/api/automation-preflight?region=jiangsu-suzhou'),
        callApi('/issuer/api/automation-runtime'),
        can('provider.manage') ? callApi('/issuer/api/tax-portal-binding') : Promise.resolve(null),
        can('provider.manage') ? callApi('/issuer/api/tax-terminals') : Promise.resolve({ terminals: [] }),
        can('member.manage') ? callApi('/admin/api/tenant/settings') : Promise.resolve(null),
        can('member.manage') ? callApi('/admin/api/tenant/automation-policy/approval') : Promise.resolve(null)
      ]);
      setQueue(queueData);
      setVms(vmData);
      setPreflight(preflightData);
      setRuntime(runtimeData);
      if (settingsData) setAutomationPolicy(settingsData.settings?.automationPolicy || null);
      if (approvalData) setPolicyApproval(approvalData.approval || null);
      if (bindingData) setTaxBinding({ ...bindingData.taxPortalLogin, password: '' });
      setTerminals(terminalData.terminals || []);
    } catch (error) {
      message.error(error.message);
    }
  }

  async function showEvidence(job) {
    try {
      const data = await callApi(`/issuer/api/automation-jobs/${encodeURIComponent(job.id)}/evidence`);
      const verdict = data.job?.complianceAgentVerdict;
      const rows = [
        { label: '任务状态', value: displayGeneralStatus(data.job?.status || job.status) },
        { label: '申请编号', value: data.job?.requestNo || job.requestNo || displayTechnicalId(job.invoiceRequestId, '已关联申请') },
        { label: '字段核对', value: `${(data.fieldSnapshot || []).length} 项` },
        { label: '过程记录', value: `${(data.evidence || []).length} 条` },
        { label: '最近步骤', value: displayNote((data.steps || []).slice(-1)[0]?.message || (data.steps || []).slice(-1)[0]?.step) }
      ];
      Modal.info({
        title: '核对记录',
        width: 760,
        content: (
          <div>
            {verdict ? <ComplianceAgentVerdict verdict={verdict} /> : <Alert type="warning" showIcon message="暂无开票员准则判定；请重新发起或刷新自动化任务。" />}
            <Table
              size="small"
              pagination={false}
              rowKey="label"
              dataSource={rows}
              columns={[
                { title: '项目', dataIndex: 'label' },
                { title: '内容', dataIndex: 'value' }
              ]}
            />
          </div>
        )
      });
    } catch (error) {
      message.error(error.message);
    }
  }

  async function openUnknown(job) {
    setUnknownJob(job);
    setUnknownForm({ outcome: 'manual_required', evidenceReference: '', reason: '', formalInvoiceNumber: '', formalInvoiceFileId: '' });
    try {
      const data = await callApi(`/issuer/api/requests/${encodeURIComponent(job.invoiceRequestId)}/files`);
      setUnknownFiles((data.files || []).filter((file) => String(file.role || '').startsWith('formal_invoice_')));
    } catch (error) {
      setUnknownFiles([]);
      message.warning(`正式文件加载失败：${error.message}`);
    }
  }

  async function resolveUnknown() {
    if (!unknownJob) return;
    const payload = {
      outcome: unknownForm.outcome,
      evidenceReference: unknownForm.evidenceReference.trim()
    };
    const reason = unknownForm.reason.trim();
    if (!payload.evidenceReference || !reason) return message.warning('证据引用和原因不能为空');
    if (payload.outcome === 'issued') {
      payload.formalInvoiceNumber = unknownForm.formalInvoiceNumber.trim();
      payload.formalInvoiceFileId = unknownForm.formalInvoiceFileId;
      if (!payload.formalInvoiceNumber || !payload.formalInvoiceFileId) return message.warning('已开票结论必须选择正式文件并填写正式票号');
    }
    try {
      await callApi('/issuer/api/control-center/commands', {
        method: 'POST',
        body: JSON.stringify({ command: 'resolve_unknown_result', jobId: unknownJob.id, reason, payload })
      });
      message.success('未知结果已完成对账');
      setUnknownJob(null);
      await load();
    } catch (error) {
      message.error(error.message);
    }
  }

  async function updateRuntime(scope, paused) {
    const reason = runtimeReason.trim();
    if (!reason) return message.warning('暂停或恢复必须填写原因');
    try {
      await callApi('/issuer/api/automation-runtime', {
        method: 'PUT',
        body: JSON.stringify({ scope, tenantId: scope === 'tenant' ? tenantId : undefined, paused, reason })
      });
      setRuntimeReason('');
      message.success(paused ? '自动化通道已暂停' : '自动化通道已恢复');
      await load();
    } catch (error) {
      message.error(error.message);
    }
  }

  async function updateRealSubmit(realSubmitEnabled) {
    const reason = runtimeReason.trim();
    if (!reason) return message.warning('启用或关闭真实提交必须填写授权原因');
    try {
      await callApi('/issuer/api/automation-runtime', {
        method: 'PUT',
        body: JSON.stringify({ scope: 'tenant', tenantId, realSubmitEnabled, reason })
      });
      setRuntimeReason('');
      message.success(realSubmitEnabled ? '当前企业真实提交已启用' : '当前企业真实提交已关闭');
      await load();
    } catch (error) {
      message.error(error.message);
    }
  }

  async function requestAutomationPolicyApproval() {
    const toCents = (value) => Math.round(Number(value) * 100);
    const payload = {
      allowBlue: policyForm.allowBlue,
      allowRed: policyForm.allowRed,
      singleBlueLimitCents: toCents(policyForm.singleBlueLimitYuan),
      singleRedLimitCents: toCents(policyForm.singleRedLimitYuan),
      dailyAutoLimitCents: toCents(policyForm.dailyAutoLimitYuan),
      validityDays: Number(policyForm.validityDays)
    };
    if (![payload.singleBlueLimitCents, payload.singleRedLimitCents, payload.dailyAutoLimitCents, payload.validityDays].every(Number.isFinite)) {
      return message.warning('授权额度和有效期必须是有效数字');
    }
    try {
      const data = await callApi('/admin/api/tenant/automation-policy/approval', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setPolicyApproval(data.approval || null);
      message.success('长期自动授权已发送企业微信审批');
    } catch (error) {
      message.error(error.message);
    }
  }

  async function revokeAutomationPolicy() {
    const reason = runtimeReason.trim();
    if (!reason) return message.warning('撤销长期授权必须填写原因');
    try {
      const data = await callApi('/admin/api/tenant/automation-policy/revoke', {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
      setAutomationPolicy(data.policy || null);
      setRuntimeReason('');
      message.success('长期自动授权已即时撤销');
    } catch (error) {
      message.error(error.message);
    }
  }

  async function rotateCredential(agent) {
    try {
      const data = await callApi(`/issuer/api/vm-agents/${encodeURIComponent(agent.id)}/credential`, {
        method: 'POST',
        body: JSON.stringify({ tenantId: agent.tenantId || tenantId, terminalId: agent.terminalId || agent.vmId || agent.id })
      });
      setCredential(data);
      message.success('新凭证已生成；明文只显示本次');
      await load();
    } catch (error) {
      message.error(error.message);
    }
  }

  async function revokeCredential(agent) {
    try {
      await callApi(`/issuer/api/vm-agents/${encodeURIComponent(agent.id)}/credential`, { method: 'DELETE' });
      setCredential(null);
      message.success('Agent 凭证已撤销');
      await load();
    } catch (error) {
      message.error(error.message);
    }
  }

  async function saveTaxBinding() {
    if (!taxBinding.account || !taxBinding.portalUrl) return message.warning('税局账号和入口 URL 必填');
    try {
      const data = await callApi('/issuer/api/tax-portal-binding', {
        method: 'PUT',
        body: JSON.stringify(taxBinding)
      });
      setTaxBinding({ ...data.taxPortalLogin, password: '' });
      message.success('税局账号绑定已保存');
    } catch (error) {
      message.error(error.message);
    }
  }

  async function saveTerminal() {
    if (!terminalForm.id || !terminalForm.sellerTaxNumber) return message.warning('终端编号和销售方税号必填');
    try {
      await callApi('/issuer/api/tax-terminals', {
        method: 'POST',
        body: JSON.stringify({
          ...terminalForm,
          tenantId,
          deviceKind: 'digital_tax_account',
          executionMode: 'vm_agent',
          region: 'jiangsu-suzhou',
          status: 'offline',
          loginState: 'needs_auth',
          quotaState: 'unknown'
        })
      });
      setTerminalForm({ id: '', sellerTaxNumber: '', sellerCompanyName: '', agentId: '', vmId: '' });
      message.success('税务终端绑定已保存');
      await load();
    } catch (error) {
      message.error(error.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const summary = queue.summary || {};
  const checks = preflight?.checks || [];
  const jobs = queue.activeJobs || queue.jobs || [];
  const vmRows = vms.vms || [];
  const agents = Array.from(new Map([
    ...(queue.agents || []),
    ...vmRows.filter((row) => row.agentId).map((row) => ({ ...row, id: row.agentId, vmId: row.id }))
  ].map((agent) => [agent.id, agent])).values());

  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>执行观察</h1>
          <p>查看待处理任务、核对记录、终端心跳和前置检查；不在这里发起开票。</p>
        </div>
        <div className="ops-toolbar-actions">
          <Button icon={<RefreshIcon />} onClick={load}>刷新观察</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric green"><span>在线终端</span><strong>{summary.liveAgentCount || (queue.agents || []).length}</strong><em>有心跳</em></div>
        <div className="ops-metric blue"><span>空闲终端</span><strong>{summary.idleAgentCount || 0}</strong><em>无当前任务</em></div>
        <div className="ops-metric gold"><span>队列任务</span><strong>{summary.queuedCount ?? jobs.length}</strong><em>排队中</em></div>
        <div className="ops-metric warn"><span>结果未知</span><strong>{jobs.filter((job) => job.status === 'result_unknown').length}</strong><em>禁止自动重试</em></div>
        <div className="ops-metric red"><span>终端资源</span><strong>{vms.summary?.total || vmRows.length}</strong><em>只读观察</em></div>
        <div className={`ops-metric ${preflight?.ok ? 'green' : 'orange'}`}><span>前置检查</span><strong>{preflight?.ok ? '通过' : '待查'}</strong><em>{checks.length} 项</em></div>
      </div>

      <section className="ops-panel">
        <div className="ops-panel-head">
          <div>
            <h2>自动化安全开关</h2>
            <p>Redis 不可用时保持安全暂停；任何变更都必须填写原因并留痕。</p>
          </div>
        </div>
        <Alert
          className="ops-alert"
          type={runtime?.failClosed || runtime?.global?.paused || runtime?.tenant?.paused ? 'warning' : 'success'}
          showIcon
          message={runtime?.failClosed ? '运行时依赖不可用，已安全暂停' : `全局：${runtime?.global?.paused ? '已暂停' : '运行中'}；当前企业：${runtime?.tenant?.paused ? '已暂停' : '运行中'}；真实提交：${runtime?.tenant?.realSubmitEnabled ? '已授权' : '关闭'}`}
        />
        {can('invoice.request.manual_intervene') ? (
          <Space wrap style={{ width: '100%' }}>
            <Input value={runtimeReason} placeholder="暂停或恢复原因（必填）" onChange={(event) => setRuntimeReason(event.target.value)} />
            <Button danger onClick={() => updateRuntime('global', true)}>全局暂停</Button>
            <Button onClick={() => updateRuntime('global', false)}>全局恢复</Button>
            <Button danger onClick={() => updateRuntime('tenant', true)}>暂停当前企业</Button>
            <Button onClick={() => updateRuntime('tenant', false)}>恢复当前企业</Button>
            <Button danger onClick={() => updateRealSubmit(true)}>启用当前企业真实提交</Button>
            <Button onClick={() => updateRealSubmit(false)}>关闭当前企业真实提交</Button>
          </Space>
        ) : <Text type="secondary">当前账号无人工干预权限，只能查看状态。</Text>}
      </section>

      {can('member.manage') ? (
        <section className="ops-panel">
          <div className="ops-panel-head">
            <div>
              <h2>企业微信长期自动授权</h2>
              <p>审批自动模式、蓝红权限、金额边界、凭证版本和 90 天内有效期；白名单内单张票不再逐票审批。</p>
            </div>
            <Tag color={automationPolicy?.enabled ? 'green' : policyApproval ? 'orange' : 'default'}>
              {automationPolicy?.enabled ? `有效至 ${displayDateTime(automationPolicy.expiresAt)}` : policyApproval ? '等待审批' : '未授权'}
            </Tag>
          </div>
          <div className="automation-policy-form">
            <label><input type="checkbox" checked={policyForm.allowBlue} onChange={(event) => setPolicyForm((current) => ({ ...current, allowBlue: event.target.checked }))} /> 蓝票自动权限</label>
            <label><input type="checkbox" checked={policyForm.allowRed} onChange={(event) => setPolicyForm((current) => ({ ...current, allowRed: event.target.checked }))} /> 全额红冲自动权限</label>
            <Input value={policyForm.singleBlueLimitYuan} placeholder="蓝票单张上限（元）" onChange={(event) => setPolicyForm((current) => ({ ...current, singleBlueLimitYuan: event.target.value }))} />
            <Input value={policyForm.singleRedLimitYuan} placeholder="红票单张上限（元）" onChange={(event) => setPolicyForm((current) => ({ ...current, singleRedLimitYuan: event.target.value }))} />
            <Input value={policyForm.dailyAutoLimitYuan} placeholder="每日自动总额（元）" onChange={(event) => setPolicyForm((current) => ({ ...current, dailyAutoLimitYuan: event.target.value }))} />
            <Input value={policyForm.validityDays} placeholder="有效期（天，最多 90）" onChange={(event) => setPolicyForm((current) => ({ ...current, validityDays: event.target.value }))} />
          </div>
          <Space wrap>
            <Button type="primary" disabled={Boolean(policyApproval)} onClick={requestAutomationPolicyApproval}>发起长期授权审批</Button>
            <Button danger disabled={!automationPolicy?.enabled} onClick={revokeAutomationPolicy}>即时撤销</Button>
            <Text type="secondary">金额使用整数分落库；税局凭证或销售方主体变化会自动失效。</Text>
          </Space>
        </section>
      ) : null}

      <div className="ops-grid module-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>处理队列</h2>
              <p>每条任务可查看核对记录和处理记录。</p>
            </div>
            <Button icon={<RefreshIcon />} onClick={load}>刷新</Button>
          </div>
          <Table
            rowKey="id"
            dataSource={jobs}
            locale={{ emptyText: <Empty description="暂无观察任务；终端未接入时这里只展示检查结果。" /> }}
            columns={[
              { title: '顺序', render: (_, row) => Number.isFinite(Number(row.queueIndex)) ? `第 ${row.queueIndex} 位` : '-' },
              { title: '申请', render: (_, row) => row.requestNo || displayTechnicalId(row.invoiceRequestId, '已关联申请') },
              { title: '批次', render: (_, row) => row.sourceBatchId ? <Tag color="blue">批量任务</Tag> : '-' },
              { title: '购买方', render: (_, row) => displayCustomerName(row.buyerCompanyName) },
              { title: '状态', render: (_, row) => row.queuePaused ? <Tag color="orange">已暂停</Tag> : <Tag color={row.status === 'result_unknown' ? 'red' : 'blue'}>{displayGeneralStatus(row.status)}</Tag> },
              { title: '准则判定', render: (_, row) => <ComplianceAgentVerdict verdict={row.complianceAgentVerdict} compact /> },
              { title: '处理终端', render: (_, row) => row.preferredAgentId ? '指定终端' : '自动分配' },
              { title: '最近步骤', render: (_, row) => row.lastStep ? displayNote(row.lastStep.message || row.lastStep.step) : '-' },
              { title: '操作', render: (_, row) => <><Button size="small" onClick={() => showEvidence(row)}>记录</Button>{row.status === 'result_unknown' && can('invoice.request.manual_intervene') ? <Button size="small" danger onClick={() => openUnknown(row)}>人工对账</Button> : null}</> }
            ]}
          />
          {unknownJob ? (
            <Card size="small" title={`未知结果对账：${unknownJob.requestNo || displayTechnicalId(unknownJob.invoiceRequestId, '已关联申请')}`}>
              <Space direction="vertical" size={8} style={{ width: '100%' }}>
                <Select value={unknownForm.outcome} onChange={(value) => setUnknownForm((current) => ({ ...current, outcome: value }))} options={[
                  { value: 'manual_required', label: '继续人工处理' },
                  { value: 'not_issued', label: '确认未开票' },
                  { value: 'issued', label: '确认已开票' }
                ]} />
                <Input value={unknownForm.evidenceReference} placeholder="税局截图、查询流水或工单引用" onChange={(event) => setUnknownForm((current) => ({ ...current, evidenceReference: event.target.value }))} />
                <Input value={unknownForm.reason} placeholder="对账原因（必填）" onChange={(event) => setUnknownForm((current) => ({ ...current, reason: event.target.value }))} />
                {unknownForm.outcome === 'issued' ? <>
                  <Input value={unknownForm.formalInvoiceNumber} placeholder="正式发票号码" onChange={(event) => setUnknownForm((current) => ({ ...current, formalInvoiceNumber: event.target.value }))} />
                  <Select
                    value={unknownForm.formalInvoiceFileId}
                    placeholder="选择已上传的正式发票文件"
                    onChange={(value) => setUnknownForm((current) => ({ ...current, formalInvoiceFileId: value }))}
                    options={unknownFiles.map((file) => ({ value: file.id, label: file.fileName || file.id }))}
                  />
                </> : null}
                <Space><Button type="primary" onClick={resolveUnknown}>提交对账结论</Button><Button onClick={() => setUnknownJob(null)}>取消</Button></Space>
              </Space>
            </Card>
          ) : null}
        </section>
        <aside className="ops-panel ops-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>执行检查</h2>
              <p>{preflight?.ok ? '通过或仅有警告' : '存在阻断项'}</p>
            </div>
          </div>
          <Table
            size="small"
            pagination={false}
            rowKey="name"
            dataSource={checks}
            columns={[
              { title: '检查项', dataIndex: 'name' },
              { title: '结果', render: (_, row) => row.ok ? <Tag color="green">通过</Tag> : <Tag color={row.severity === 'warning' ? 'orange' : 'red'}>{row.severity === 'warning' ? '警告' : '阻断'}</Tag> }
            ]}
          />
          <Alert className="ops-alert" type={preflight?.ok ? 'success' : 'warning'} showIcon message={preflight?.ok ? '执行检查通过或仅有警告' : '执行检查存在阻断项'} />
        </aside>
      </div>

      <section className="ops-panel">
        <div className="ops-panel-head">
          <div>
            <h2>终端资源</h2>
            <p>终端心跳、状态和当前任务，只读展示。</p>
          </div>
        </div>
        <Table
          rowKey={(row) => row.id || row.name || row.agentId}
          dataSource={vmRows}
          locale={{ emptyText: <Empty description="终端未接入，当前仅展示前置检查和队列空态。" /> }}
          columns={[
            { title: '终端', render: (_, row) => row.name || row.id },
            { title: '处理终端', render: (_, row) => displayTechnicalId(row.agentId, '已接入') },
            { title: '状态', render: (_, row) => <Tag color={row.vmPaused ? 'orange' : row.agentStatus === 'offline' ? 'default' : 'green'}>{row.vmPaused ? '已暂停' : displayGeneralStatus(row.agentStatus || row.status)}</Tag> },
            { title: '当前任务', render: (_, row) => row.currentJobId ? displayTechnicalId(row.currentJobId, '有任务') : '-' },
            { title: '心跳', render: (_, row) => displayDateTime(row.lastSeenAt) }
          ]}
        />
      </section>

      {can('provider.manage') ? (
        <section className="ops-panel">
          <div className="ops-panel-head"><div><h2>Agent 凭证</h2><p>轮换后旧令牌立即失效；新令牌只显示一次。</p></div></div>
          {credential ? (
            <Alert
              className="ops-alert"
              type="warning"
              showIcon
              message={`Agent ${credential.agentId} 的一次性令牌`}
              description={<Space wrap><Input value={credential.token} readOnly /><Button onClick={() => navigator.clipboard?.writeText(credential.token)}>复制令牌</Button><Button onClick={() => setCredential(null)}>已保存，关闭</Button></Space>}
            />
          ) : null}
          <Table
            rowKey="id"
            dataSource={agents}
            locale={{ emptyText: <Empty description="暂无 Agent；首次轮换可在 Agent 注册后进行。" /> }}
            columns={[
              { title: 'Agent', render: (_, row) => row.name || row.id },
              { title: '终端', render: (_, row) => row.terminalId || displayTechnicalId(row.vmId, '已绑定') },
              { title: '凭证', render: (_, row) => row.credentialRevokedAt ? <Tag color="red">已撤销</Tag> : row.credentialExpiresAt ? <Tag color="green">有效至 {displayDateTime(row.credentialExpiresAt)}</Tag> : <Tag color="orange">未配置</Tag> },
              { title: '操作', render: (_, row) => <Space><Button size="small" onClick={() => rotateCredential(row)}>轮换</Button><Button size="small" danger onClick={() => revokeCredential(row)}>撤销</Button></Space> }
            ]}
          />
        </section>
      ) : null}

      {can('provider.manage') ? (
        <section className="ops-panel">
          <div className="ops-panel-head"><div><h2>税局账号与终端绑定</h2><p>密码只写不回显；Agent 必须绑定当前企业和终端。</p></div></div>
          <div className="profile-form compact">
            <label className="profile-field"><span>税局账号</span><Input value={taxBinding.account || ''} onChange={(event) => setTaxBinding((current) => ({ ...current, account: event.target.value }))} /></label>
            <label className="profile-field"><span>税局入口 URL</span><Input value={taxBinding.portalUrl || ''} onChange={(event) => setTaxBinding((current) => ({ ...current, portalUrl: event.target.value }))} /></label>
            <label className="profile-field"><span>更新密码</span><Input.Password value={taxBinding.password || ''} placeholder={taxBinding.hasPassword ? '已保存；留空不修改' : '尚未保存'} onChange={(event) => setTaxBinding((current) => ({ ...current, password: event.target.value }))} /></label>
            <Button type="primary" onClick={saveTaxBinding}>保存税局绑定</Button>
          </div>
          <Divider />
          <Space wrap>
            <Input value={terminalForm.id} placeholder="终端编号" onChange={(event) => setTerminalForm((current) => ({ ...current, id: event.target.value }))} />
            <Input value={terminalForm.sellerTaxNumber} placeholder="销售方税号" onChange={(event) => setTerminalForm((current) => ({ ...current, sellerTaxNumber: event.target.value }))} />
            <Input value={terminalForm.agentId} placeholder="Agent ID" onChange={(event) => setTerminalForm((current) => ({ ...current, agentId: event.target.value }))} />
            <Input value={terminalForm.vmId} placeholder="VM ID" onChange={(event) => setTerminalForm((current) => ({ ...current, vmId: event.target.value }))} />
            <Button onClick={saveTerminal}>保存终端绑定</Button>
          </Space>
          <Table
            rowKey="id"
            dataSource={terminals}
            columns={[
              { title: '终端', dataIndex: 'id' },
              { title: '销售方税号', dataIndex: 'sellerTaxNumber' },
              { title: 'Agent', render: (_, row) => row.agentId || '-' },
              { title: '状态', render: (_, row) => <Tag>{displayGeneralStatus(row.status)}</Tag> }
            ]}
          />
        </section>
      ) : null}
    </div>
  );
}

function ComplianceAgentVerdict({ verdict, compact = false }) {
  if (!verdict) return <Tag color="default">未审核</Tag>;
  const color = {
    passed: 'green',
    blocked: 'red',
    accountant_review_required: 'orange',
    manual_required: 'red'
  }[verdict.status] || 'default';
  const label = {
    passed: '通过',
    blocked: '阻断',
    accountant_review_required: '需会计复核',
    manual_required: '转人工'
  }[verdict.status] || verdict.status;
  const reasons = (verdict.blockingReasons || [])
    .map((item) => item.message || item.reason || item.code)
    .filter(Boolean);
  if (compact) {
    return (
      <div>
        <Tag color={color}>{label}</Tag>
        <div className="muted">{verdict.checkedAt ? displayDateTime(verdict.checkedAt) : '已按准则核对'}</div>
        {reasons[0] ? <div className="muted">{displayNote(reasons[0])}</div> : null}
      </div>
    );
  }
  return (
    <Alert
      className="ops-alert"
      type={verdict.status === 'passed' ? 'success' : 'warning'}
      showIcon
      message={`开票员准则判定：${label}`}
      description={[
        '系统已完成开票准则核对',
        ...(reasons.length ? reasons.map(displayNote) : ['暂无阻断说明'])
      ].join('\n')}
    />
  );
}

export { AutomationCenter };
