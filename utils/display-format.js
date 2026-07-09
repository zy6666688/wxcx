function displayCustomerName(value, fallback = '未填写购买方') {
  const text = String(value || '').trim();
  return text || fallback;
}

function displayBusinessText(value, fallback = '-') {
  const text = String(value || '').trim();
  return text || fallback;
}

function displaySourceChannel(value) {
  return ({
    manual: '样票填开',
    mini_program_code: '扫码提交',
    quick_menu: '项目库',
    item_search: '项目搜索',
    history_memory: '历史复用',
    lazy_draft: '智能草稿',
    batch: '批量导入',
    red_letter: '红冲申请',
    pdf_reverse_sample: '样票导入'
  })[String(value || '').trim()] || '单张申请';
}

module.exports = {
  displayBusinessText,
  displayCustomerName,
  displaySourceChannel
};
