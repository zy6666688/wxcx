Component({
  properties: {
    preview: {
      type: Object,
      value: null,
      observer() {
        this.setData({ templateImageFailed: false });
      }
    },
    mode: {
      type: String,
      value: 'standard'
    },
    editable: {
      type: Boolean,
      value: false
    }
  },
  data: {
    templateImageFailed: false
  },
  methods: {
    emitSampleEdit(event) {
      this.triggerEvent('sampleedit', {
        field: event.currentTarget.dataset.field,
        fieldPath: event.currentTarget.dataset.fieldPath,
        index: event.currentTarget.dataset.index,
        value: event.detail.value
      });
    },
    onTemplateImageError() {
      this.setData({ templateImageFailed: true });
    }
  }
});
