const config = require('./config');
const { normalizeCompany } = require('./company-repository');

const DEMO_LICENSE = {
  name: '苏州艾赛思安全科技有限公司',
  taxNumber: '91320506MA25XU8P2U',
  address: '苏州市吴中区示范路18号'
};

async function recognizeDemo() {
  return {
    company: normalizeCompany(DEMO_LICENSE, 'ocr-demo'),
    confidence: 0.98,
    provider: 'demo'
  };
}

async function recognizeRemote(imageBase64, mimeType) {
  if (!config.ocrEndpoint || !config.ocrApiKey) {
    throw new Error('OCR 服务凭证未配置');
  }
  const response = await fetch(config.ocrEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.ocrApiKey}`
    },
    body: JSON.stringify({ imageBase64, mimeType }),
    signal: AbortSignal.timeout(config.ocrTimeoutMs)
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.message || `OCR 请求失败（${response.status}）`);
  }
  const source = data.company || data.data || data;
  return {
    company: normalizeCompany(source, 'ocr'),
    confidence: Number(data.confidence || 0),
    provider: 'remote'
  };
}

function recognizeLicense(imageBase64, mimeType) {
  return config.ocrProvider === 'remote'
    ? recognizeRemote(imageBase64, mimeType)
    : recognizeDemo();
}

module.exports = {
  recognizeLicense
};
