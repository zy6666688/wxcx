const request = require('./request');

function listMessages(limit = 50) {
  return request({
    path: `/v1/messages?limit=${encodeURIComponent(limit)}`,
    method: 'GET'
  });
}

function markRead(messageId) {
  return request({
    path: `/v1/messages/${encodeURIComponent(messageId)}/read`,
    method: 'PATCH',
    data: {}
  });
}

function markAllRead() {
  return request({
    path: '/v1/messages/read-all',
    method: 'POST',
    data: {}
  });
}

module.exports = {
  listMessages,
  markAllRead,
  markRead
};
