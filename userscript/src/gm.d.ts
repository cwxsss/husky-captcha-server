declare const __VERSION__: string;
declare function GM_getValue<T = string>(key: string, fallback?: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_deleteValue(key: string): void;
declare function GM_listValues(): string[];
declare function GM_registerMenuCommand(label: string, callback: () => void): number | string;
declare function GM_unregisterMenuCommand(id: number | string): void;
declare function GM_setClipboard(data: string, type?: string): void;
declare function GM_xmlhttpRequest(options: {
  url: string;
  method: string;
  headers: Record<string, string>;
  data?: string;
  timeout: number;
  anonymous: boolean;
  redirect: 'error';
  onload: (response: { status: number; responseText: string }) => void;
  onerror: () => void;
  ontimeout: () => void;
  onabort: () => void;
}): { abort?: () => void } | undefined;
declare module '*.css' {
  const css: string;
  export default css;
}
