'use strict';

const { readStoredFile } = require('./sample-only-attachment-service');

async function sendAttachment(response, attachment) {
  const fileName = encodeURIComponent(attachment.fileName || 'attachment');
  const buffer = await readStoredFile(attachment);
  response.writeHead(200, {
    'Content-Type': attachment.mimeType || 'application/octet-stream',
    'Content-Length': buffer.length,
    'Content-Disposition': `attachment; filename*=UTF-8''${fileName}`,
    'Cache-Control': 'private, no-store'
  });
  response.end(buffer);
}

module.exports = { sendAttachment };
