import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { clampField, drawField, geometryIssues, roundMm } from './sample-coordinate-geometry.mjs';

const ENDPOINT = '/admin/api/system/sample-coordinate-drafts';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function downloadJson(fileName, value) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export default function SampleCoordinateEditor() {
  const [workspace, setWorkspace] = useState(null);
  const [variantIndex, setVariantIndex] = useState(0);
  const [variant, setVariant] = useState(null);
  const [selectedIndex, setSelectedIndex] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const [zoom, setZoom] = useState(100);
  const [drawMode, setDrawMode] = useState(false);
  const stageRef = useRef(null);
  const dragRef = useRef(null);

  async function load(preferredId = '') {
    setBusy(true);
    setError('');
    try {
      const payload = await api(ENDPOINT);
      const nextIndex = Math.max(0, payload.variants.findIndex((item) => item.id === preferredId));
      setWorkspace(payload);
      setVariantIndex(nextIndex);
      setVariant(clone(payload.variants[nextIndex] || null));
      setSelectedIndex(null);
      setDrawMode(false);
      setDirty(false);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { load(); }, []);
  useEffect(() => {
    const beforeUnload = (event) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);

  const issues = useMemo(() => geometryIssues(variant), [variant]);
  const selectedField = selectedIndex === null ? null : variant?.fields?.[selectedIndex];
  const visibleFieldIndexes = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return (variant?.fields || []).map((field, index) => ({ field, index }))
      .filter(({ field }) => !query || `${field.id} ${field.label} ${field.fieldPath}`.toLowerCase().includes(query));
  }, [variant, filter]);

  function switchVariant(nextIndex) {
    if (nextIndex === variantIndex) return;
    if (dirty && !window.confirm('当前变体尚未保存，确定切换并放弃本次修改吗？')) return;
    setVariantIndex(nextIndex);
    setVariant(clone(workspace.variants[nextIndex]));
    setSelectedIndex(null);
    setDrawMode(false);
    setDirty(false);
    setError('');
    setNotice('');
    setFilter('');
  }

  function mutateField(index, updater) {
    setVariant((current) => {
      const next = clone(current);
      next.fields[index] = updater({ ...next.fields[index] }, next.page);
      return next;
    });
    setDirty(true);
    setNotice('');
  }

  function startPointer(event, index, mode) {
    if (drawMode) {
      startDraw(event);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSelectedIndex(index);
    const startField = { ...variant.fields[index] };
    dragRef.current = {
      index,
      mode,
      clientX: event.clientX,
      clientY: event.clientY,
      rect,
      page: variant.page,
      startField
    };
    const move = (moveEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = (moveEvent.clientX - drag.clientX) / drag.rect.width * Number(drag.page.width);
      const dy = (moveEvent.clientY - drag.clientY) / drag.rect.height * Number(drag.page.height);
      mutateField(drag.index, (field, page) => {
        if (drag.mode === 'move') {
          field.x = roundMm(drag.startField.x + dx);
          field.y = roundMm(drag.startField.y + dy);
        } else {
          field.w = roundMm(drag.startField.w + dx);
          field.h = roundMm(drag.startField.h + dy);
        }
        return clampField(field, page);
      });
    };
    const end = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  function pointOnPage(event, rect, page) {
    return {
      x: roundMm(Math.max(0, Math.min(Number(page.width), (event.clientX - rect.left) / rect.width * Number(page.width)))),
      y: roundMm(Math.max(0, Math.min(Number(page.height), (event.clientY - rect.top) / rect.height * Number(page.height))))
    };
  }

  function startDraw(event) {
    if (!drawMode || selectedIndex === null) {
      setSelectedIndex(null);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const start = pointOnPage(event, rect, variant.page);
    const originalField = { ...variant.fields[selectedIndex] };
    dragRef.current = {
      index: selectedIndex,
      mode: 'draw',
      rect,
      page: variant.page,
      start,
      originalField,
      wasDirty: dirty,
      width: 0,
      height: 0
    };
    const move = (moveEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.mode !== 'draw') return;
      const point = pointOnPage(moveEvent, drag.rect, drag.page);
      const width = Math.abs(point.x - drag.start.x);
      const height = Math.abs(point.y - drag.start.y);
      drag.width = width;
      drag.height = height;
      mutateField(drag.index, (field, page) => drawField(field, drag.start, point, page));
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
    };
    const cancel = () => {
      const drag = dragRef.current;
      cleanup();
      dragRef.current = null;
      if (drag?.originalField) {
        setVariant((current) => {
          const next = clone(current);
          next.fields[drag.index] = drag.originalField;
          return next;
        });
        setDirty(drag.wasDirty);
      }
      setDrawMode(false);
      setNotice('已取消重新拉框。');
    };
    dragRef.current.cancel = cancel;
    const end = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      cleanup();
      if (!drag || drag.width < 0.5 || drag.height < 0.5) {
        setVariant((current) => {
          const next = clone(current);
          next.fields[selectedIndex] = drag?.originalField || next.fields[selectedIndex];
          return next;
        });
        setDirty(drag?.wasDirty || false);
        setError('拉框过小，未替换原坐标；请至少拉出 0.5mm × 0.5mm。');
        return;
      }
      setDrawMode(false);
      setError('');
      setNotice('新框已画好，请核对毫米值并保存当前变体。');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  function changeCoordinate(key, rawValue) {
    if (selectedIndex === null || rawValue === '') return;
    const value = Number(rawValue);
    if (!Number.isFinite(value)) return;
    mutateField(selectedIndex, (field, page) => clampField({ ...field, [key]: value }, page));
  }

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && drawMode) {
        event.preventDefault();
        if (typeof dragRef.current?.cancel === 'function') dragRef.current.cancel();
        else {
          setDrawMode(false);
          setNotice('已取消重新拉框。');
        }
        return;
      }
      if (selectedIndex === null || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      event.preventDefault();
      const step = event.shiftKey ? 1 : 0.2;
      mutateField(selectedIndex, (field, page) => {
        if (event.key === 'ArrowLeft') field.x -= step;
        if (event.key === 'ArrowRight') field.x += step;
        if (event.key === 'ArrowUp') field.y -= step;
        if (event.key === 'ArrowDown') field.y += step;
        return clampField(field, page);
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIndex, drawMode]);

  async function save() {
    if (!variant) return;
    setBusy(true);
    setError('');
    try {
      const result = await api(ENDPOINT, {
        method: 'PUT',
        body: JSON.stringify({
          templateKey: variant.templateKey,
          variantKey: variant.variantKey,
          baseContractSha256: variant.baseContractSha256,
          expectedRevision: variant.draft?.revision || 0,
          fields: variant.fields.map(({ fieldPath, x, y, w, h }) => ({ fieldPath, x, y, w, h }))
        })
      });
      setNotice(result.draft.validation.issueCount
        ? `草稿已保存；仍有 ${result.draft.validation.issueCount} 组重叠，提交技术复核前必须清零。`
        : '草稿已保存，可继续校准或导出复核包。');
      await load(variant.id);
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (!variant) return;
    if (!variant.draft) {
      await load(variant.id);
      return;
    }
    if (!window.confirm('确定删除此变体的已保存草稿并恢复当前运行坐标吗？')) return;
    setBusy(true);
    setError('');
    try {
      await api(ENDPOINT, {
        method: 'DELETE',
        body: JSON.stringify({
          templateKey: variant.templateKey,
          variantKey: variant.variantKey,
          expectedRevision: variant.draft.revision
        })
      });
      await load(variant.id);
      setNotice('已删除草稿并恢复当前运行坐标。');
    } catch (resetError) {
      setError(resetError.message);
    } finally {
      setBusy(false);
    }
  }

  async function exportDrafts() {
    setBusy(true);
    setError('');
    try {
      const result = await api(`${ENDPOINT}/export`);
      downloadJson(result.fileName, {
        ...result.document,
        documentSha256: result.documentSha256
      });
      setNotice(result.document.summary.readyForTechnicalReview
        ? '已导出技术复核草稿。它仍不是正式 v2 证据。'
        : '已导出草稿，但仍有缺失、过期或重叠项，暂不可进入技术复核。');
    } catch (exportError) {
      setError(exportError.message);
    } finally {
      setBusy(false);
    }
  }

  if (!workspace || !variant) {
    return <section><div className="sample-toolbar"><div><h1>坐标校准</h1><p>正在加载 36 个票面变体……</p></div></div>{error ? <div className="sample-notice danger">{error}</div> : null}</section>;
  }

  return (
    <section className="coordinate-governance">
      <div className="sample-toolbar">
        <div><h1>样票坐标校准</h1><p>在当前底图上拖框、缩放和毫米微调；保存的是草稿，重新构建发布后才可能生效。</p></div>
        <div className="coordinate-actions"><button type="button" className="secondary" disabled={busy} onClick={exportDrafts}>导出复核草稿</button><button type="button" disabled={busy || !dirty} onClick={save}>{busy ? '处理中…' : '保存当前变体'}</button></div>
      </div>
      <div className="sample-notice warning"><strong>证据边界：</strong>{workspace.warning}</div>
      {error ? <div className="sample-notice danger">{error}</div> : null}
      {notice ? <div className="sample-notice success">{notice}</div> : null}
      <div className="coordinate-summary">
        <span>变体 <b>{workspace.summary.variantCount}</b></span>
        <span>字段框 <b>{workspace.summary.coordinateCount}</b></span>
        <span>已存草稿 <b>{workspace.summary.savedVariantCount}</b></span>
        <span>问题 <b>{workspace.summary.issueCount}</b></span>
      </div>

      <div className="coordinate-editor-grid">
        <aside className="sample-card coordinate-sidebar">
          <label className="coordinate-label" htmlFor="coordinate-variant">票面变体</label>
          <select id="coordinate-variant" value={variantIndex} onChange={(event) => switchVariant(Number(event.target.value))}>
            {workspace.variants.map((item, index) => <option key={item.id} value={index}>{String(index + 1).padStart(2, '0')} · {item.templateKey} · {item.variantKey}</option>)}
          </select>
          <div className="coordinate-variant-meta">
            <span>{variant.page.width} × {variant.page.height} mm</span>
            <span>{variant.fields.length} 个框</span>
            <span>{variant.draft ? `草稿 r${variant.draft.revision}` : '尚未保存草稿'}</span>
          </div>

          <div className="coordinate-button-row"><button type="button" className="secondary" disabled={busy} onClick={reset}>{variant.draft ? '删除草稿' : '放弃本次修改'}</button><button type="button" disabled={busy || !dirty} onClick={save}>保存</button></div>
          <label className="coordinate-label">当前字段</label>
          {selectedField ? <div className="coordinate-selected"><strong>{selectedField.id} · {selectedField.label}</strong><small>{selectedField.fieldPath}</small><button type="button" className={drawMode ? 'drawing' : ''} onClick={() => setDrawMode((value) => !value)}>{drawMode ? '取消重新拉框（Esc）' : '重新拉框'}</button></div> : <div className="sample-empty compact">点击票面框或下方字段。</div>}
          <div className="coordinate-input-grid">
            {['x', 'y', 'w', 'h'].map((key) => <label key={key}>{key.toUpperCase()} (mm)<input type="number" step="0.1" value={selectedField?.[key] ?? ''} disabled={!selectedField} onChange={(event) => changeCoordinate(key, event.target.value)} /></label>)}
          </div>
          <label className="coordinate-label" htmlFor="coordinate-field-filter">查找字段</label>
          <input id="coordinate-field-filter" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="编号、名称或 fieldPath" />
          <div className="coordinate-field-list">
            {visibleFieldIndexes.map(({ field, index }) => <button type="button" key={field.fieldPath} className={index === selectedIndex ? 'active' : ''} onClick={() => setSelectedIndex(index)}><b>{field.id} · {field.label}</b><small>{field.fieldPath}</small></button>)}
          </div>
        </aside>

        <main className="coordinate-canvas-panel">
          <div className={`coordinate-validation ${issues.invalidIndexes.size ? 'invalid' : 'valid'}`}>
            <span>{dirty ? '有未保存修改' : '当前修改已保存'}</span>
            <span>{issues.overlapPairs.length ? `${issues.overlapPairs.length} 组框重叠` : '无框重叠'}</span>
            <label>缩放 <input type="range" min="70" max="180" step="10" value={zoom} onChange={(event) => setZoom(Number(event.target.value))} /> {zoom}%</label>
          </div>
          <div className="coordinate-stage-scroll">
            <div ref={stageRef} className={`coordinate-stage ${drawMode ? 'draw-mode' : ''}`} style={{ aspectRatio: `${variant.page.width} / ${variant.page.height}`, width: `${zoom}%` }} onPointerDown={startDraw}>
              <img src={variant.imageUrl} alt={`${variant.templateKey} ${variant.variantKey} 底图`} draggable="false" />
              {variant.fields.map((field, index) => <div key={field.fieldPath} className={`coordinate-box ${index === selectedIndex ? 'active' : ''} ${issues.invalidIndexes.has(index) ? 'invalid' : ''}`} style={{ left: `${field.x / variant.page.width * 100}%`, top: `${field.y / variant.page.height * 100}%`, width: `${field.w / variant.page.width * 100}%`, height: `${field.h / variant.page.height * 100}%` }} onPointerDown={(event) => startPointer(event, index, 'move')} title={`${field.id} ${field.label}\n${field.fieldPath}`}><em>{field.id}</em><i className="coordinate-resize-handle" onPointerDown={(event) => startPointer(event, index, 'resize')} /></div>)}
            </div>
          </div>
          <p className="coordinate-hint">拖动框移动；拖右下角调整大小；选中后方向键微调 0.2mm，Shift + 方向键移动 1mm。允许保存中间态重叠，导出后仍会标记为不可复核。</p>
          {issues.overlapPairs.length ? <details className="coordinate-issues"><summary>查看 {issues.overlapPairs.length} 组重叠</summary><ul>{issues.overlapPairs.map(([left, right]) => <li key={`${left}|${right}`}>{left} ↔ {right}</li>)}</ul></details> : null}
        </main>
      </div>
    </section>
  );
}
