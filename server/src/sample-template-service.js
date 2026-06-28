const fs = require('node:fs');
const path = require('node:path');
const { getAllTypes } = require('../../utils/invoice-types-config');
const {
  buildInvoiceSchema,
  isInvoiceSchemaFieldPath,
  isTemplateOnlyFieldPath
} = require('../../utils/invoice-schema');
const {
  getSampleTemplate,
  listSampleTemplateReport,
  listSampleTemplateIssues
} = require('../../utils/invoice-sample-template-config');

const projectRoot = path.resolve(__dirname, '..', '..');
const assetRoot = path.join(projectRoot, 'server', 'public');

function assetExists(imagePath) {
  const relative = String(imagePath || '').replace(/^\//, '');
  return fs.existsSync(path.join(assetRoot, relative));
}

function samplePreview(type) {
  return {
    invoiceType: type.key,
    layoutTemplate: type.group,
    buyer: { companyName: '测试购买方', taxNumber: '913200000000000000' },
    seller: { companyName: '测试销售方', taxNumber: '913200000000000001' },
    items: [
      { name: '服务费A', specification: '', unit: '项', quantity: '1', unitPrice: '100.00', amount: '100.00', taxAmount: '6.00' },
      { name: '服务费B', specification: '', unit: '项', quantity: '2', unitPrice: '50.00', amount: '100.00', taxAmount: '6.00' }
    ],
    special: {},
    transport: {},
    scenarioFields: {}
  };
}

function collectSampleTemplateStatus() {
  const issues = listSampleTemplateIssues();
  const templates = listSampleTemplateReport().map((template) => ({
    ...template,
    assetExists: assetExists(template.imagePath),
    warning: assetExists(template.imagePath) ? '' : '底图缺失，将回退 WXML 样票'
  }));
  const types = getAllTypes().map((type) => {
    const preview = samplePreview(type);
    const template = getSampleTemplate(preview);
    const schema = buildInvoiceSchema({
      invoiceType: type.key,
      businessScenario: preview.businessScenario || 'normal'
    });
    const schemaPaths = new Set((schema.fields || []).map((field) => field.fieldPath));
    const templatePaths = new Set((template.fields || []).map((field) => field.fieldPath));
    const unaligned = [...templatePaths].filter((fieldPath) => (
      !isInvoiceSchemaFieldPath([...schemaPaths], fieldPath)
      && !isTemplateOnlyFieldPath(fieldPath)
    ));
    return {
      invoiceType: type.key,
      templateKey: template.key,
      imagePath: template.imagePath,
      assetExists: assetExists(template.imagePath),
      fieldCount: template.fields.length,
      templateFields: template.fields.map(({ fieldPath, label, x, y, w, h, inputType }) => ({
        fieldPath,
        label,
        x,
        y,
        w,
        h,
        inputType
      })),
      unalignedFields: unaligned
    };
  });
  return {
    ok: issues.length === 0
      && templates.every((template) => template.assetExists)
      && types.every((type) => type.unalignedFields.length === 0),
    generatedAt: new Date().toISOString(),
    issues,
    templates,
    types
  };
}

module.exports = {
  collectSampleTemplateStatus
};
