const request = require('./request');

function uploadAttachment(payload) {
  return request({
    path: '/v1/attachments',
    method: 'POST',
    timeout: 60000,
    data: payload
  });
}

function listAttachments(requestId) {
  const query = requestId ? `?requestId=${encodeURIComponent(requestId)}` : '';
  return request({
    path: `/v1/attachments${query}`,
    method: 'GET'
  });
}

module.exports = {
  listAttachments,
  uploadAttachment
};
