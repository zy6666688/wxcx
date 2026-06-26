const request = require('./request');

function getNotificationState() {
  return request({
    path: '/v1/notifications',
    method: 'GET'
  });
}

function recordSubscriptionIntent(payload) {
  return request({
    path: '/v1/notifications/subscription-intents',
    method: 'POST',
    data: payload
  });
}

module.exports = {
  getNotificationState,
  recordSubscriptionIntent
};
