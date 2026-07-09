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

const inventoryTypeLabels = {
  sync_stock: '发票库存',
  online_apply: '网上申领',
  distribute: '网络分发',
  blank_void: '空白作废'
};

const inventoryStatusLabels = {
  recorded: '已登记',
  pending: '待处理',
  done: '已完成',
  failed: '处理失败'
};

function InventoryCenter({ askUser, callApi, message }) {
  const [data, setData] = useState({ operations: [], summary: {} });
  const [forbidden, setForbidden] = useState(false);

  async function load() {
    try {
      setForbidden(false);
      setData(await callApi('/issuer/api/invoice-inventory'));
    } catch (error) {
      if (isForbidden(error)) setForbidden(true);
      else message.error(error.message);
    }
  }

  async function addOperation(type) {
    const quantity = await askUser(`${inventoryTypeLabels[type]}数量`, '1');
    if (!quantity) return;
    const reason = await askUser('操作说明');
    if (!reason) return;
    const invoiceType = await askUser('票种', '数电票');
    try {
      await callApi('/issuer/api/invoice-inventory/operations', {
        method: 'POST',
        body: JSON.stringify({
          type,
          quantity,
          reason,
          operator: localStorage.getItem('issuerOperator') || '',
          invoiceType: invoiceType || '数电票'
        })
      });
      await load();
      message.success('库存台账已登记');
    } catch (error) {
      message.error(error.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (forbidden) return <Card className="content-card"><Result status="403" title="需要财务管理员权限" subTitle="库存、申领、分发和空白作废由财务管理员登记。" /></Card>;

  const operations = data.operations || [];
  const summary = data.summary || {};
  const balanceLabel = Object.entries(summary.byInvoiceType || {})
    .map(([invoiceType, quantity]) => `${invoiceType} ${quantity}`)
    .join(' · ') || '尚未盘点';

  return (
    <div className="ops-page ops-workbench">
      <div className="ops-toolbar">
        <div>
          <h1>库存管理</h1>
          <p>发票库存、申领、分发和空白作废统一登记。</p>
        </div>
        <div className="ops-toolbar-actions">
          <Button icon={<RefreshIcon />} onClick={load}>刷新</Button>
          <Button type="primary" onClick={() => addOperation('sync_stock')}>登记库存</Button>
        </div>
      </div>

      <div className="ops-metrics">
        <div className="ops-metric blue"><span>库存记录</span><strong>{operations.length}</strong><em>人工台账</em></div>
        <div className="ops-metric green"><span>当前结余</span><strong>{summary.available ?? 0}</strong><em>{balanceLabel}</em></div>
        <div className="ops-metric gold"><span>申领/分发</span><strong>{operations.filter((item) => ['online_apply', 'distribute'].includes(item.type)).length}</strong><em>需留凭证</em></div>
        <div className="ops-metric red"><span>空白作废</span><strong>{operations.filter((item) => item.type === 'blank_void').length}</strong><em>重点审计</em></div>
      </div>

      <div className="ops-grid module-grid">
        <section className="ops-panel ops-span-2">
          <div className="ops-panel-head">
            <div>
              <h2>库存台账</h2>
              <p>记录保留操作说明、票种、数量、操作人和时间。</p>
            </div>
          </div>
          <Table
            rowKey="id"
            dataSource={operations}
            columns={[
              { title: '类型', render: (_, row) => inventoryTypeLabels[row.type] || row.type },
              { title: '票种', dataIndex: 'invoiceType' },
              { title: '数量', dataIndex: 'quantity' },
              { title: '操作后结余', render: (_, row) => row.balanceAfter ?? '-' },
              { title: '状态', render: (_, row) => inventoryStatusLabels[row.status] || displayGeneralStatus(row.status) },
              { title: '操作人', render: (_, row) => displayActor(row.operator) },
              { title: '说明', render: (_, row) => displayNote(row.reason) },
              { title: '时间', render: (_, row) => displayDateTime(row.createdAt) }
            ]}
          />
        </section>
        <aside className="ops-panel ops-side-panel">
          <div className="ops-panel-head">
            <div>
              <h2>登记操作</h2>
              <p>登记库存为盘点快照，申领增加结余，分发和空白作废扣减结余。</p>
            </div>
          </div>
          <div className="action-buttons compact">
            {Object.entries(inventoryTypeLabels).map(([type, label]) => <Button key={type} onClick={() => addOperation(type)}>{label}</Button>)}
          </div>
          <Alert className="ops-alert" type={summary.hasShortage ? 'warning' : 'info'} showIcon message={summary.hasShortage ? '存在负库存，请重新盘点并核对台账。' : '网上申领、网络分发、空白作废需要保留人工凭证。'} />
        </aside>
      </div>
    </div>
  );
}

export { InventoryCenter };
