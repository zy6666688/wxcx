import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  CertificateIcon,
  DashboardIcon,
  ErrorCircleIcon,
  FileExcelIcon,
  LogoutIcon,
  QrcodeIcon,
  RefreshIcon,
  ServerIcon,
  TaskCheckedIcon
} from 'tdesign-icons-react';
import { acceptSession, api, clearSession, restoreSession } from './api';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfigProvider,
  Input,
  Layout,
  Menu,
  Result,
  Space,
  Statistic,
  Tag,
  Text,
  Title,
  UiApp,
  theme
} from './ui.jsx';
import {
  displayCustomerName,
  displayDateTime,
  displayTenantName,
  isAuthExpired,
  isForbidden,
  isToday,
  money,
  nextActionInfo
} from './issuer-format.js';
import { ExceptionCenter, InvoiceManagement, RulesCenter, SellerProfileChanges, TaxReportingCenter } from './support-modules.jsx';
import { GovernanceCenter, SubscriptionCenter } from './governance-center.jsx';
import { AutomationCenter, InventoryCenter, RequestsWorkbench, TenantOps } from './workbench-modules.jsx';
import { isSampleOnlyMode, productModeFromHealth, sampleRequestStatusInfo, SAMPLE_ONLY_BLOCKED_MODULES } from './product-mode.js';
import './styles.css';

const { Header, Aside: Sider, Content } = Layout;

function AppShell() {
  const { message, modal } = UiApp.useApp();
  const [tenantId, setTenantId] = useState(localStorage.getItem('issuerTenantId') || 'default');
  const [accountId, setAccountId] = useState(localStorage.getItem('issuerAccountId') || '');
  const [password, setPassword] = useState('');
  const [operator, setOperator] = useState(localStorage.getItem('issuerOperator') || '');
  const [productMode, setProductMode] = useState('sample_only');
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [moduleKey, setModuleKey] = useState('dashboard');
  const [requests, setRequests] = useState([]);
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [eventStreamConnected, setEventStreamConnected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [promptState, setPromptState] = useState(null);

  const auth = useMemo(() => ({ session }), [session]);
  const hasAuth = Boolean(session);
  const permissions = session?.permissions || [];
  const roles = session?.member?.roles || [];
  const can = (permission) => permissions.includes('*') || permissions.includes(permission);
  const platformRelease = session?.member?.tenantId === 'platform' && roles.includes('platform_release_manager');
  const platformOnboarding = session?.member?.tenantId === 'platform' && roles.includes('platform_onboarding_reviewer');
  const canViewRequests = can('invoice.request.view_tenant');
  const canReviewSellerProfile = can('seller_profile.review');
  const sampleOnly = __SAMPLE_ONLY_BUILD__ || isSampleOnlyMode(productMode);

  const callApi = async (path, options = {}) => {
    try {
      return await api(path, options);
    } catch (error) {
      if (isAuthExpired(error)) {
        setSession(null);
        setRequests([]);
        setSelectedId('');
        setSelectedRequest(null);
        clearSession();
      }
      throw error;
    }
  };

  async function loadRequests(silent = false) {
    if (!hasAuth || !canViewRequests) return;
    try {
      if (!silent) setLoading(true);
      const params = new URLSearchParams({ keyword, status });
      const data = await callApi(`/issuer/api/requests?${params}`);
      setRequests(data.requests || []);
    } catch (error) {
      if (!silent) message.error(error.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  async function loadRequestDetail(id) {
    setSelectedId(id);
    setLoading(true);
    try {
      const [data, lifecycle, automation] = await Promise.all([
        callApi(`/issuer/api/requests/${encodeURIComponent(id)}`),
        sampleOnly
          ? Promise.resolve({ actions: [] })
          : callApi(`/issuer/api/requests/${encodeURIComponent(id)}/lifecycle-actions`).catch(() => ({ actions: [] })),
        sampleOnly
          ? Promise.resolve({ jobs: [] })
          : callApi(`/issuer/api/requests/${encodeURIComponent(id)}/automation-jobs`).catch(() => ({ jobs: [] }))
      ]);
      setSelectedRequest({ ...data.request, lifecycleActions: lifecycle.actions || [], automationJobs: automation.jobs || [] });
      setModuleKey('requests');
    } catch (error) {
      message.error(error.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    localStorage.setItem('issuerTenantId', tenantId);
    localStorage.setItem('issuerAccountId', accountId);
    localStorage.setItem('issuerOperator', operator);
  }, [tenantId, accountId, operator]);

  useEffect(() => {
    let active = true;
    restoreSession()
      .then((restored) => {
        if (!active) return;
        setSession(restored);
        setTenantId(restored.member?.tenantId || tenantId);
      })
      .catch(() => clearSession())
      .finally(() => { if (active) setAuthReady(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    fetch('/health', { credentials: 'same-origin' }).then((response) => response.json()).then((health) => {
      setProductMode(productModeFromHealth(health));
    }).catch(() => {
      setProductMode('sample_only');
    });
  }, []);

  useEffect(() => {
    if (platformRelease) {
      setRequests([]);
      setSelectedId('');
      setSelectedRequest(null);
      setModuleKey('governance');
      return;
    }
    if (platformOnboarding) {
      setRequests([]);
      setSelectedId('');
      setSelectedRequest(null);
      setModuleKey('sellerChanges');
      return;
    }
    loadRequests(true);
  }, [hasAuth, status, platformRelease, platformOnboarding, canViewRequests]);

  useEffect(() => {
    if (!hasAuth || !canViewRequests) {
      setEventStreamConnected(false);
      return undefined;
    }
    const source = new EventSource('/issuer/events', { withCredentials: true });
    let refreshTimer;
    source.onopen = () => setEventStreamConnected(true);
    source.onerror = () => setEventStreamConnected(false);
    const refresh = (event) => {
      let changedId = '';
      try {
        changedId = JSON.parse(event.data || '{}').aggregateId || '';
      } catch {}
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        loadRequests(true);
        if (selectedId && (!changedId || changedId === selectedId)) loadRequestDetail(selectedId);
      }, 200);
    };
    ['invoice-request', 'automation-job', 'invoice-file'].forEach((event) => {
      source.addEventListener(event, refresh);
    });
    return () => {
      clearTimeout(refreshTimer);
      source.close();
      setEventStreamConnected(false);
    };
  }, [hasAuth, canViewRequests, selectedId]);

  async function login() {
    if (!tenantId || !accountId || !password) {
      message.warning('请输入企业代码、账号和密码');
      return;
    }
    try {
      const data = await api('/admin/auth/login', {
        method: 'POST',
        body: JSON.stringify({ tenantId, accountId, password })
      });
      const authenticated = acceptSession(data);
      setSession(authenticated);
      setTenantId(authenticated.member?.tenantId || tenantId);
      setPassword('');
      message.success('登录成功');
      const platformLogin = authenticated.member?.tenantId === 'platform'
        && (authenticated.member?.roles || []).includes('platform_release_manager');
      const onboardingLogin = authenticated.member?.tenantId === 'platform'
        && (authenticated.member?.roles || []).includes('platform_onboarding_reviewer');
      setModuleKey(platformLogin ? 'governance' : onboardingLogin ? 'sellerChanges' : 'dashboard');
    } catch (error) {
      message.error(error.message);
    }
  }

  async function logout() {
    try {
      if (session) await callApi('/admin/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // ignore logout network errors
    }
    setSession(null);
    setRequests([]);
    setSelectedId('');
    setSelectedRequest(null);
    clearSession();
  }

  function askUser(title, defaultValue = '') {
    return new Promise((resolve) => {
      setPromptState({ title, value: defaultValue, resolve });
    });
  }

  const stats = useMemo(() => ({
    today: requests.filter((item) => isToday(item.createdAt)).length,
    review: requests.filter((item) => nextActionInfo(item).key === 'review').length,
    ready: requests.filter((item) => nextActionInfo(item).key === 'issue').length,
    risk: requests.filter((item) => ['supplement', 'failed', 'upload_file'].includes(nextActionInfo(item).key)).length
  }), [requests]);

  const commonProps = {
    auth,
    callApi,
    hasAuth,
    authReady,
    message,
    modal,
    operator,
    tenantId,
    setTenantId,
    accountId,
    setAccountId,
    password,
    setPassword,
    setOperator,
    login,
    askUser,
    requests,
    selectedId,
    selectedRequest,
    eventStreamConnected,
    setModuleKey,
    loadRequests,
    loadRequestDetail,
    setSelectedRequest,
    productMode,
    sampleOnly,
    canReviewSellerProfile
  };

  const tenantMenuItems = [
    { key: 'dashboard', icon: <DashboardIcon />, label: '总览看板' },
    { type: 'group', label: sampleOnly ? '样票协作' : '开票协作' },
    canViewRequests ? { key: 'requests', icon: <TaskCheckedIcon />, label: sampleOnly ? '样票受理' : '开票受理', badge: requests.length || '' } : null,
    !sampleOnly && can('invoice.request.issue') ? { key: 'invoices', icon: <FileExcelIcon />, label: '发票管理' } : null,
    { type: 'group', label: '基础配置' },
    !sampleOnly && can('seller_profile.manage') ? { key: 'tenant', icon: <QrcodeIcon />, label: '终端配置' } : null,
    can('seller_profile.review') ? { key: 'sellerChanges', icon: <CertificateIcon />, label: sampleOnly ? '主体审核' : '身份变更' } : null,
    can('compliance.reference.view') ? { key: 'rules', icon: <CertificateIcon />, label: '商品/规则' } : null,
    { type: 'group', label: '运营管理' },
    !sampleOnly && can('invoice.inventory.manage') ? { key: 'inventory', icon: <CertificateIcon />, label: '库存管理' } : null,
    !sampleOnly && can('tax_reporting.manage') ? { key: 'reporting', icon: <TaskCheckedIcon />, label: '抄报管理' } : null,
    !sampleOnly && can('payment.manage') ? { key: 'subscription', icon: <CertificateIcon />, label: '套餐与授权' } : null,
    can('audit.view') ? { key: 'exceptions', icon: <ErrorCircleIcon />, label: '异常/审计' } : null,
    !sampleOnly ? { type: 'group', label: '高级观察' } : null,
    !sampleOnly ? { key: 'automation', icon: <ServerIcon />, label: '执行观察' } : null
  ].filter(Boolean);
  const menuItems = platformRelease
    ? [{ key: 'governance', icon: <ServerIcon />, label: '生产治理' }]
    : platformOnboarding
      ? [{ key: 'sellerChanges', icon: <CertificateIcon />, label: '主体审核' }]
      : tenantMenuItems;

  return (
    <Layout className="issuer-shell">
      <Sider className="issuer-sider" width={230} theme="light">
        <div className="issuer-logo">
          <strong>趣创开票</strong>
          <span>中控台</span>
        </div>
        <Menu
          mode="inline"
          selectedKeys={[moduleKey]}
          items={menuItems}
          onClick={({ key }) => setModuleKey(key)}
        />
      </Sider>
      <Layout>
        <Header className="issuer-header">
          <div className="header-context">
            <span>当前企业：</span>
            <strong>{displayTenantName(tenantId)}</strong>
            <Tag color={hasAuth ? 'green' : 'orange'}>{hasAuth ? '正常' : '未登录'}</Tag>
            {sampleOnly ? <Tag color="blue">样票版</Tag> : null}
          </div>
          <div className={`issuer-auth ${hasAuth ? 'compact' : ''}`}>
            {hasAuth ? (
              <>
                <span className="operator-meta">操作员：{session?.member?.displayName || operator || '-'}</span>
                <span className="operator-meta">角色：<b>{(session?.member?.roles || []).join('、') || '-'}</b></span>
                <Button icon={<LogoutIcon />} onClick={logout}>退出</Button>
              </>
            ) : (
              <span className="operator-meta">请先登录</span>
            )}
          </div>
        </Header>
        <Content className="issuer-content">
          <ModuleErrorBoundary moduleKey={moduleKey} setModuleKey={setModuleKey} fallbackModuleKey={platformRelease ? 'governance' : platformOnboarding ? 'sellerChanges' : 'dashboard'}>
            <ModuleContent
              moduleKey={moduleKey}
              stats={stats}
              keyword={keyword}
              setKeyword={setKeyword}
              status={status}
              setStatus={setStatus}
              loading={loading}
              {...commonProps}
            />
          </ModuleErrorBoundary>
        </Content>
      </Layout>
      <PromptModal state={promptState} setState={setPromptState} />
    </Layout>
  );
}

class ModuleErrorBoundary extends React.Component {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(previousProps) {
    if (previousProps.moduleKey !== this.props.moduleKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error) {
    console.error(error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <Card className="content-card">
        <Result status="error" title="模块加载失败" subTitle="当前模块渲染异常，已拦截空白页。" />
        <Space style={{ marginTop: 16 }}>
          <Button type="primary" onClick={() => this.setState({ hasError: false })}>重试</Button>
          <Button onClick={() => this.props.setModuleKey(this.props.fallbackModuleKey || 'dashboard')}>返回默认模块</Button>
        </Space>
      </Card>
    );
  }
}

function ModuleContent(props) {
  if (!props.authReady) return <Card className="content-card"><Result status="info" title="正在恢复登录" /></Card>;
  if (!props.hasAuth) return <LoginHint {...props} />;
  if (props.sampleOnly && SAMPLE_ONLY_BLOCKED_MODULES.has(props.moduleKey)) return <FeatureUnavailable />;
  if (props.moduleKey === 'governance') return <GovernanceCenter {...props} />;
  if (props.moduleKey === 'subscription') return <SubscriptionCenter {...props} />;
  if (props.moduleKey === 'dashboard') return <Dashboard stats={props.stats} {...props} />;
  if (props.moduleKey === 'requests') return <RequestsWorkbench {...props} />;
  if (props.moduleKey === 'tenant') return <TenantOps {...props} />;
  if (props.moduleKey === 'sellerChanges') return <SellerProfileChanges {...props} />;
  if (props.moduleKey === 'rules') return <RulesCenter {...props} />;
  if (props.moduleKey === 'invoices') return <InvoiceManagement {...props} />;
  if (props.moduleKey === 'inventory') return <InventoryCenter {...props} />;
  if (props.moduleKey === 'reporting') return <TaxReportingCenter {...props} />;
  if (props.moduleKey === 'automation') return <AutomationCenter {...props} />;
  if (props.moduleKey === 'exceptions') return <ExceptionCenter {...props} />;
  return null;
}

function FeatureUnavailable() {
  return (
    <Card className="content-card">
      <Result
        status="warning"
        title="当前版本未开放"
        subTitle="样票版仅支持主体审核、样票查看与编辑，不提供正式业务执行能力。"
      />
    </Card>
  );
}

function LoginHint({
  tenantId,
  setTenantId,
  accountId,
  setAccountId,
  password,
  setPassword,
  operator,
  setOperator,
  sampleOnly,
  login
}) {
  return (
    <Card className="content-card login-card">
      <Result
        status="info"
        title="登录中控台"
        subTitle={sampleOnly ? '处理主体审核、资料补充、样票查看与修订。' : '处理开票申请、补资料、样票核对和正式发票回传。'}
      />
      <div className="login-form">
        <Input size="large" value={tenantId} onChange={(event) => setTenantId(event.target.value)} placeholder="企业代码" />
        <Input size="large" value={accountId} onChange={(event) => setAccountId(event.target.value)} placeholder="登录账号" />
        <Input.Password size="large" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="登录密码" onPressEnter={login} />
        <Input size="large" value={operator} onChange={(event) => setOperator(event.target.value)} placeholder="开票员姓名" />
        <Button type="primary" size="large" onClick={login}>登录</Button>
      </div>
    </Card>
  );
}

function PromptModal({ state, setState }) {
  if (!state) return null;
  const close = (value) => {
    state.resolve(String(value || '').trim());
    setState(null);
  };
  return (
    <div className="prompt-mask">
      <div className="prompt-card">
        <strong>{state.title}</strong>
        <Input value={state.value} onChange={(event) => setState({ ...state, value: event.target.value })} onPressEnter={() => close(state.value)} />
        <Space>
          <Button type="primary" onClick={() => close(state.value)}>确定</Button>
          <Button onClick={() => close('')}>取消</Button>
        </Space>
      </div>
    </div>
  );
}

function Dashboard({ callApi, message, requests, stats, setModuleKey, sampleOnly, canReviewSellerProfile }) {
  const [health, setHealth] = useState({});
  const [loading, setLoading] = useState(false);

  async function optional(path) {
    try {
      return { ok: true, data: await callApi(path) };
    } catch (error) {
      return { ok: false, error };
    }
  }

  async function loadHealth() {
    setLoading(true);
    const [profile, changes, templates, rules, inventory, reporting] = await Promise.all([
      optional(`/admin/api/tenant/seller-profile?tenantId=${encodeURIComponent(localStorage.getItem('issuerTenantId') || 'default')}`),
      canReviewSellerProfile ? optional('/issuer/api/seller-profile-change-requests?status=pending') : Promise.resolve(null),
      optional('/issuer/api/sample-templates'),
      optional('/issuer/api/compliance/rules'),
      sampleOnly ? Promise.resolve(null) : optional('/issuer/api/invoice-inventory'),
      sampleOnly ? Promise.resolve(null) : optional('/issuer/api/tax-reporting')
    ]);
    setHealth({ profile, changes, templates, rules, inventory, reporting });
    setLoading(false);
  }

  useEffect(() => {
    loadHealth().catch((error) => message.error(error.message));
  }, [sampleOnly, canReviewSellerProfile]);

  const healthCards = [
    ['企业身份', health.profile, (data) => data.profile && data.profile.companyName ? '已维护' : '待维护'],
    canReviewSellerProfile ? ['主体审核', health.changes, (data) => `${(data.requests || []).length} 条待审核`, 'sellerChanges'] : null,
    ['样票模板', health.templates, (data) => data.ok ? '正常' : '需检查'],
    ['商品/规则', health.rules, (data) => `${(data.rules || []).length} 条`],
    !sampleOnly ? ['库存台账', health.inventory, (data) => `${(data.operations || []).length} 条`] : null,
    !sampleOnly ? ['抄报记录', health.reporting, (data) => `${(data.records || []).length} 条`] : null
  ].filter(Boolean);

  const metrics = sampleOnly ? [
    ['今日新样票', stats.today, '今日保存', 'warn'],
    ['待核对', stats.review, '样票资料', 'gold'],
    ['当前列表', requests.length, '全部样票', 'green'],
    ['资料异常', stats.risk, '需补充', 'orange']
  ] : [
    ['今日新申请', stats.today, '今日提交', 'warn'],
    ['待审核', stats.review, '需会计处理', 'gold'],
    ['待回传', stats.ready, '审核通过', 'blue'],
    ['待补资料/失败', stats.risk, '优先跟进', 'red'],
    ['当前列表', requests.length, '全部申请', 'green'],
    ['异常预警', requests.filter((item) => ['issue_failed', 'cancelled'].includes(item.status)).length, '失败/作废', 'orange']
  ];

  const recentRequests = requests.slice(0, 7);

  return (
    <div className="ops-page dashboard-ops">
      <div className="ops-toolbar">
        <div>
          <h1>{sampleOnly ? '趣创样票运营总览' : '趣创开票运营总览'}</h1>
          <p>{sampleOnly ? '主体审核、样票核对、商品规则和审计集中入口。' : '开票受理、终端配置、商品规则、库存抄报和审计集中入口。'}</p>
        </div>
        <div className="ops-toolbar-actions">
          <Button icon={<RefreshIcon />} onClick={loadHealth} loading={loading}>刷新</Button>
          <Button type="primary" onClick={() => setModuleKey('requests')}>{sampleOnly ? '进入样票受理' : '进入开票受理'}</Button>
        </div>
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

      <div className="ops-grid dashboard-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>{sampleOnly ? '样票协作队列' : '开票协作队列'}</h2>
              <p>{sampleOnly ? '集中查看样票资料、主体核验状态和修订记录。' : '按“待处理优先、异常靠前”的运营节奏集中处理。'}</p>
            </div>
            <Button onClick={() => setModuleKey('requests')}>查看队列</Button>
          </div>
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>申请单</th>
                  <th>购买方</th>
                  <th>金额</th>
                  <th>状态</th>
                  <th>提交时间</th>
                </tr>
              </thead>
              <tbody>
                {recentRequests.map((item) => {
                  const next = sampleOnly ? sampleRequestStatusInfo(item) : nextActionInfo(item);
                  return (
                    <tr key={item.id} onClick={() => setModuleKey('requests')}>
                      <td><strong>{item.requestNo}</strong></td>
                      <td>{displayCustomerName(item.buyer?.companyName)}</td>
                      <td>{money(item.totalAmount)}</td>
                      <td><Tag color={next.color}>{next.label}</Tag></td>
                      <td>{displayDateTime(item.createdAt)}</td>
                    </tr>
                  );
                })}
                {!recentRequests.length ? (
                  <tr><td colSpan="5" className="ops-empty-cell">{sampleOnly ? '暂无样票申请' : '暂无开票申请'}</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>

        <section className="ops-panel">
          <div className="ops-panel-head">
            <div>
              <h2>管理健康</h2>
              <p>{sampleOnly ? '企业、规则和样票模板状态。' : '企业、规则、库存和抄报状态。'}</p>
            </div>
          </div>
          <div className="ops-status-list">
            {healthCards.map(([title, result, okText, target]) => {
              let value = '加载中';
              let color = 'default';
              if (result) {
                if (result.ok) {
                  value = okText(result.data);
                  color = value.includes('待') || value.includes('需') || value.startsWith('0 条') ? (value.startsWith('0 条') ? 'green' : 'gold') : 'green';
                } else if (isForbidden(result.error)) {
                  value = '需管理员';
                  color = 'orange';
                } else {
                  value = '需检查';
                  color = 'red';
                }
              }
              return (
                <div className="ops-status-row" key={title} onClick={() => target && setModuleKey(target)}>
                  <span>{title}</span>
                  <Tag color={color}>{value}</Tag>
                </div>
              );
            })}
          </div>
          <Alert className="ops-alert" showIcon type="info" message="普通开票员只需处理申请；企业身份、码牌和开票标准由财务管理员维护。" />
        </section>
      </div>

      <div className="ops-panel">
        <div className="ops-panel-head">
          <div>
            <h2>快捷入口</h2>
            <p>常用配置和运营动作保持在同一工作台路径内。</p>
          </div>
        </div>
        <div className="ops-action-strip">
          <Button type="primary" onClick={() => setModuleKey('requests')}>{sampleOnly ? '样票受理' : '开票受理'}</Button>
          {!sampleOnly ? <Button onClick={() => setModuleKey('tenant')}>终端配置</Button> : null}
          <Button onClick={() => setModuleKey('rules')}>商品/规则</Button>
          {!sampleOnly ? <Button onClick={() => setModuleKey('inventory')}>库存管理</Button> : null}
          {!sampleOnly ? <Button onClick={() => setModuleKey('reporting')}>抄报清卡</Button> : null}
          <Button onClick={() => setModuleKey('exceptions')}>异常/审计</Button>
        </div>
      </div>
    </div>
  );
}

const rootElement = document.getElementById('root');
const root = window.__issuerUiRoot || createRoot(rootElement);
window.__issuerUiRoot = root;

root.render(
  <ConfigProvider
    theme={{
      algorithm: theme.defaultAlgorithm,
      token: {
        borderRadius: 8,
        colorPrimary: '#1677ff',
        colorWarning: '#ef6c2c'
      }
    }}
  >
    <UiApp>
      <AppShell />
    </UiApp>
  </ConfigProvider>
);
