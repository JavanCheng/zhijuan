import { api } from '../../api';

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/bmp';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** 上传题目配图，返回站内图片地址。 */
export async function uploadQuestionImage(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件。');
  if (file.size > MAX_IMAGE_BYTES) throw new Error('图片不能超过 10MB。');
  const form = new FormData();
  form.append('file', file);
  const result = await api<{ url: string }>('/api/teacher/media', { method: 'POST', body: form });
  return result.url;
}
