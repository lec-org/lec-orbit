import type { SubmitPunchReportInput } from './punch';

export function yuanToCents(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [yuan, fraction = ''] = value.split('.');
  const cents = Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

export function formatLedgerYuan(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function validateFeedbackImages(images: readonly File[]): string | undefined {
  if (images.length > 3) return '最多上传 3 张图片。';
  for (const image of images) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.type)) return '仅支持 JPEG、PNG 和 WebP 图片。';
    if (image.size > 3 * 1024 * 1024) return '单张图片不能超过 3 MB。';
  }
}

export function createPunchReportForm(input: SubmitPunchReportInput): FormData {
  const description = input.description.trim();
  if (!description || description.length > 2000) throw new Error('请填写 1–2000 字的反馈正文。');
  const images = input.images ?? [];
  const error = validateFeedbackImages(images);
  if (error) throw new Error(error);
  const form = new FormData();
  form.append('description', description);
  form.append('requestKey', input.requestKey ?? crypto.randomUUID());
  for (const image of images) form.append('images', image);
  return form;
}
