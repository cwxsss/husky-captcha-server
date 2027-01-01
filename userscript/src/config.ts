// Public builds never contain a preconfigured recognition service.
export const BASE = '';
export const SERVER_EXAMPLE = 'https://captcha.example.com';
export const langKey = 'captcha_ocr_language_v2',
  serverKey = 'captcha_ocr_custom_server_url',
  pagesKey = 'xiaochucaptcha.pages';
export const english = () => GM_getValue<string>(langKey, 'zh') === 'en';
export const t = (zh: string, en: string) => (english() ? en : zh);
export function normalize(input: string) {
  if (typeof input !== 'string') return '';
  const text = input.trim();
  if (!/^https?:\/\//i.test(text)) return '';
  try {
    const u = new URL(text);
    if (u.username || u.password || u.port === '0' || u.pathname !== '/' || u.search || u.hash)
      return '';
    if (
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
      return u.origin;
  } catch {}
  return '';
}
export const server = () => normalize(GM_getValue(serverKey, '')) || BASE;
export const page = () => location.origin + location.pathname;
export const at = (name: string, address = server()) => 'xiaochucaptcha.' + name + '@' + address;
export const key = () => (server() ? String(GM_getValue(at('apiKey'), '')).trim() : '');
export const read = (name: string, fallback = '') =>
  GM_getValue<string>('xiaochucaptcha.' + name, fallback);
export const write = (name: string, value: string) => GM_setValue('xiaochucaptcha.' + name, value);
export const modes: Record<string, [string, string]> = {
  general: ['智能识别', 'Automatic'],
  numeric: ['纯数字', 'Digits'],
  english: ['纯英文', 'Letters'],
  alphanumeric: ['英文数字', 'Letters and digits'],
  mixed: ['混合字符', 'Mixed'],
  chinese: ['中文', 'Chinese'],
  math: ['算术', 'Arithmetic'],
};
export function siteMap(): Record<string, boolean | { enabled: boolean; mode: string }> {
  try {
    const map = JSON.parse(GM_getValue(pagesKey, '{}'));
    if (map && typeof map === 'object' && !Array.isArray(map)) return map;
  } catch {}
  return {};
}
export function site() {
  const item = siteMap()[page()];
  return {
    enabled: typeof item === 'object' && item !== null ? item.enabled !== false : item !== false,
    mode:
      item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(modes, item.mode)
        ? item.mode
        : 'general',
  };
}
export const scope = () => [server(), page(), key()].join('\n');
export function saveSecret(name: string, address: string, value: string) {
  const k = at(name, address);
  if (value.trim()) GM_setValue(k, value.trim());
  else GM_deleteValue(k);
}
