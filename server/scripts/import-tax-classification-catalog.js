'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');
const { inspectVersionEvidenceFile } = require('../src/tax-classification-catalog');

const repositoryRoot = path.resolve(__dirname, '..', '..');

const args = process.argv.slice(2);
const inputFile = args.find((arg) => !arg.startsWith('--'));
const option = (name) => String(args.find((arg) => arg.startsWith(`--${name}=`)) || '').slice(name.length + 3).trim();

if (!inputFile) {
  throw new Error('用法：npm run tax-catalog:import -- <税局导出文件> --version=<目录版本> --source-url=<chinatax.gov.cn 地址> --exported-at=<ISO时间> --operator=<经办人> --version-screenshot=<截图> --evidence-manifest=<证据清单>');
}

const sourceUrl = option('source-url');
const sourceType = option('source-type') || 'official';
const sheetName = option('sheet');
const version = option('version');
const exportedAt = option('exported-at');
const operator = option('operator');
const versionScreenshot = option('version-screenshot');
const evidenceManifest = option('evidence-manifest');
if (!['official', 'public_candidate'].includes(sourceType)) {
  throw new Error('--source-type 仅支持 official 或 public_candidate');
}
if (!version) throw new Error('必须填写 --version，记录目录版本');
if (sourceType === 'official' && !/^https:\/\/([a-z0-9-]+\.)*chinatax\.gov\.cn(?:\/|$)/i.test(sourceUrl)) {
  throw new Error('source-url 必须是 chinatax.gov.cn 官方地址');
}
if (sourceType === 'public_candidate' && !/^https:\/\//i.test(sourceUrl)) {
  throw new Error('公共候选目录的 source-url 必须是 HTTPS 地址');
}
const exportedAtMs = Date.parse(exportedAt);
if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(exportedAt)
  || !Number.isFinite(exportedAtMs) || exportedAtMs > Date.now() + 5 * 60 * 1000) {
  throw new Error('必须填写有效且不晚于当前时间的 --exported-at ISO时间');
}
if (!operator) throw new Error('必须填写 --operator 记录税务经办人');
if (!versionScreenshot) throw new Error('必须填写 --version-screenshot 绑定平台版本截图');
if (!evidenceManifest) throw new Error('必须填写 --evidence-manifest 生成受控证据清单');

function isInside(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`)
    && relative !== '..'
    && !path.isAbsolute(relative));
}

function externalAbsolute(input, label) {
  if (!path.isAbsolute(String(input || ''))) throw new Error(`${label}必须使用仓库外绝对路径`);
  const resolved = path.resolve(input);
  if (isInside(repositoryRoot, resolved)) throw new Error(`${label}必须位于代码仓库外`);
  return resolved;
}

const HEADER_ALIASES = {
  code: ['Sphfwssflhbbm', '合并编码', '税收分类编码', '商品和服务税收分类编码', '商品编码'],
  name: ['Hwhlwmc', '商品和服务名称', '商品名称', '项目名称', '货物和劳务名称', '名称'],
  shortName: ['简称', '税收分类简称', '商品和服务税收分类简称'],
  description: ['Sm', '说明', '描述'],
  taxRate: ['Zzsslhzzsl', '增值税税率', '一般纳税人增值税税率', '税率'],
  status: ['Zt', '编码状态'],
  summary: ['Sfhzx', '汇总项', '是否汇总项(是汇总项不能用)']
};

function text(value) {
  return String(value == null ? '' : value).trim();
}

function valueFor(row, aliases) {
  const key = Object.keys(row).find((name) => aliases.includes(text(name)));
  return key ? text(row[key]) : '';
}

function workbookRows(input, type = 'buffer') {
  const workbook = XLSX.read(input, { type });
  if (sheetName && !workbook.Sheets[sheetName]) throw new Error(`工作表不存在：${sheetName}`);
  const sheets = sheetName ? [sheetName] : workbook.SheetNames;
  return sheets.flatMap((name) => XLSX.utils.sheet_to_json(workbook.Sheets[name], {
    defval: '',
    raw: false
  }));
}

function inputRows(buffer, extension) {
  if (extension === '.json') {
    const parsed = JSON.parse(buffer.toString('utf8'));
    return Array.isArray(parsed) ? parsed : (parsed.items || []);
  }
  if (extension === '.csv' || extension === '.tsv') {
    return workbookRows(buffer.toString('utf8').replace(/^\uFEFF/, ''), 'string');
  }
  return workbookRows(buffer);
}

const configuredOutput = String(process.env.TAX_CLASSIFICATION_CATALOG_FILE || '').trim();
if (!configuredOutput) {
  throw new Error('必须通过 TAX_CLASSIFICATION_CATALOG_FILE 指定仓库外候选目录绝对路径');
}
const absoluteInput = externalAbsolute(inputFile, '原始导出文件');
const absoluteScreenshot = externalAbsolute(versionScreenshot, '版本截图');
const absoluteManifest = externalAbsolute(evidenceManifest, '证据清单');
const absoluteOutput = externalAbsolute(configuredOutput, '候选目录');
if (!fs.existsSync(absoluteInput) || !fs.lstatSync(absoluteInput).isFile()
  || fs.lstatSync(absoluteInput).isSymbolicLink()) {
  throw new Error('原始导出文件不存在、不是普通文件或为符号链接');
}
if (!fs.existsSync(absoluteScreenshot) || !fs.lstatSync(absoluteScreenshot).isFile()
  || fs.lstatSync(absoluteScreenshot).isSymbolicLink()) {
  throw new Error('版本截图不存在、不是普通文件或为符号链接');
}
if (!inspectVersionEvidenceFile(absoluteScreenshot).ok) {
  throw new Error('版本截图必须是扩展名与文件头一致的 PNG、JPEG 或 PDF');
}
const sourceBuffer = fs.readFileSync(absoluteInput);
const rows = inputRows(sourceBuffer, path.extname(absoluteInput).toLowerCase());
const byCode = new Map();
const rejected = [];
let sourceRowCount = 0;
let duplicateCount = 0;
let rawRowCount = 0;
let skippedInactiveCount = 0;
let skippedSummaryCount = 0;

rows.forEach((row, index) => {
  const code = valueFor(row, HEADER_ALIASES.code) || text(row.code);
  const name = valueFor(row, HEADER_ALIASES.name) || text(row.name);
  if (!code && !name) return;
  rawRowCount += 1;
  const status = valueFor(row, HEADER_ALIASES.status);
  const summary = valueFor(row, HEADER_ALIASES.summary);
  if (status && !['Y', '是', '有效', '启用'].includes(status)) {
    skippedInactiveCount += 1;
    return;
  }
  if (summary && !['N', '否'].includes(summary)) {
    skippedSummaryCount += 1;
    return;
  }
  sourceRowCount += 1;
  if (!/^\d{19}$/.test(code) || !name) {
    rejected.push({ row: index + 2, code, name, reason: !/^\d{19}$/.test(code) ? '编码不是19位数字' : '名称为空' });
    return;
  }
  const item = {
    code,
    name,
    shortName: valueFor(row, HEADER_ALIASES.shortName) || text(row.shortName),
    description: valueFor(row, HEADER_ALIASES.description) || text(row.description),
    taxRate: valueFor(row, HEADER_ALIASES.taxRate) || text(row.taxRate)
  };
  if (byCode.has(code) && JSON.stringify(byCode.get(code)) !== JSON.stringify(item)) {
    throw new Error(`编码 ${code} 存在内容不一致的重复记录`);
  }
  if (byCode.has(code)) duplicateCount += 1;
  byCode.set(code, item);
});

if (rejected.length) {
  const detail = rejected.slice(0, 10).map((item) => `第${item.row}行：${item.reason}`).join('；');
  throw new Error(`税收分类目录存在 ${rejected.length} 条无效数据，未生成产物。${detail}`);
}
if (!byCode.size) throw new Error('未读取到有效的19位税收分类编码，请检查导出文件表头');
if (byCode.size <= 1000) throw new Error('正式税收分类目录至少需要 1001 条唯一编码，未生成产物');

const evidenceRoot = path.dirname(absoluteManifest);
if (!fs.existsSync(evidenceRoot) || !fs.statSync(evidenceRoot).isDirectory()
  || isInside(repositoryRoot, fs.realpathSync(evidenceRoot))) {
  throw new Error('证据清单目录必须是已存在的仓库外受控目录');
}
function evidenceRelative(file, label) {
  const relative = path.relative(evidenceRoot, path.resolve(file));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label}必须位于证据清单所在受控目录内`);
  }
  return relative.replace(/\\/g, '/');
}
const sourceRelative = evidenceRelative(absoluteInput, '原始导出文件');
const screenshotRelative = evidenceRelative(absoluteScreenshot, '版本截图');
const catalogRelative = evidenceRelative(absoluteOutput, '候选目录');
if (absoluteOutput === absoluteManifest) throw new Error('候选目录和证据清单不能使用同一路径');
if (fs.existsSync(absoluteOutput) || fs.existsSync(absoluteManifest)) {
  throw new Error('候选目录或证据清单已存在，请使用新的受控版本目录，禁止覆盖历史证据');
}
const items = Array.from(byCode.values()).sort((left, right) => left.code.localeCompare(right.code));
const sourceSha256 = crypto.createHash('sha256').update(sourceBuffer).digest('hex');
const payload = {
  metadata: {
    version,
    sourceType,
    sourceUrl,
    sourceSheet: sheetName,
    sourceFile: path.basename(absoluteInput),
    sourceSha256,
    catalogSha256: crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex'),
    importedAt: new Date().toISOString(),
    exportedAt: new Date(exportedAtMs).toISOString(),
    itemCount: byCode.size,
    rawRowCount,
    sourceRowCount,
    acceptedCount: byCode.size,
    rejectedCount: 0,
    duplicateCount,
    skippedInactiveCount,
    skippedSummaryCount
  },
  items,
  rejected: []
};
const catalogContent = `${JSON.stringify(payload, null, 2)}\n`;
const manifestPayload = {
  manifestVersion: 1,
  catalogVersion: version,
  sourceType,
  sourceUrl,
  exportedAt: new Date(exportedAtMs).toISOString(),
  operator,
  sourceSha256,
  catalogSha256: payload.metadata.catalogSha256,
  files: {
    source: { path: sourceRelative, sha256: sourceSha256 },
    versionScreenshot: {
      path: screenshotRelative,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(absoluteScreenshot)).digest('hex')
    },
    catalog: {
      path: catalogRelative,
      sha256: crypto.createHash('sha256').update(catalogContent).digest('hex')
    }
  }
};
const manifestContent = `${JSON.stringify(manifestPayload, null, 2)}\n`;
fs.mkdirSync(path.dirname(absoluteOutput), { recursive: true });
fs.mkdirSync(path.dirname(absoluteManifest), { recursive: true });
const suffix = `.tmp-${process.pid}-${Date.now()}`;
const catalogTemp = `${absoluteOutput}${suffix}`;
const manifestTemp = `${absoluteManifest}${suffix}`;
try {
  fs.writeFileSync(catalogTemp, catalogContent, { encoding: 'utf8', flag: 'wx' });
  fs.writeFileSync(manifestTemp, manifestContent, { encoding: 'utf8', flag: 'wx' });
  fs.renameSync(catalogTemp, absoluteOutput);
  fs.renameSync(manifestTemp, absoluteManifest);
} catch (error) {
  fs.rmSync(catalogTemp, { force: true });
  fs.rmSync(manifestTemp, { force: true });
  if (fs.existsSync(absoluteOutput) && !fs.existsSync(absoluteManifest)) fs.rmSync(absoluteOutput, { force: true });
  throw error;
}
console.log(JSON.stringify({ outputFile: absoluteOutput, evidenceManifest: absoluteManifest, ...payload.metadata }, null, 2));
