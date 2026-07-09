import React, { useEffect, useState } from 'react';
import { Button, Card, Empty, Result, Table, Tag } from './ui.jsx';

function statusColor(status) {
  if (status === 'pass') return 'green';
  if (status === 'fail') return 'red';
  return 'orange';
}

export function GovernanceCenter({ callApi }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');

  async function load() {
    try {
      setError('');
      setReport(await callApi('/admin/api/system/production-readiness?strict=1&profile=sample_only'));
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  useEffect(() => { load(); }, []);

  if (error) return <Card><Result status="error" title="生产门禁加载失败" subTitle={error} /><Button onClick={load}>重试</Button></Card>;
  if (!report) return <Card>加载中...</Card>;
  const checks = report.checks || [];
  return (
    <div className="ops-page">
      <div className="ops-toolbar">
        <div><h1>样票版生产治理</h1><p>这里只展示生产门禁，不提供自动化、支付或正式开票操作。</p></div>
        <Button onClick={load}>刷新</Button>
      </div>
      <Card>
        <Table
          rowKey="name"
          dataSource={checks}
          locale={{ emptyText: <Empty description="暂无门禁结果" /> }}
          columns={[
            { title: '检查项', dataIndex: 'name' },
            { title: '结果', render: (_, row) => <Tag color={statusColor(row.status)}>{row.status || '-'}</Tag> },
            { title: '说明', dataIndex: 'message' }
          ]}
        />
      </Card>
    </div>
  );
}

export function SubscriptionCenter() {
  return null;
}
