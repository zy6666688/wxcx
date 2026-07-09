export function roundMm(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

export function clampField(field, page) {
  const width = Number(page.width);
  const height = Number(page.height);
  const result = { ...field };
  result.w = roundMm(Math.max(0.1, Math.min(width, Number(result.w))));
  result.h = roundMm(Math.max(0.1, Math.min(height, Number(result.h))));
  result.x = roundMm(Math.max(0, Math.min(width - result.w, Number(result.x))));
  result.y = roundMm(Math.max(0, Math.min(height - result.h, Number(result.y))));
  return result;
}

export function drawField(originalField, start, end, page) {
  return clampField({
    ...originalField,
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.max(0.1, Math.abs(end.x - start.x)),
    h: Math.max(0.1, Math.abs(end.y - start.y))
  }, page);
}

export function overlapPairs(fields = []) {
  const pairs = [];
  for (let leftIndex = 0; leftIndex < fields.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < fields.length; rightIndex += 1) {
      const left = fields[leftIndex];
      const right = fields[rightIndex];
      const width = Math.max(0, Math.min(left.x + left.w, right.x + right.w) - Math.max(left.x, right.x));
      const height = Math.max(0, Math.min(left.y + left.h, right.y + right.h) - Math.max(left.y, right.y));
      if (width * height > 0.000001) pairs.push([left.fieldPath, right.fieldPath]);
    }
  }
  return pairs;
}

export function geometryIssues(variant) {
  if (!variant) return { overlapPairs: [], invalidIndexes: new Set(), outOfBounds: [] };
  const pageWidth = Number(variant.page?.width || 0);
  const pageHeight = Number(variant.page?.height || 0);
  const outOfBounds = [];
  const invalidIndexes = new Set();
  (variant.fields || []).forEach((field, index) => {
    const values = [field.x, field.y, field.w, field.h].map(Number);
    if (!values.every(Number.isFinite) || field.x < 0 || field.y < 0 || field.w < 0.1 || field.h < 0.1
      || field.x + field.w > pageWidth + 0.001 || field.y + field.h > pageHeight + 0.001) {
      outOfBounds.push(field.fieldPath);
      invalidIndexes.add(index);
    }
  });
  const pairs = overlapPairs(variant.fields || []);
  pairs.forEach(([left, right]) => {
    const leftIndex = variant.fields.findIndex((field) => field.fieldPath === left);
    const rightIndex = variant.fields.findIndex((field) => field.fieldPath === right);
    if (leftIndex >= 0) invalidIndexes.add(leftIndex);
    if (rightIndex >= 0) invalidIndexes.add(rightIndex);
  });
  return { overlapPairs: pairs, invalidIndexes, outOfBounds };
}
