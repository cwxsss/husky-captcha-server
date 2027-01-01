import { key, server, t, scope, at } from './config';
export interface Caps {
  apiVersion: number;
  serviceVersion: string;
  clientVersion: string;
  minClientVersion: string;
  modelState: string;
  features: {
    ocr: boolean;
    arithmetic: boolean;
    imagePair: boolean;
    feedback: boolean;
    quotaCode: boolean;
  };
  modes: string[];
  formats: string[];
  limits: { maxPixels: number; maxBodyBytes: number; requestTimeoutMs: number; dailyLimit: number };
}
export interface Result {
  request_id: string;
  result: string;
  rawText?: string;
  durationMs: number;
  queueMs: number;
  logged: boolean;
  daily_request_remaining: number | null;
  engineVersion: string;
}
export class Failure extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
const advice: Record<string, [string, string]> = {
  API_KEY_INVALID: [
    '服务地址或访问密钥缺失或无效，请打开设置更新。',
    'Update the service address and API key in settings.',
  ],
  BUSY: ['服务繁忙，请稍后重试。', 'Service busy. Try again later.'],
  BODY_TOO_LARGE: ['图片总大小超出限制，请选择较小图片。', 'The combined upload is too large.'],
  UNKNOWN_REQUEST: ['原识别记录已过期，无法保存反馈。', 'The original result has expired.'],
  INVALID_IMAGE: ['图片无效、过大或格式不支持。', 'Unsupported, damaged or oversized image.'],
  QUOTA_CODE_INVALID: ['额度码未填写或无效，请检查服务设置。', 'Check the quota code in settings.'],
  DAILY_LIMIT_EXCEEDED: ['已达今日使用上限。', 'Daily quota reached.'],
  OCR_UNAVAILABLE: [
    '文字引擎暂不可用，可在诊断中查看状态。',
    'OCR unavailable. Check diagnostics.',
  ],
};
export function parse<T>(status: number, text: string): T {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    if (status === 401) throw new Failure('API_KEY_INVALID', t(...advice.API_KEY_INVALID));
    if (status === 413) throw new Failure('BODY_TOO_LARGE', t(...advice.BODY_TOO_LARGE));
    if (status === 429 || status === 503) throw new Failure('BUSY', t(...advice.BUSY));
    throw new Failure(
      'INVALID_JSON',
      t('服务返回了无效 JSON', 'Invalid JSON') + ' · HTTP ' + status,
    );
  }
  if (
    status < 200 ||
    status >= 300 ||
    body?.ok !== true ||
    !body?.data ||
    typeof body.data !== 'object' ||
    Array.isArray(body.data)
  ) {
    const code = String(body?.error?.code || 'HTTP_' + status);
    throw new Failure(
      code,
      Object.prototype.hasOwnProperty.call(advice, code)
        ? t(...advice[code])
        : String(body?.error?.message || t('返回结构无效', 'Invalid response')) + ' · ' + code,
    );
  }
  return body.data;
}
export function request<T>(
  path: string,
  body?: object,
  timeout = 9000,
  signal?: AbortSignal,
  limit?: number,
) {
  const origin = scope(),
    secret = key();
  return new Promise<T>((resolve, reject) => {
    if (!secret) return reject(new Failure('API_KEY_INVALID', t(...advice.API_KEY_INVALID)));
    const data = body ? JSON.stringify(body) : undefined;
    if (data && limit && new TextEncoder().encode(data).byteLength > limit)
      return reject(new Failure('BODY_TOO_LARGE', t(...advice.BODY_TOO_LARGE)));
    const cancel = () => reject(new DOMException('Cancelled', 'AbortError'));
    if (signal?.aborted) return cancel();
    const h = GM_xmlhttpRequest({
      method: data ? 'POST' : 'GET',
      anonymous: true,
      redirect: 'error',
      url: server() + path,
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': secret,
        'X-Captcha-Protected': '1',
      },
      data,
      timeout,
      onload(r) {
        if (origin !== scope()) return cancel();
        try {
          resolve(parse<T>(r.status, r.responseText));
        } catch (e) {
          reject(e);
        }
      },
      onabort: cancel,
      onerror() {
        reject(
          new Failure(
            'NETWORK',
            t(
              '连接失败，请检查 HTTPS 地址、证书和网络。',
              'Check the HTTPS address, certificate and network.',
            ),
          ),
        );
      },
      ontimeout() {
        reject(
          new Failure(
            'TIMEOUT',
            t('请求超时，请检查连接后重试。', 'Timed out. Check the connection.'),
          ),
        );
      },
    });
    signal?.addEventListener(
      'abort',
      () => {
        cancel();
        h?.abort?.();
      },
      { once: true },
    );
  });
}
let saved: { origin: string; expires: number; caps: Caps } | undefined;
export function invalidate() {
  saved = undefined;
}
export function cached() {
  return saved && saved.origin === scope() && saved.expires > Date.now() ? saved.caps : undefined;
}
export function newer(a: string, b: string) {
  const left = a.split('.').map(Number),
    right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i];
  return false;
}
export async function capabilities(force = false, signal?: AbortSignal) {
  const old = cached();
  if (old && !force) return old;
  const origin = scope();
  const c = await request<Caps>('/api/v1/capabilities', undefined, 8000, signal);
  if (
    c.apiVersion !== 1 ||
    !c.limits?.maxPixels ||
    !c.limits?.maxBodyBytes ||
    !c.features ||
    !Array.isArray(c.modes) ||
    typeof c.minClientVersion !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(c.minClientVersion) ||
    newer(c.minClientVersion, __VERSION__)
  )
    throw new Failure(
      'VERSION',
      t('版本不兼容，请更新脚本或服务。', 'Incompatible client or service.'),
    );
  saved = { origin, expires: Date.now() + 60000, caps: c };
  return c;
}
export async function submit(
  images: string[],
  mode: string,
  requestId: string,
  c: Caps,
  signal: AbortSignal,
) {
  const pair = images.length === 2;
  const payload = {
    ...(pair
      ? { backgroundImage: images[0], targetImage: images[1] }
      : { image: images[0], type: mode }),
    meta: { requestId },
    quotaCode: c.features.quotaCode ? GM_getValue(at('quota'), '') : '',
  };
  const r = await request<Result>(
    pair ? '/api/v1/image-pair' : '/api/v1/recognize',
    payload,
    Math.min(60000, c.limits.requestTimeoutMs || 28000),
    signal,
    c.limits.maxBodyBytes,
  );
  if (r.request_id !== requestId || typeof r.result !== 'string')
    throw new Failure('INVALID_RESPONSE', t('识别回执不匹配', 'Unexpected result ID'));
  return r;
}
