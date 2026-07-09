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

function TenantOps({ askUser, callApi, message }) {
  const [loading, setLoading] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [profile, setProfile] = useState(null);
  const [profileForm, setProfileForm] = useState({});
  const [customers, setCustomers] = useState([]);
  const [customerKeyword, setCustomerKeyword] = useState('');
  const [customerForm, setCustomerForm] = useState({ companyName: '', shortName: '', taxNumber: '' });
  const [qr, setQr] = useState(null);
  const tenantId = localStorage.getItem('issuerTenantId') || 'default';

  async function load() {
    setLoading(true);
    setForbidden(false);
    try {
      const [profileData, customerData] = await Promise.all([
        callApi(`/admin/api/tenant/seller-profile?tenantId=${encodeURIComponent(tenantId)}`),
        callApi(`/admin/api/customers${customerKeyword ? `?keyword=${encodeURIComponent(customerKeyword)}` : ''}`)
      ]);
      const nextProfile = profileData.profile || {};
      setProfile(nextProfile);
      setProfileForm(nextProfile);
      setCustomers(customerData.customers || []);
    } catch (error) {
      if (isForbidden(error)) setForbidden(true);
      else message.error(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function generateQr(scene) {
    const data = await callApi('/admin/api/miniprogram-code', {
      method: 'POST',
      body: JSON.stringify({ scene, page: 'pages/invoice/index' })
    });
    setQr({ scene, imageUrl: data.imageUrl, cached: data.cached });
  }

  function updateProfileField(key, value) {
    setProfileForm((current) => ({ ...current, [key]: value }));
  }

  async function saveProfile() {
    if (!profileForm.companyName || !profileForm.taxNumber) {
      message.warning('企业名称和统一信用代码必填');
      return;
    }
    setLoading(true);
    try {
      const reason = await askUser('销售方资料变更原因', '业务资料更新，申请人工审核');
      if (!reason) return;
      await callApi('/admin/api/tenant/seller-profile-change-requests', {
        method: 'POST',
        body: JSON.stringify({ profile: profileForm, reason })
      });
      setProfileForm(profile || {});
      message.success('身份变更申请已提交，审核通过前当前销售方资料保持不变');
    } catch (error) {
      message.error(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function createCustomer() {
    if (!customerForm.companyName || !customerForm.taxNumber) {
      message.warning('购方全称和税号必填');
      return;
    }
    setLoading(true);
    try {
      await callApi('/admin/api/customers', {
        method: 'POST',
        body: JSON.stringify(customerForm)
      });
      setCustomerForm({ companyName: '', shortName: '', taxNumber: '' });
      setCustomerKeyword('');
      const data = await callApi('/admin/api/customers');
      setCustomers(data.customers || []);
      message.success('购方资料已录入');
    } catch (error) {
      message.error(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function generateCustomerCode(customer) {
    setLoading(true);
    try {
      const data = await callApi(`/admin/api/customers/${encodeURIComponent(customer.id)}/entry-code`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      await load();
      await generateQr(`t=${data.customer.tenantId || tenantId}&e=${data.entryCode}`);
    } catch (error) {
      message.error(error.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (forbidden) {
    return <Card className="content-card"><Result status="403" title="需要财务管理员权限" subTitle="当前账号只能处理开票申请，请财务管理员维护企业身份和码牌。" /></Card>;
  }

  const baseFields = [
    ['companyName', '企业全称', '必填'],
    ['taxNumber', '统一社会信用代码', '必填'],
    ['address', '注册地址'],
    ['phone', '注册电话'],
    ['bankName', '开户银行'],
    ['bankAccount', '银行账号'],
    ['payee', '收款人'],
    ['reviewer', '复核人'],
    ['drawer', '开票人'],
    ['industry', '所属行业'],
    ['taxRegion', '税务地区']
  ];
  const selectFields = [
    ['taxpayerType', '纳税人类型', [['general', '一般纳税人'], ['small_scale', '小规模纳税人']]],
    ['taxMethod', '计税方式', [['general', '一般计税'], ['simple', '简易计税']]],
    ['defaultInvoiceMedium', '默认介质', [['digital', '数电票'], ['paper', '纸票']]],
    ['defaultInvoiceKind', '默认票种', [['normal', '普票'], ['special', '专票']]],
    ['defaultBusinessScenario', '默认场景', [['normal', '普通业务'], ['service', '服务'], ['goods', '货物']]]
  ];
  const invoiceFields = baseFields.slice(0, 6);
  const staffFields = baseFields.slice(6, 9);
  const regionFields = baseFields.slice(9);
  const previewRows = [
    ['企业名称', profile?.companyName],
    ['统一信用代码', profile?.taxNumber],
    ['地址电话', [profile?.address, profile?.phone].filter(Boolean).join(' ')],
    ['开户行账号', [profile?.bankName, profile?.bankAccount].filter(Boolean).join(' ')],
    ['开票人', profile?.drawer]
  ];

  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>终端配置</h1>
          <p>维护销方票面资料、默认开票口径、通用码牌和客户专属码。</p>
        </div>
        <div className="ops-toolbar-actions">
          <Button onClick={load} loading={loading}>刷新</Button>
          <Button type="primary" onClick={saveProfile}>提交身份变更申请</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric green"><span>销方资料</span><strong>{profile?.companyName ? '已维护' : '待维护'}</strong><em>{displayInvoiceMode(profile?.taxpayerType) || '未设置'}</em></div>
        <div className="ops-metric blue"><span>客户入口码</span><strong>{customers.length}</strong><em>可生成专属码</em></div>
        <div className="ops-metric gold"><span>默认票种</span><strong>{displayInvoiceMode(profile?.defaultInvoiceKind)}</strong><em>{displayInvoiceMode(profile?.defaultInvoiceMedium)}</em></div>
        <div className="ops-metric warn"><span>资料状态</span><strong>{profile?.isTestProfile ? '测试' : '正式'}</strong><em>{profile?.taxRegion || '未填税区'}</em></div>
      </div>

      <div className="terminal-dense-grid">
        <section className="ops-panel terminal-main-panel">
          <div className="ops-panel-head">
            <div>
              <h2>销方票面资料（只读生效）</h2>
              <p>编辑内容只用于发起变更申请；审核通过前不会改变开票主体或自动授权。</p>
            </div>
          </div>
          {profile?.isTestProfile ? <Alert className="ops-alert dense-alert" type="warning" message="当前是本地测试资料，请上线前维护真实销售方资料。" /> : null}
          <div className="terminal-form-groups">
            <div className="terminal-form-group wide">
              <h3>票面信息</h3>
              <div className="profile-form compact terminal-profile-form">
                {invoiceFields.map(([key, label, placeholder]) => (
                  <label className="profile-field" key={key}>
                    <span>{label}</span>
                    <Input value={profileForm[key] || ''} placeholder={placeholder || label} onChange={(event) => updateProfileField(key, event.target.value)} />
                  </label>
                ))}
              </div>
            </div>
            <div className="terminal-form-group">
              <h3>开票人员</h3>
              <div className="profile-form compact terminal-profile-form">
                {staffFields.map(([key, label, placeholder]) => (
                  <label className="profile-field" key={key}>
                    <span>{label}</span>
                    <Input value={profileForm[key] || ''} placeholder={placeholder || label} onChange={(event) => updateProfileField(key, event.target.value)} />
                  </label>
                ))}
              </div>
            </div>
            <div className="terminal-form-group">
              <h3>税务口径</h3>
              <div className="profile-form compact terminal-profile-form">
                {regionFields.map(([key, label, placeholder]) => (
                  <label className="profile-field" key={key}>
                    <span>{label}</span>
                    <Input value={profileForm[key] || ''} placeholder={placeholder || label} onChange={(event) => updateProfileField(key, event.target.value)} />
                  </label>
                ))}
                {selectFields.map(([key, label, options]) => (
                  <label className="profile-field" key={key}>
                    <span>{label}</span>
                    <select value={profileForm[key] || options[0][0]} onChange={(event) => updateProfileField(key, event.target.value)}>
                      {options.map(([value, text]) => <option value={value} key={value}>{text}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="ops-panel terminal-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>开票预览</h2>
              <p>小程序样票使用的销方资料。</p>
            </div>
          </div>
          <div className="seller-preview-list">
            {previewRows.map(([label, value]) => (
              <div className="seller-preview-row" key={label}>
                <span>{label}</span>
                <strong>{label === '统一信用代码' ? (value || '-') : displayBusinessText(value)}</strong>
              </div>
            ))}
          </div>
          <Divider />
          <div className="ops-panel-head compact-head">
            <div>
              <h2>通用码牌</h2>
              <p>客户扫码提交开票资料。</p>
            </div>
            <Button type="primary" onClick={() => generateQr('source=invoice')}>生成</Button>
          </div>
          <div className="qr-preview dense">
            <QRCode value="source=invoice" size={88} />
            {qr ? <QrPreview qr={qr} /> : <Text type="secondary">生成后显示小程序码。</Text>}
          </div>
        </section>

        <section className="ops-panel terminal-code-panel">
          <div className="ops-panel-head">
            <div>
              <h2>客户专属码（{customers.length}）</h2>
              <p>固定购买方资料和收票记忆，减少客户重复填写。</p>
            </div>
            <Space>
              <Input
                value={customerKeyword}
                placeholder="名称、简称或税号"
                onChange={(event) => setCustomerKeyword(event.target.value)}
                onPressEnter={load}
              />
              <Button onClick={load} loading={loading}>搜索</Button>
            </Space>
          </div>
          <div className="customer-create-row">
            <Input value={customerForm.companyName} placeholder="购方企业全称 *" onChange={(event) => setCustomerForm((current) => ({ ...current, companyName: event.target.value }))} />
            <Input value={customerForm.shortName} placeholder="简称" onChange={(event) => setCustomerForm((current) => ({ ...current, shortName: event.target.value }))} />
            <Input value={customerForm.taxNumber} placeholder="统一社会信用代码 *" onChange={(event) => setCustomerForm((current) => ({ ...current, taxNumber: event.target.value }))} />
            <Button type="primary" onClick={createCustomer}>录入购方</Button>
          </div>
          <Table
            rowKey="id"
            dataSource={customers}
            pagination={{ pageSize: 6 }}
            columns={[
              { title: '购方', render: (_, row) => <Space direction="vertical" size={0}><span>{displayCustomerName(row.companyName)}</span><Text type="secondary">{row.shortName || '-'}</Text></Space> },
              { title: '税号', dataIndex: 'taxNumber' },
              { title: '入口码', render: (_, row) => row.entryCode ? <Tag color="blue">已生成</Tag> : '-' },
              { title: '收票记忆', render: (_, row) => <Space direction="vertical" size={0}><span>{row.recipientEmail || '-'}</span><span>{row.recipientPhone || '-'}</span></Space> },
              { title: '操作', render: (_, row) => row.entryCode
                ? <Button size="small" onClick={() => generateQr(`t=${row.tenantId || tenantId}&e=${row.entryCode}`)}>客户码</Button>
                : <Button size="small" onClick={() => generateCustomerCode(row)}>生成客户码</Button> }
            ]}
          />
        </section>
      </div>
    </div>
  );
}

function QrPreview({ qr }) {
  return (
    <div className="qr-result">
      {qr.imageUrl ? <img src={qr.imageUrl} alt="小程序码" /> : null}
      <div>
        <strong>{qr.scene ? (String(qr.scene).includes('&e=') || String(qr.scene).startsWith('entry=') ? '客户专属码' : '通用码牌') : '-'}</strong>
        <span>{qr.cached ? '已命中缓存' : '新生成'}</span>
      </div>
    </div>
  );
}

export { TenantOps };
