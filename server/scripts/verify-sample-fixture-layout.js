'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const { expectedTemplateVariants } = require('../src/sample-template-service');
const { buildInvoiceSchema, readInvoiceSchemaValue } = require('../../utils/invoice-schema');

const rawManifest = String(process.argv.find((arg) => arg.startsWith('--manifest=')) || '').slice(11).trim();
const artifactsPrefix = '--artifacts-dir=';
const artifactsArgument = process.argv.find((arg) => arg.startsWith(artifactsPrefix));
const rawArtifactsDir = artifactsArgument === undefined
  ? ''
  : String(artifactsArgument).slice(artifactsPrefix.length).trim();
const repositoryRoot = path.resolve(__dirname, '..', '..');

function key(input = {}) {
  return `${String(input.templateKey || '').trim()}::${String(input.variantKey || '').trim()}`;
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function evidenceFile(root, relativePath) {
  const target = path.resolve(root, String(relativePath || ''));
  if (!inside(root, target) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error(`验收文件不存在或越界：${relativePath}`);
  }
  return target;
}

function prepareArtifactsDir(raw) {
  if (!path.isAbsolute(raw)) throw new Error('必须传入绝对外部路径 --artifacts-dir=<directory>');
  const target = path.resolve(raw);
  if (inside(repositoryRoot, target)) throw new Error('布局验收产物目录必须位于代码仓库外');
  fs.mkdirSync(target, { recursive: true });
  const realRepositoryRoot = fs.realpathSync(repositoryRoot);
  const realTarget = fs.realpathSync(target);
  if (inside(realRepositoryRoot, realTarget)) throw new Error('布局验收产物目录必须位于代码仓库外');
  return realTarget;
}

function artifactFileName(input = {}) {
  const slug = [input.templateKey, input.variantKey]
    .map((value) => String(value || '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-'))
    .join('--');
  return `${slug}.png`;
}

function hasValue(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return String(value == null ? '' : value).trim().length > 0;
}

function fieldFontSizePx({ width, height, pageHeightMm, fieldHeightMm }) {
  const configured = Number(width) * (18 / 750);
  const fieldHeight = Number(fieldHeightMm) / Number(pageHeightMm) * Number(height);
  const heightBound = Math.max(0.5, (fieldHeight - 0.5) / 1.18);
  return Math.max(0.5, Math.min(configured, heightBound));
}

function valueAt(fixture = {}, fieldPath = '') {
  const values = fixture.values && typeof fixture.values === 'object' ? fixture.values : {};
  if (Object.hasOwn(values, fieldPath)) return values[fieldPath];
  const input = fixture.data && typeof fixture.data === 'object' ? fixture.data : fixture;
  if (fieldPath === 'form.special.tollTaxTreatment') return input.businessData?.tollTaxTreatment || '';
  const direct = fieldPath.split('.').reduce((value, part) => (
    value && typeof value === 'object' ? value[part] : undefined
  ), input);
  if (direct !== undefined && direct !== null) return direct;
  if (fieldPath === 'form.invoiceName') return input.invoiceType || '';
  if (fieldPath === 'form.invoiceNumber') {
    return input.isFormal === true ? (input.formalInvoiceNumber || '') : '不可用';
  }
  if (fieldPath === 'form.invoiceDate') {
    return input.invoiceDate || (input.createdAt ? String(input.createdAt).slice(0, 10) : '');
  }
  if (fieldPath === 'form.drawer') return input.drawer || input.seller?.drawer || '';
  if (fieldPath === 'totals.uppercaseAmount') return input.totalUppercase || '';
  return readInvoiceSchemaValue(input, fieldPath);
}

const REVERSE_PURCHASE_PROJECTION = Object.freeze({
  'form.companyName': 'seller.companyName',
  'form.taxNumber': 'seller.taxNumber',
  'form.address': 'seller.address',
  'form.phone': 'seller.phone',
  'form.bankName': 'seller.bankName',
  'form.bankAccount': 'seller.bankAccount',
  'seller.companyName': 'form.scenarioFields.agriculturalSellerName',
  'seller.taxNumber': 'form.scenarioFields.agriculturalSellerIdNumber',
  'items.0.name': 'form.scenarioFields.agriculturalProductName',
  'items.0.unit': 'form.scenarioFields.agriculturalUnit',
  'items.0.quantity': 'form.scenarioFields.agriculturalQuantity',
  'items.0.unitPrice': 'form.scenarioFields.agriculturalUnitPrice',
  'items.0.amount': 'form.scenarioFields.agriculturalTotalAmount'
});

function fieldContext(coverage = {}) {
  const schema = buildInvoiceSchema(coverage);
  const workflowOnly = new Set((schema.fields || [])
    .filter((field) => field.sampleVisibility === 'workflow_only')
    .map((field) => field.fieldPath));
  return {
    partyRoleMode: schema.partyRoleMode || 'standard_sale',
    workflowOnly
  };
}

function projectedSourcePath(template = {}, fieldPath = '', context = {}) {
  const targetAliases = Object.entries(template.fieldAliases || {})
    .filter(([, targetPath]) => targetPath === fieldPath);
  if (targetAliases.length) {
    const printableAlias = targetAliases.find(([sourcePath]) => !context.workflowOnly?.has(sourcePath));
    return printableAlias ? printableAlias[0] : '';
  }
  if (context.partyRoleMode === 'reverse_purchase') {
    return REVERSE_PURCHASE_PROJECTION[fieldPath] || fieldPath;
  }
  return fieldPath;
}

function displayRemark(fixture, template, context) {
  const base = String(valueAt(fixture, 'form.remark') || '').trim();
  const metadata = template.remarkMetadata;
  if (!metadata || !String(metadata.scenarioLabel || '').trim()) return base;
  const parts = [`业务场景：${String(metadata.scenarioLabel).trim()}`];
  (metadata.fields || []).forEach(({ fieldPath, label }) => {
    if (context.workflowOnly?.has(fieldPath)) return;
    const value = String(valueAt(fixture, fieldPath) || '').trim();
    if (value) parts.push(`${label}：${value}`);
  });
  if (base) parts.push(`补充备注：${base}`);
  return parts.join('；');
}

function displayValue(fixture, template, fieldPath, context = {}) {
  if (context.workflowOnly?.has(fieldPath)) return '';
  if (fieldPath === 'form.remark') return displayRemark(fixture, template, context);
  const sourcePath = projectedSourcePath(template, fieldPath, context);
  if (!sourcePath || context.workflowOnly?.has(sourcePath)) return '';
  const value = valueAt(fixture, sourcePath);
  return hasValue(value) ? String(value) : '';
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function main() {
  if (!path.isAbsolute(rawManifest)) throw new Error('必须传入绝对路径 --manifest=<v2 manifest>');
  const manifestFile = path.resolve(rawManifest);
  const root = path.dirname(manifestFile);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const fixtures = manifest.acceptanceFixtures;
  if (!Array.isArray(fixtures)) throw new Error('v2 manifest 必须内嵌 acceptanceFixtures[]');
  const artifactsDir = artifactsArgument === undefined ? '' : prepareArtifactsDir(rawArtifactsDir);
  const fixtureMap = new Map(fixtures.map((fixture) => [key(fixture), fixture]));
  const manifestTemplates = new Map(manifest.templates.map((template) => [key(template), template]));
  const browser = await chromium.launch({ headless: true });
  const reports = [];
  try {
    const page = await browser.newPage();
    for (const expected of expectedTemplateVariants()) {
      const variantKey = key(expected);
      const fixture = fixtureMap.get(variantKey);
      const evidence = manifestTemplates.get(variantKey);
      if (!fixture || !evidence) throw new Error(`验收变体缺失：${variantKey}`);
      const width = Number(evidence.renderProfile?.outputSize?.width);
      const height = Number(evidence.renderProfile?.outputSize?.height);
      if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error(`输出尺寸无效：${variantKey}`);
      await page.setViewportSize({ width, height });
      await page.setContent('<!doctype html><html><body></body></html>');
      const background = fs.readFileSync(evidenceFile(root, evidence.renderedImage)).toString('base64');
      const context = fieldContext(expected.coverage);
      const workflowOnlyExcluded = expected.template.fields
        .filter((field) => (
          field.sampleVisibility === 'workflow_only' || context.workflowOnly.has(field.fieldPath)
        ))
        .map((field) => field.fieldPath);
      const fields = expected.template.fields
        .filter((field) => (
          field.sampleVisibility !== 'workflow_only' && !context.workflowOnly.has(field.fieldPath)
        ))
        .map((field) => {
          const sourcePath = field.fieldPath === 'form.remark'
            ? 'remarkMetadata'
            : projectedSourcePath(expected.template, field.fieldPath, context);
          return {
            fieldPath: field.fieldPath,
            sourcePath,
            value: displayValue(fixture, expected.template, field.fieldPath, context),
            x: field.x,
            y: field.y,
            w: field.w,
            h: field.h,
            align: field.align || '',
            fontSize: fieldFontSizePx({
              width,
              height,
              pageHeightMm: expected.template.page.height,
              fieldHeightMm: field.h
            })
          };
        });
      await page.evaluate(({ background, fields, width, height, pageWidthMm, pageHeightMm }) => {
        document.body.style.margin = '0';
        const ticket = document.createElement('div');
        ticket.id = 'ticket';
        Object.assign(ticket.style, {
          position: 'relative', width: `${width}px`, height: `${height}px`, overflow: 'hidden', background: '#fff'
        });
        const image = document.createElement('img');
        image.id = 'background';
        image.src = `data:image/png;base64,${background}`;
        Object.assign(image.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
        ticket.appendChild(image);
        const layer = document.createElement('div');
        Object.assign(layer.style, { position: 'absolute', inset: '0', zIndex: '2' });
        fields.forEach((field) => {
          const element = document.createElement('div');
          element.dataset.fieldPath = field.fieldPath;
          element.textContent = field.value;
          Object.assign(element.style, {
            position: 'absolute',
            left: `${field.x / pageWidthMm * width}px`,
            top: `${field.y / pageHeightMm * height}px`,
            width: `${field.w / pageWidthMm * width}px`,
            height: `${field.h / pageHeightMm * height}px`,
            display: 'flex', alignItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap',
            boxSizing: 'border-box', color: '#111827', fontFamily: 'sans-serif',
            fontSize: `${field.fontSize}px`, lineHeight: '1.18',
            justifyContent: field.align === 'right' ? 'flex-end' : (field.align === 'center' ? 'center' : 'flex-start'),
            textAlign: field.align || 'left'
          });
          layer.appendChild(element);
        });
        ticket.appendChild(layer);
        const watermark = document.createElement('div');
        watermark.id = 'watermark';
        watermark.textContent = '样票 · 非正式发票 · 不可查验';
        Object.assign(watermark.style, {
          position: 'absolute', right: `${width * 0.017}px`, bottom: `${height * 0.013}px`, zIndex: '3',
          color: 'rgba(118,18,18,.42)', fontFamily: 'sans-serif', fontSize: `${Math.max(8, width * 16 / 750)}px`
        });
        ticket.appendChild(watermark);
        document.body.appendChild(ticket);
      }, {
        background,
        fields,
        width,
        height,
        pageWidthMm: expected.template.page.width,
        pageHeightMm: expected.template.page.height
      });
      await page.waitForFunction(() => document.querySelector('#background')?.complete === true);
      const layout = await page.evaluate(() => {
        const nodes = [...document.querySelectorAll('[data-field-path]')]
          .filter((node) => node.textContent.trim());
        const overflow = nodes.filter((node) => (
          node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1
        )).map((node) => node.dataset.fieldPath);
        const overlap = [];
        nodes.forEach((left, index) => nodes.slice(index + 1).forEach((right) => {
          const a = left.getBoundingClientRect();
          const b = right.getBoundingClientRect();
          const area = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
            * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          if (area > 1) overlap.push(`${left.dataset.fieldPath}|${right.dataset.fieldPath}`);
        }));
        const watermark = document.querySelector('#watermark');
        return {
          overflow,
          overlap,
          watermarkOk: watermark?.textContent === '样票 · 非正式发票 · 不可查验'
            && Number(getComputedStyle(watermark).zIndex) > 2
        };
      });
      const rendered = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height } });
      const report = {
        variantKey,
        partyRoleMode: context.partyRoleMode,
        renderedFieldCount: fields.filter((field) => hasValue(field.value)).length,
        projectedFields: fields
          .filter((field) => field.sourcePath && field.sourcePath !== field.fieldPath)
          .map(({ fieldPath, sourcePath }) => ({ fieldPath, sourcePath })),
        workflowOnlyExcluded,
        ...layout,
        renderedFixtureSha256: sha256(rendered)
      };
      reports.push(report);
      if (artifactsDir) fs.writeFileSync(path.join(artifactsDir, artifactFileName(expected)), rendered);
      if (!report.renderedFieldCount || layout.overflow.length || layout.overlap.length || !layout.watermarkOk) {
        throw new Error(`验收叠字布局失败：${JSON.stringify(report)}`);
      }
    }
  } finally {
    await browser.close();
  }
  const result = { ok: true, fixtureCount: reports.length, reports };
  if (artifactsDir) {
    fs.writeFileSync(path.join(artifactsDir, 'layout-report.json'), `${JSON.stringify(result, null, 2)}\n`);
  }
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  REVERSE_PURCHASE_PROJECTION,
  displayValue,
  fieldContext,
  fieldFontSizePx,
  hasValue,
  projectedSourcePath,
  valueAt
};
