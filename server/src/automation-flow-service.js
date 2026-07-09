const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');

const REQUIRED_FIELD_KEYS = [
  'buyer.companyName',
  'buyer.taxNumber',
  'seller.companyName',
  'seller.taxNumber',
  'totals.amountWithTax'
];

function flowPath(region = config.automationDefaultRegion) {
  return process.env.TAX_FLOW_FILE
    || path.join(__dirname, '..', 'automation', 'regions', `${region || 'jiangsu-suzhou'}.flow.json`);
}

async function getAutomationFlow(region = config.automationDefaultRegion) {
  const file = flowPath(region);
  const flow = JSON.parse(await fs.readFile(file, 'utf8'));
  return { flow, file };
}

function hasTarget(target = {}) {
  return Boolean(target.label || target.placeholder || target.selector || target.xpath || target.coordinate || target.ocrAnchor);
}

function validateCoordinate(fieldKey, coordinate, issues) {
  if (!coordinate) return;
  if (!Number.isFinite(Number(coordinate.x)) || !Number.isFinite(Number(coordinate.y))) {
    issues.push({ code: 'FLOW_COORDINATE_INVALID', fieldKey, message: `${fieldKey} 坐标缺少 x/y` });
  }
  if (!coordinate.viewportWidth || !coordinate.viewportHeight) {
    issues.push({ code: 'FLOW_COORDINATE_VIEWPORT_MISSING', fieldKey, message: `${fieldKey} 坐标缺少 viewportWidth/viewportHeight` });
  }
}

function validateAutomationFlow(flow = {}) {
  const issues = [];
  if (!flow.region) issues.push({ code: 'FLOW_REGION_MISSING', message: 'flow.region 缺失' });
  if (!flow.version) issues.push({ code: 'FLOW_VERSION_MISSING', message: 'flow.version 缺失' });
  if (!Array.isArray(flow.steps) || !flow.steps.length) {
    issues.push({ code: 'FLOW_STEPS_MISSING', message: 'flow.steps 缺失' });
  }
  ['loginSuccessSelector', 'enterpriseTaxNumberSelector', 'invoicePageReadySelector'].forEach((key) => {
    if (!flow[key]) issues.push({ code: 'FLOW_AUTH_SELECTOR_MISSING', fieldKey: key, message: `${key} 缺失` });
  });
  if (flow.region === 'jiangsu-suzhou-red-letter') {
    ['redConfirmationPageSelector', 'redConfirmationSubmitSelector', 'redConfirmationNumberSelector', 'counterpartyStatusSelector']
      .forEach((key) => {
        if (!flow[key]) issues.push({ code: 'FLOW_RED_SELECTOR_MISSING', fieldKey: key, message: `${key} 缺失` });
      });
  }
  const targets = flow.fieldTargets || {};
  REQUIRED_FIELD_KEYS.forEach((fieldKey) => {
    if (!hasTarget(targets[fieldKey])) {
      issues.push({ code: 'FLOW_REQUIRED_TARGET_MISSING', fieldKey, message: `${fieldKey} 缺少定位目标` });
    }
  });
  Object.entries(targets).forEach(([fieldKey, target]) => {
    validateCoordinate(fieldKey, target && target.coordinate, issues);
    if (target && target.coordinate && !target.ocrAnchor && !target.label && !target.selector && !target.xpath) {
      issues.push({ code: 'FLOW_COORDINATE_ONLY', fieldKey, message: `${fieldKey} 只有坐标兜底，建议补 label/selector/OCR 锚点` });
    }
  });
  (flow.assertions || []).forEach((assertion, index) => {
    if (!assertion.type || !assertion.expect) {
      issues.push({ code: 'FLOW_ASSERTION_INVALID', message: `assertions[${index}] 缺少 type/expect` });
    }
  });
  return { ok: issues.filter((issue) => issue.code !== 'FLOW_COORDINATE_ONLY').length === 0, issues };
}

async function validateAutomationFlowByRegion(region = config.automationDefaultRegion) {
  const { flow, file } = await getAutomationFlow(region);
  return { file, flow, validation: validateAutomationFlow(flow) };
}

module.exports = {
  getAutomationFlow,
  validateAutomationFlow,
  validateAutomationFlowByRegion
};
