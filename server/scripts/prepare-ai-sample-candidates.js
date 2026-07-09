'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { expectedCapabilities, expectedTemplateVariants } = require('../src/sample-template-service');
const { buildInvoiceSchema } = require('../../utils/invoice-schema');

function args() {
  return Object.fromEntries(process.argv.slice(2).map((value) => {
    const [key, ...rest] = value.replace(/^--/, '').split('=');
    return [key, rest.join('=')];
  }));
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function pngSize(file) {
  const value = fs.readFileSync(file);
  if (value.length < 24 || value.subarray(1, 4).toString('ascii') !== 'PNG') throw new Error(`${file} 不是 PNG`);
  return { width: value.readUInt32BE(16), height: value.readUInt32BE(20) };
}

function familyFor(imagePath) {
  const name = path.basename(imagePath).toLowerCase();
  if (name.includes('taxi')) return 'taxi';
  if (name.includes('rail')) return 'rail';
  if (name.includes('air')) return 'air';
  if (name.includes('roll')) return 'roll';
  if (name.includes('toll')) return 'toll';
  if (name.includes('vehicle')) return 'vehicle';
  if (name.includes('paper')) return 'paper';
  if (name.includes('electronic')) return 'electronic';
  return 'digital';
}

function dataUrl(file) {
  return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
}

async function screenshot(page, html, output, viewport) {
  await page.setViewportSize(viewport);
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: output, fullPage: true });
}

async function main() {
  const options = args();
  const basesDir = path.resolve(options['bases-dir'] || '');
  const outputDir = path.resolve(options['output-dir'] || '');
  if (!options['bases-dir'] || !options['output-dir']) throw new Error('需要 --bases-dir 和 --output-dir');
  if (!fs.statSync(basesDir).isDirectory()) throw new Error('bases-dir 不存在');
  const variantsDir = path.join(outputDir, 'variants');
  const coordinatesDir = path.join(outputDir, 'coordinate-candidates');
  const overlaysDir = path.join(outputDir, 'coordinate-overlays');
  if (fs.existsSync(variantsDir)) throw new Error('variants 已存在，拒绝覆盖');
  fs.mkdirSync(variantsDir, { recursive: true });
  fs.mkdirSync(coordinatesDir, { recursive: true });
  fs.mkdirSync(overlaysDir, { recursive: true });

  const expectedVariants = expectedTemplateVariants();
  const grouped = new Map();
  expectedVariants.forEach((entry) => {
    const list = grouped.get(entry.template.imagePath) || [];
    list.push(entry);
    grouped.set(entry.template.imagePath, list);
  });
  if (grouped.size !== 33 || expectedVariants.length !== 36) throw new Error('运行时不再是 33 张底图/36 个变体');

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const assets = [];
  let coordinateCount = 0;
  try {
    for (const [expectedPath, variants] of grouped) {
      const family = familyFor(expectedPath);
      const baseFile = path.join(basesDir, `${family}.png`);
      const size = pngSize(baseFile);
      const output = path.join(variantsDir, path.basename(expectedPath));
      const title = variants.map((item) => item.variantKey).join(' / ');
      await screenshot(page, `<!doctype html><meta charset="utf-8"><style>
        *{box-sizing:border-box}html,body{margin:0;background:#fff;font-family:"Microsoft YaHei",sans-serif}
        .sheet{position:relative;width:${size.width}px;height:${size.height}px;overflow:hidden;border:8px solid #f59e0b}
        img{width:100%;height:100%;object-fit:fill;display:block}
        .tag{position:absolute;left:0;right:0;bottom:0;padding:10px 18px;background:rgba(127,29,29,.92);color:#fff;font-size:${Math.max(18, Math.round(size.width / 55))}px;font-weight:700;letter-spacing:.04em}
      </style><div class="sheet"><img src="${dataUrl(baseFile)}"><div class="tag">AI候选 · ${title} · 仅供UAT · 不可作为官方样票证据</div></div>`, output, size);
      assets.push({
        expectedOfficialPath: expectedPath,
        candidateFile: `variants/${path.basename(output)}`,
        candidateSha256: sha256(output),
        sourceFamily: family,
        sourceBaseSha256: sha256(baseFile),
        variantKeys: variants.map((item) => item.variantKey),
        pageSizeMm: variants[0].template.page,
        pixelSize: pngSize(output),
        status: 'unsigned_ai_candidate'
      });
    }

    const coordinateCandidates = [];
    for (const [index, variant] of expectedVariants.entries()) {
      const candidateImage = path.join(variantsDir, path.basename(variant.template.imagePath));
      const size = pngSize(candidateImage);
      const pageMm = variant.template.page;
      const coordinates = (variant.template.fields || []).map((field, fieldIndex) => {
        const pixelRect = {
          x: Number((Number(field.x) / Number(pageMm.width) * size.width).toFixed(3)),
          y: Number((Number(field.y) / Number(pageMm.height) * size.height).toFixed(3)),
          width: Number((Number(field.w) / Number(pageMm.width) * size.width).toFixed(3)),
          height: Number((Number(field.h) / Number(pageMm.height) * size.height).toFixed(3))
        };
        return {
          id: `F${String(fieldIndex + 1).padStart(3, '0')}`,
          fieldPath: field.fieldPath,
          label: field.label || field.fieldPath,
          pixelRect,
          millimeterRect: { x: field.x, y: field.y, width: field.w, height: field.h },
          source: 'runtime_projection_candidate'
        };
      });
      coordinateCount += coordinates.length;
      const key = `${String(index + 1).padStart(2, '0')}-${crypto.createHash('sha256').update(`${variant.templateKey}:${variant.variantKey}`).digest('hex').slice(0, 12)}`;
      const coordinateFile = path.join(coordinatesDir, `${key}.json`);
      fs.writeFileSync(coordinateFile, `${JSON.stringify({
        artifactKind: 'sample_coordinate_projection_candidate',
        candidateVersion: 1,
        status: 'unsigned',
        prohibitedForOfficialEvidence: true,
        templateKey: variant.templateKey,
        variantKey: variant.variantKey,
        coverage: variant.coverage,
        normalizedCandidatePng: `../variants/${path.basename(candidateImage)}`,
        normalizedCandidatePngSha256: sha256(candidateImage),
        pageSizeMm: pageMm,
        pixelSize: size,
        coordinateUnit: 'mm',
        measurementMethod: 'runtime_coordinate_projection_for_uat_only',
        coordinates
      }, null, 2)}\n`);

      const boxes = coordinates.map((item) => `<i title="${item.fieldPath}" style="left:${item.pixelRect.x}px;top:${item.pixelRect.y}px;width:${item.pixelRect.width}px;height:${item.pixelRect.height}px"><b>${item.id}</b></i>`).join('');
      await screenshot(page, `<!doctype html><meta charset="utf-8"><style>
        *{box-sizing:border-box}html,body{margin:0;background:#fff}.sheet{position:relative;width:${size.width}px;height:${size.height}px;overflow:hidden}img{width:100%;height:100%;display:block}
        i{position:absolute;border:2px solid #ef4444;background:#ef444422}b{position:absolute;left:0;top:-18px;background:#991b1b;color:#fff;font:12px sans-serif;padding:1px 3px}
      </style><div class="sheet"><img src="${dataUrl(candidateImage)}">${boxes}</div>`, path.join(overlaysDir, `${key}.png`), size);
      coordinateCandidates.push({
        templateKey: variant.templateKey,
        variantKey: variant.variantKey,
        coordinateFile: `coordinate-candidates/${key}.json`,
        coordinateSha256: sha256(coordinateFile),
        overlayFile: `coordinate-overlays/${key}.png`,
        overlaySha256: sha256(path.join(overlaysDir, `${key}.png`)),
        coordinateCount: coordinates.length,
        status: 'unsigned_runtime_projection'
      });
    }
    if (coordinateCount !== 742) throw new Error(`运行时坐标实例应为 742，实际 ${coordinateCount}`);

    const capabilities = expectedCapabilities().map((capability) => {
      const variants = expectedVariants.filter((item) => item.coverage.invoiceType === capability.coverage.invoiceType
        && item.coverage.businessScenario === capability.coverage.businessScenario);
      const fields = new Map();
      variants.flatMap((item) => item.template.fields || []).forEach((field) => fields.set(field.fieldPath, {
        fieldPath: field.fieldPath,
        officialTarget: field.label || field.fieldPath,
        requirement: 'required',
        disposition: 'printed',
        coordinateFieldPath: field.fieldPath,
        reviewStatus: 'tax_owner_confirmation_required'
      }));
      (buildInvoiceSchema(capability.coverage).fields || []).forEach((field) => {
        if (fields.has(field.fieldPath)) return;
        const variantSelector = field.sampleVisibility === 'variant_selector';
        const workflowOnly = field.sampleVisibility === 'workflow_only';
        fields.set(field.fieldPath, {
          fieldPath: field.fieldPath,
          officialTarget: field.label || field.fieldPath,
          requirement: workflowOnly ? 'hidden' : (variantSelector ? 'required_for_variant' : (field.requiredLevel === 'blocking' ? 'required' : 'conditional')),
          disposition: workflowOnly ? 'workflow_only' : (variantSelector ? 'variant_selector' : 'remark'),
          coordinateFieldPath: workflowOnly || variantSelector ? '' : 'form.remark',
          reviewStatus: 'tax_owner_confirmation_required'
        });
      });
      const taxi = capability.coverage.invoiceType === '出租车发票';
      const captureOnly = ['火车票', '航空运输电子客票行程单', '出租车发票'].includes(capability.coverage.invoiceType);
      return {
        coverageKey: capability.coverageKey,
        coverage: capability.coverage,
        templateVariants: capability.templateVariants,
        officialInvoiceType: capability.coverage.invoiceType,
        sourcePage: 1,
        pageSizeMm: variants[0].template.page,
        applicableRegions: taxi ? ['CN-32'] : ['CN'],
        selectionCondition: capability.templateVariants.length > 1 ? '由服务端按业务字段选择变体' : (taxi ? 'seller.regionKey=CN-32' : '固定变体'),
        forbiddenFieldPaths: [],
        scenarioFieldConclusion: captureOnly ? 'capture_only' : 'dedicated_fields',
        fields: [...fields.values()]
      };
    });
    if (capabilities.length !== 35) throw new Error('字段合同草案不是 35 行');

    const crosswalk = {
      artifactKind: 'sample_field_crosswalk_draft',
      draftVersion: 1,
      status: 'unsigned',
      generatedAt: new Date().toISOString(),
      generatedFrom: 'runtime_template_and_schema_candidate',
      warning: '仅供税务负责人审阅；未签字，不得作为 official_signed 证据',
      capabilities
    };
    fs.writeFileSync(path.join(outputDir, 'field-crosswalk.draft.json'), `${JSON.stringify(crosswalk, null, 2)}\n`);

    const inventory = {
      artifactKind: 'sample_ai_candidate_inventory',
      candidateVersion: 1,
      status: 'unsigned',
      generatedAt: new Date().toISOString(),
      warning: 'AI候选资产仅供UAT和坐标演练；不得复制到 official/ 或用于生产放行',
      capabilityCount: capabilities.length,
      templateVariantCount: expectedVariants.length,
      uniqueCandidateAssetCount: assets.length,
      coordinateCandidateFileCount: coordinateCandidates.length,
      coordinateCandidateCount: coordinateCount,
      coordinateCandidates,
      assets
    };
    fs.writeFileSync(path.join(outputDir, 'candidate-inventory.json'), `${JSON.stringify(inventory, null, 2)}\n`);

    const cards = assets.map((asset) => `<article><img src="${dataUrl(path.join(outputDir, asset.candidateFile))}"><h3>${path.basename(asset.candidateFile)}</h3><p>${asset.variantKeys.join(' / ')}</p><code>${asset.candidateSha256.slice(0, 16)}…</code></article>`).join('');
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;padding:28px;background:#f4f6f8;color:#172033;font-family:"Microsoft YaHei",sans-serif}
      header{margin-bottom:22px}h1{margin:0 0 8px;font-size:34px}header p{margin:0;color:#a61b1b;font-weight:700}
      main{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}article{background:#fff;border:1px solid #d8dee9;border-radius:10px;padding:12px;box-shadow:0 3px 12px #0001}
      article img{width:100%;height:210px;object-fit:contain;background:#eef2f7;border:1px solid #e3e8ef}h3{font-size:17px;margin:10px 0 5px}p{font-size:13px;margin:0 0 6px;color:#586174}code{font-size:12px;color:#7a3d00}
    </style><header><h1>33张AI样票候选底图</h1><p>仅供UAT与坐标演练 · 不是官方票样 · 不可用于生产放行</p></header><main>${cards}</main>`, { waitUntil: 'load' });
    await page.screenshot({ path: path.join(outputDir, 'contact-sheet.png'), fullPage: true });
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify({ ok: true, outputDir, candidateAssets: assets.length, templateVariants: expectedVariants.length, coordinateCandidates: coordinateCount, fieldContracts: 35 }, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
