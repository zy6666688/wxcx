const messageService = require('../../services/message-service');

const messageCenterMethods = {
  async loadMessages(silent = false) {
    try {
      const result = await messageService.listMessages();
      const previousUnread = this.data.unreadMessageCount;
      this.setData({
        messages: result.messages || [],
        unreadMessageCount: Number(result.unreadCount || 0)
      });
      if (
        silent
        && this._messageLoaded
        && Number(result.unreadCount || 0) > previousUnread
      ) {
        wx.showToast({ title: '收到开票端新消息', icon: 'none' });
      }
      this._messageLoaded = true;
    } catch (error) {
      if (!silent && error.code === 'BACKEND_UNAVAILABLE') {
        this.setData({
          backendConnected: false,
          backendError: error.message
        });
      }
    }
  },

  startMessagePolling() {
    this.stopMessagePolling();
    this._messagePollTimer = setInterval(() => {
      if (this.data.backendConnected) {
        Promise.all([
          this.loadMessages(true),
          this.loadLatestInvoiceRequest()
        ]).catch(() => {});
      }
    }, 15000);
  },

  stopMessagePolling() {
    if (this._messagePollTimer) {
      clearInterval(this._messagePollTimer);
      this._messagePollTimer = null;
    }
  },

  openMessageCenter() {
    this.setData({ messageCenterVisible: true });
    this.loadMessages(true);
  },

  closeMessageCenter() {
    this.setData({ messageCenterVisible: false });
  },

  async readMessage(event) {
    const messageId = event.currentTarget.dataset.id;
    const message = this.data.messages.find((item) => item.id === messageId);
    if (!message) return;
    try {
      if (!message.readAt) {
        await messageService.markRead(messageId);
        await this.loadMessages(true);
      }
      if (message.requestId) {
        this.setData({ messageCenterVisible: false });
        await this.openRequestDetail({
          currentTarget: {
            dataset: { requestId: message.requestId }
          }
        });
      }
    } catch (error) {
      wx.showToast({ title: error.message || '消息确认失败', icon: 'none' });
    }
  },

  async markAllMessagesRead() {
    if (!this.data.unreadMessageCount) return;
    try {
      await messageService.markAllRead();
      await this.loadMessages(true);
    } catch (error) {
      wx.showToast({ title: error.message || '操作失败', icon: 'none' });
    }
  }
};

module.exports = {
  messageCenterMethods
};
