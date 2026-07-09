import React, { useState } from 'react';
import 'tdesign-react/es/_util/react-19-adapter.js';
import {
  Alert as TAlert,
  Button as TButton,
  Card as TCard,
  ConfigProvider as TConfigProvider,
  DialogPlugin,
  Divider,
  Empty as TEmpty,
  Image as TImage,
  Input as TInput,
  Layout as TLayout,
  MessagePlugin,
  QRCode as TQRCode,
  Select as TSelect,
  Space,
  Statistic as TStatistic,
  Table as TTable,
  Tag as TTag,
  Typography as TTypography,
  Upload as TUpload
} from 'tdesign-react';
import 'tdesign-react/es/style/index.css';

const { Text, Title } = TTypography;

function UiApp({ children }) {
  return children;
}
UiApp.useApp = () => ({ message: MessagePlugin, modal: DialogPlugin });

function Button({ type, danger, ...props }) {
  return <TButton theme={danger ? 'danger' : type === 'primary' ? 'primary' : 'default'} {...props} />;
}

function Card({ title, extra, children, ...props }) {
  const header = title || extra ? (
    <div className="card-header">
      <div>{title}</div>
      <div>{extra}</div>
    </div>
  ) : undefined;
  return <TCard header={header} {...props}>{children}</TCard>;
}

function Table({ dataSource = [], columns = [], rowKey = 'id', pagination, locale, ...props }) {
  const keyName = typeof rowKey === 'function' ? '__rowKey' : rowKey;
  const data = typeof rowKey === 'function'
    ? dataSource.map((row, index) => ({ ...row, __rowKey: rowKey(row, index) || index }))
    : dataSource;
  const nextColumns = columns.map((column, index) => {
    const { render, dataIndex, ...rest } = column;
    const colKey = column.dataIndex || column.key || `col_${index}`;
    return {
      ...rest,
      colKey,
      cell: render
        ? ({ row }) => render(dataIndex ? row[dataIndex] : undefined, row)
        : dataIndex
          ? ({ row }) => row[dataIndex]
          : column.cell
    };
  });
  return <TTable rowKey={keyName} data={data} columns={nextColumns} pagination={pagination === false ? undefined : pagination} empty={locale?.emptyText} {...props} />;
}

function Menu({ selectedKeys = [], items = [], onClick }) {
  return (
    <div className="td-menu-adapter">
      {items.map((item) => item.type === 'group'
        ? <div className="menu-group" key={item.label}>{item.label}</div>
        : (
          <button
            key={item.key}
            className={selectedKeys.includes(item.key) ? 'active' : ''}
            onClick={() => onClick?.({ key: item.key })}
          >
            {item.icon}<span>{item.label}</span>{item.badge ? <em>{item.badge}</em> : null}
          </button>
        ))}
    </div>
  );
}

function Badge({ status }) {
  return <span className={`status-dot ${status || ''}`} />;
}

function Result({ status, title, subTitle }) {
  return <div className={`result-box ${status || ''}`}><h2>{title}</h2><p>{subTitle}</p></div>;
}

function Descriptions({ title, children }) {
  return <div className="desc-box">{title ? <h3>{title}</h3> : null}<div className="desc-grid">{children}</div></div>;
}
Descriptions.Item = function DescriptionItem({ label, children }) {
  return <div className="desc-item"><span>{label}</span><strong>{children}</strong></div>;
};

function Tabs({ items = [] }) {
  const [active, setActive] = useState(items[0]?.key);
  const current = items.find((item) => item.key === active) || items[0];
  return (
    <div className="tabs-adapter">
      <div className="tabs-head">{items.map((item) => <button className={item.key === current?.key ? 'active' : ''} key={item.key} onClick={() => setActive(item.key)}>{item.label}</button>)}</div>
      <div>{current?.children}</div>
    </div>
  );
}

function Alert({ type, message, description, showIcon, ...props }) {
  return <TAlert theme={type === 'success' ? 'success' : type === 'warning' ? 'warning' : 'info'} message={message} description={description} {...props} />;
}

function List({ dataSource = [], renderItem, locale }) {
  if (!dataSource.length) return <div className="list-row">{locale?.emptyText || <TEmpty description="暂无数据" />}</div>;
  return <div>{dataSource.map((item, index) => <div className="list-row" key={item.id || index}>{renderItem(item)}</div>)}</div>;
}
List.Item = function ListItem({ children, className = '', onClick }) {
  return <div className={className} onClick={onClick}>{children}</div>;
};
List.Item.Meta = function ListItemMeta({ title, description }) {
  return <div><div>{title}</div><div className="muted">{description}</div></div>;
};

function Upload({ beforeUpload, children }) {
  return <label className="upload-adapter">{children}<input type="file" onChange={(event) => event.target.files?.[0] && beforeUpload?.(event.target.files[0])} /></label>;
}

function InputAdapter({ onChange, onPressEnter, ...props }) {
  return <TInput {...props} onEnter={onPressEnter} onChange={(value) => onChange?.({ target: { value } })} />;
}

const Input = Object.assign(InputAdapter, {
  Password: (props) => <InputAdapter type="password" {...props} />,
  Search: ({ onSearch, ...props }) => (
    <InputAdapter
      {...props}
      suffix={<Button size="small" onClick={() => onSearch?.()}>搜索</Button>}
      onPressEnter={onSearch}
    />
  )
});

const Modal = { info: ({ title, content, width }) => DialogPlugin.alert({ header: title, body: content, width }) };
const theme = {};

export {
  Alert,
  Badge,
  Button,
  Card,
  TConfigProvider as ConfigProvider,
  Descriptions,
  Divider,
  TEmpty as Empty,
  TImage as Image,
  Input,
  TLayout as Layout,
  List,
  Menu,
  Modal,
  TQRCode as QRCode,
  Result,
  TSelect as Select,
  Space,
  TStatistic as Statistic,
  TTag as Tag,
  Table,
  Tabs,
  Text,
  Title,
  UiApp,
  Upload,
  theme
};
