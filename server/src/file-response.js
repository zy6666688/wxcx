const { sendBuffer, sendJson } = require('./http-utils');
const {
  isPreviewableInvoiceFile,
  readStoredFile
} = require('./attachment-service');

function sendAttachment(response, attachment) {
  const dispositionName = encodeURIComponent(attachment.fileName || attachment.originalName || 'attachment');
  response.writeHead(200, {
    'Content-Type': attachment.mimeType || 'application/octet-stream',
    'Content-Length': attachment.size,
    'Content-Disposition': `attachment; filename*=UTF-8''${dispositionName}`,
    'Access-Control-Allow-Origin': '*'
  });
  return readStoredFile(attachment).then((buffer) => {
    response.end(buffer);
  });
}

async function sendInvoiceFilePreview(response, file) {
  if (!isPreviewableInvoiceFile(file)) {
    sendJson(response, 200, {
      preview: {
        available: false,
        reason: 'PREVIEW_UNSUPPORTED',
        file: {
          id: file.id,
          role: file.role,
          fileName: file.originalName,
          mimeType: file.mimeType,
          size: file.size,
          sha256: file.sha256,
          downloadUrl: `/v1/invoice-files/${encodeURIComponent(file.id)}/download`
        }
      }
    });
    return;
  }
  const buffer = await readStoredFile(file);
  sendBuffer(response, 200, buffer, {
    'Content-Type': file.mimeType || 'application/octet-stream',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.originalName || 'invoice-file')}`
  });
}

module.exports = {
  sendAttachment,
  sendInvoiceFilePreview
};
