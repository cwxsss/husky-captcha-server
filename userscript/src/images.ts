import { t } from './config';
import type { Caps } from './api';
export function pick(count: number, use: (files: File[]) => void, error: (e: Error) => void) {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
  picker.multiple = count > 1;
  picker.onchange = () => {
    const files = Array.from(picker.files || []);
    if (files.length === count) use(files);
    else if (files.length)
      error(new Error(t('请选择 ' + count + ' 张图片', 'Choose ' + count + ' image(s)')));
  };
  picker.click();
}
export function fromPage(node: HTMLImageElement) {
  const w = node.naturalWidth,
    h = node.naturalHeight;
  if (!w || !h || w * h > 16000000)
    throw new Error(
      t('请选择已加载且不超过 1600 万像素的图片。', 'Select a loaded image up to 16 megapixels.'),
    );
  const src = new URL(node.currentSrc || node.src, location.href);
  if (src.protocol !== 'data:' && src.origin !== location.origin)
    throw new Error(
      t('仅支持同源图片，请改为粘贴截图。', 'Choose a same-origin image or paste a screenshot.'),
    );
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(t('无法读取图片', 'Cannot read image'));
  ctx.drawImage(node, 0, 0);
  try {
    return canvas.toDataURL('image/png');
  } catch {
    throw new Error(t('浏览器限制读取，请粘贴截图。', 'Use a pasted screenshot.'));
  }
}
export async function loadFile(file: Blob) {
  if (!/^image\/(?:png|jpeg|webp|gif|bmp)$/i.test(file.type) || file.size > 12 * 1024 * 1024)
    throw new Error(t('文件超过 12 MiB 或格式不支持。', 'Unsupported image or file exceeds 12 MiB.'));
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(t('图片读取失败', 'Could not read image')));
    reader.readAsDataURL(file);
  });
}
export async function validate(images: string[], c: Caps) {
  if (images.reduce((n, s) => n + s.length, 0) > c.limits.maxBodyBytes)
    throw new Error(
      t('图片总大小超过服务限制，请选择较小的图片。', 'Upload exceeds the service limit.'),
    );
  for (const data of images) {
    const img = new Image();
    img.src = data;
    try {
      await img.decode();
    } catch {
      throw new Error(t('无法打开图片，请选择有效图片。', 'Invalid image.'));
    }
    if (!img.naturalWidth || img.naturalWidth * img.naturalHeight > c.limits.maxPixels)
      throw new Error(t('图片超过允许像素数 ', 'Pixel limit exceeded: ') + c.limits.maxPixels);
  }
}
