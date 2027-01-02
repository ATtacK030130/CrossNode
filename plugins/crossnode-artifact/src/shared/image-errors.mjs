const reasons = new Map([
  ['too_large', '图片超过 32 MiB，请压缩后再试'],
  ['pixels', '图片超过 2400 万像素，请缩小尺寸'],
  ['not_found', '未找到图片，请检查路径'],
  ['denied', '无法访问此图片，请检查项目路径'],
  ['format', '图片格式不支持或内容与扩展名不符'],
  ['decode', '图片损坏或解码失败'],
  ['unavailable', '预览服务不可用，请稍后重试'],
]);
export const imageError = code => reasons.get(code) || '无法预览图片，请检查文件和路径';
