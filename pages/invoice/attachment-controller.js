const attachmentService = require('../../services/attachment-service');
const invoiceRequestService = require('../../services/invoice-request-service');

const MAX_ATTACHMENTS = 10;
const ATTACHMENT_MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xml: 'application/xml',
  ofd: 'application/ofd',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav'
};
const SUPPORTED_ATTACHMENT_TEXT = '支持 Excel/CSV/TSV、Word、PDF、图片、音频、TXT、XML、OFD';

function inferMimeType(fileName, fileType) {
  if (fileType === 'image') return 'image/jpeg';
  if (fileType === 'audio') return 'audio/mpeg';
  const extension = String(fileName || '').split('.').pop().toLowerCase();
  return ATTACHMENT_MIME_BY_EXT[extension] || '';
}

function readFileBase64(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath,
      encoding: 'base64',
      success: (result) => resolve(result.data),
      fail: (error) => reject(new Error(error.errMsg || '读取文件失败'))
    });
  });
}

const attachmentMethods = {
  startVoiceNote() {
    if (!wx.getRecorderManager) {
      wx.showToast({ title: '当前微信版本不支持录音', icon: 'none' });
      return;
    }
    const recorder = wx.getRecorderManager();
    if (this.data.voiceRecording) {
      recorder.stop();
      return;
    }
    recorder.onStop((result) => {
      this.setData({ voiceRecording: false });
      if (!result.tempFilePath) return;
      this.uploadSelectedAttachments([{
        path: result.tempFilePath,
        name: `语音备注-${Date.now()}.mp3`,
        type: 'audio',
        note: '客户语音备注'
      }]);
    });
    recorder.onError(() => {
      this.setData({ voiceRecording: false });
      wx.showToast({ title: '录音失败', icon: 'none' });
    });
    this.setData({ voiceRecording: true });
    recorder.start({ duration: 60000, format: 'mp3' });
    wx.showToast({ title: '开始录音，再点一次停止', icon: 'none' });
  },

  chooseAttachment() {
    if (this.data.attachmentUploading) {
      wx.showToast({ title: '资料上传中', icon: 'none' });
      return;
    }
    const remaining = MAX_ATTACHMENTS - this.data.attachments.length;
    if (remaining <= 0) {
      wx.showToast({ title: `最多上传 ${MAX_ATTACHMENTS} 个附件`, icon: 'none' });
      return;
    }
    if (wx.chooseMessageFile) {
      wx.chooseMessageFile({
        count: Math.min(remaining, 5),
        type: 'all',
        success: (result) => this.uploadSelectedAttachments(result.tempFiles || []),
        fail: (error) => {
          if (String(error.errMsg || '').includes('cancel')) return;
          wx.showToast({ title: '选择附件失败', icon: 'none' });
        }
      });
      return;
    }
    wx.chooseImage({
      count: Math.min(remaining, 5),
      success: (result) => {
        const files = (result.tempFilePaths || []).map((filePath, index) => ({
          path: filePath,
          name: `交易资料-${Date.now()}-${index + 1}.jpg`,
          type: 'image'
        }));
        this.uploadSelectedAttachments(files);
      }
    });
  },

  async uploadSelectedAttachments(files) {
    if (!files.length) return;
    this.setData({ attachmentUploading: true });
    wx.showLoading({ title: '上传资料中' });
    const uploaded = [];
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const filePath = file.path || file.tempFilePath;
        const fileName = file.name || `交易资料-${Date.now()}-${index + 1}.jpg`;
        const mimeType = inferMimeType(fileName, file.type);
        if (!mimeType) {
          wx.showToast({ title: SUPPORTED_ATTACHMENT_TEXT, icon: 'none' });
          continue;
        }
        const contentBase64 = await readFileBase64(filePath);
        const result = await attachmentService.uploadAttachment({
          fileName,
          mimeType,
          contentBase64,
          source: 'client-material',
          note: file.note || (file.type === 'audio' ? '客户语音备注' : '客户上传的交易资料')
        });
        uploaded.push(result.attachment);
      }
      if (uploaded.length) {
        this.setData({
          attachments: this.data.attachments.concat(uploaded).slice(0, MAX_ATTACHMENTS)
        });
        const boundToRequest = await this.bindUploadedAttachmentsToCurrentRequest(uploaded);
        if (!boundToRequest) {
          wx.showToast({ title: `已上传 ${uploaded.length} 个资料`, icon: 'success' });
        }
      }
    } catch (error) {
      wx.showModal({
        title: '资料上传失败',
        content: error.message || '请稍后重试',
        showCancel: false
      });
    } finally {
      wx.hideLoading();
      this.setData({ attachmentUploading: false });
    }
  },

  async bindUploadedAttachmentsToCurrentRequest(uploaded) {
    const requestDetail = this.data.requestDetailVisible ? this.data.requestDetail : null;
    if (!requestDetail || !requestDetail.id || !uploaded.length) return false;
    const canResubmit = ['rejected', 'needs_customer_info', 'issue_failed'].includes(requestDetail.status);
    if (!canResubmit) return false;
    const attachmentIds = uploaded.map((item) => item.id);
    try {
      const result = await invoiceRequestService.resubmitInvoiceRequest(requestDetail.id, { attachmentIds });
      const request = this.decorateClientRequest(result.request);
      this.setData({
        requestDetail: request,
        lastInvoiceRequest: request,
        recentInvoiceRequests: this.data.recentInvoiceRequests.map((item) => (
          item.id === request.id ? request : item
        ))
      }, () => this.refreshRequestTimeline());
      wx.showToast({ title: '资料已补充并重新提交', icon: 'success' });
      return true;
    } catch (error) {
      try {
        const result = await invoiceRequestService.supplementInvoiceRequest(requestDetail.id, { attachmentIds });
        this.setData({ requestDetail: this.decorateClientRequest(result.request) }, () => this.refreshRequestTimeline());
      } catch (_) {
        // Keep the original, more actionable resubmit error for the user.
      }
      wx.showModal({
        title: '补资料未完成',
        content: error.message || '资料已上传，但申请仍有必填信息未补齐，请按开票员说明继续补充。',
        showCancel: false
      });
      return true;
    }
  },

  removeAttachment(event) {
    const attachmentId = event.currentTarget.dataset.id;
    this.setData({
      attachments: this.data.attachments.filter((item) => item.id !== attachmentId)
    });
  }
};

module.exports = {
  MAX_ATTACHMENTS,
  attachmentMethods
};
