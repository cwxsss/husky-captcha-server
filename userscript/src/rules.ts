/**
 * Local URL rules and transfer UI for xiaochucaptcha.
 *
 * The storage key deliberately remains the v8 key so a script upgrade can
 * continue to use the user's existing blocklist and allowlist. No credential
 * or page-element binding is included in the transfer format.
 */

export type RuleMode = 'blacklist' | 'whitelist';
export type RuleEntry = { pattern: string; isRegex: boolean; flags?: string };
export type RuleBundle = {
  mode: RuleMode;
  blacklist: RuleEntry[];
  whitelist: RuleEntry[];
};
export type SitePreference = { enabled: boolean; mode?: string };
export type SitePreferences = Record<string, boolean | SitePreference>;

const RULE_KEY = 'captcha_ocr_user_url_allow_deny_v2';
// v8.1 already stores page preferences under this key. Keep it stable for upgrades.
const SITE_KEY = 'xiaochucaptcha.pages';
const DEFAULT_RULES: RuleBundle = { mode: 'blacklist', blacklist: [], whitelist: [] };
const SITE_MODES = new Set([
  'general',
  'numeric',
  'english',
  'alphanumeric',
  'mixed',
  'chinese',
  'math',
]);

const TEXT = {
  zh: {
    title: '管理黑白名单',
    close: '关闭',
    mode: '生效模式',
    blacklist: '黑名单',
    whitelist: '白名单',
    search: '搜索规则',
    add: '添加规则',
    addCurrent: '添加当前页面',
    selected: '已选择',
    selectAll: '全选',
    clear: '清除选择',
    remove: '删除所选',
    edit: '编辑',
    removeOne: '移除',
    empty: '暂无规则',
    match: '当前页命中',
    noMatch: '未命中',
    regex: '正则',
    string: '文本',
    addTitle: '添加规则',
    editTitle: '编辑规则',
    pattern: '规则内容',
    regexToggle: '按正则匹配',
    save: '保存',
    cancel: '取消',
    invalid: '规则不能为空。',
    badRegex: '正则表达式无效。',
    duplicate: '该规则已经存在。',
    saved: '已保存',
    currentPage: '当前页面',
    allowed: '当前页面已启用',
    blocked: '当前页面已停用',
    undo: '撤销上一步',
    transfer: '导入/导出',
    transferTitle: '导入或导出本地规则',
    export: '导出配置',
    choose: '选择 JSON 文件',
    preview: '导入预览',
    merge: '合并导入',
    replace: '覆盖导入',
    noFile: '请选择 JSON 文件。',
    invalidFile: '配置文件格式不正确。',
    mergeHint: '合并会保留已有规则，并跳过重复项。',
    replaceHint: '覆盖会替换当前规则和页面开关。',
    imported: '配置已导入',
    importTitle: '导入规则',
    pages: '页面开关',
    rules: '规则',
  },
  en: {
    title: 'Manage block / allow list',
    close: 'Close',
    mode: 'Active mode',
    blacklist: 'Blocklist',
    whitelist: 'Allowlist',
    search: 'Search rules',
    add: 'Add rule',
    addCurrent: 'Add current page',
    selected: 'selected',
    selectAll: 'Select all',
    clear: 'Clear selection',
    remove: 'Remove selected',
    edit: 'Edit',
    removeOne: 'Remove',
    empty: 'No rules yet',
    match: 'Matches this page',
    noMatch: 'No match',
    regex: 'Regex',
    string: 'Text',
    addTitle: 'Add rule',
    editTitle: 'Edit rule',
    pattern: 'Rule',
    regexToggle: 'Use regular expression',
    save: 'Save',
    cancel: 'Cancel',
    invalid: 'Rule cannot be empty.',
    badRegex: 'Invalid regular expression.',
    duplicate: 'This rule already exists.',
    saved: 'Saved',
    currentPage: 'Current page',
    allowed: 'Enabled on this page',
    blocked: 'Disabled on this page',
    undo: 'Undo last change',
    transfer: 'Import / export',
    transferTitle: 'Import or export local rules',
    export: 'Export configuration',
    choose: 'Choose JSON file',
    preview: 'Import preview',
    merge: 'Merge import',
    replace: 'Replace import',
    noFile: 'Choose a JSON file first.',
    invalidFile: 'The configuration file is invalid.',
    mergeHint: 'Merge keeps existing rules and skips duplicates.',
    replaceHint: 'Replace overwrites rules and page preferences.',
    imported: 'Configuration imported',
    importTitle: 'Import rules',
    pages: 'Page switches',
    rules: 'Rules',
  },
} as const;

type Language = 'zh' | 'en';
const t = (en: boolean, key: keyof typeof TEXT.zh): string => TEXT[en ? 'en' : 'zh'][key];

function cloneBundle(bundle: RuleBundle): RuleBundle {
  return JSON.parse(JSON.stringify(bundle)) as RuleBundle;
}

function normalizePattern(value: unknown): string {
  return String(value ?? '')
    .trim()
    .slice(0, 512);
}

function validRegex(value: string, flags = ''): boolean {
  try {
    new RegExp(value, flags);
    return true;
  } catch {
    return false;
  }
}

function splitRegex(value: string): { pattern: string; flags: string } {
  const match = value.match(/^\/([\s\S]*)\/([dgimsuvy]*)$/);
  if (match && validRegex(match[1], match[2])) return { pattern: match[1], flags: match[2] };
  return { pattern: value, flags: '' };
}

function normalizeEntry(item: unknown): RuleEntry | null {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Partial<RuleEntry>;
  const pattern = normalizePattern(raw.pattern);
  const isRegex = Boolean(raw.isRegex);
  if (!pattern) return null;
  if (!isRegex) return { pattern, isRegex: false };
  const parsed = splitRegex(pattern);
  const flags = normalizePattern(raw.flags).replace(/[^dgimsuvy]/g, '');
  const actualFlags = parsed.flags || flags;
  if (!validRegex(parsed.pattern, actualFlags)) return null;
  return { pattern: parsed.pattern, isRegex: true, ...(actualFlags ? { flags: actualFlags } : {}) };
}

function normalizeList(value: unknown): RuleEntry[] {
  if (!Array.isArray(value)) return [];
  const result: RuleEntry[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const entry = normalizeEntry(item);
    if (!entry) continue;
    const key = ruleKey(entry);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(entry);
    }
  }
  return result;
}

function normalizeBundle(value: unknown): RuleBundle {
  if (!value || typeof value !== 'object') return cloneBundle(DEFAULT_RULES);
  const raw = value as Partial<RuleBundle>;
  return {
    mode: raw.mode === 'whitelist' ? 'whitelist' : 'blacklist',
    blacklist: normalizeList(raw.blacklist),
    whitelist: normalizeList(raw.whitelist),
  };
}

function readBundle(): RuleBundle {
  try {
    const raw = GM_getValue(RULE_KEY, '');
    return normalizeBundle(typeof raw === 'string' ? JSON.parse(raw || '{}') : raw);
  } catch {
    return cloneBundle(DEFAULT_RULES);
  }
}

function writeBundle(bundle: RuleBundle): void {
  GM_setValue(RULE_KEY, JSON.stringify(normalizeBundle(bundle)));
}

function normalizeUrl(value: unknown): string {
  try {
    const url = new URL(String(value || '').trim() || 'about:blank');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '';
  }
}

function currentUrl(): string {
  return normalizeUrl(typeof location === 'undefined' ? '' : location.href);
}

function matches(entry: RuleEntry, url: string): boolean {
  if (!entry.pattern || !url) return false;
  if (entry.isRegex) {
    try {
      return new RegExp(entry.pattern, entry.flags || '').test(url);
    } catch {
      return false;
    }
  }
  return url.includes(entry.pattern);
}

function matchingEntry(bundle: RuleBundle, url = currentUrl()): RuleEntry | undefined {
  const list = bundle.mode === 'whitelist' ? bundle.whitelist : bundle.blacklist;
  return list.find((entry) => matches(entry, url));
}

export function ruleStatus(): { allowed: boolean; mode: RuleMode; matched: boolean; pattern: string } {
  const bundle = readBundle();
  const hit = matchingEntry(bundle);
  const matched = Boolean(hit);
  const allowed = bundle.mode === 'blacklist' ? !matched : bundle.whitelist.length > 0 && matched;
  return { allowed, mode: bundle.mode, matched, pattern: hit?.pattern || '' };
}

function readSites(): SitePreferences {
  try {
    const raw = GM_getValue(SITE_KEY, '{}');
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SitePreferences)
      : {};
  } catch {
    return {};
  }
}

function validSiteKey(value: unknown): string {
  return normalizeUrl(value);
}

function normalizeSites(value: unknown): SitePreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const output: SitePreferences = {};
  for (const [key, preference] of Object.entries(value as Record<string, unknown>)) {
    const url = validSiteKey(key);
    if (!url) continue;
    if (typeof preference === 'boolean') output[url] = preference;
    else if (preference && typeof preference === 'object') {
      const item = preference as SitePreference;
      const mode = String(item.mode || '');
      output[url] = { enabled: item.enabled !== false, ...(SITE_MODES.has(mode) ? { mode } : {}) };
    }
  }
  return output;
}

function writeSites(sites: SitePreferences): void {
  GM_setValue(SITE_KEY, JSON.stringify(normalizeSites(sites)));
}

// Only migrate exact page preferences. Never reinterpret a wildcard as an exact URL.
function legacySites(data: Record<string, unknown>) {
  const values: SitePreferences = {};
  let skipped = 0;
  function add(url: unknown, item: unknown) {
    if (!item || typeof item !== 'object') return;
    const obj = item as Record<string, unknown>;
    const path = validSiteKey(url);
    if (!path || String(url).includes('*')) {
      skipped++;
      return;
    }
    const flag = obj.siteEnabled ?? obj.site_enabled;
    const mode = String(obj.captchaType ?? obj.captcha_type ?? '');
    if (flag == null && !SITE_MODES.has(mode)) return;
    values[path] = {
      enabled: flag !== false && flag !== '0' && flag !== 0,
      ...(SITE_MODES.has(mode) ? { mode } : {}),
    };
  }
  const rules = data.local_rules ?? data.localRules ?? data.page_rules ?? data.pageRules;
  if (Array.isArray(rules)) for (const rule of rules) add(rule?.urlPattern ?? rule?.url_pattern, rule);
  const pages = data.site_configs ?? data.siteConfigs ?? data.siteConfig;
  if (pages && typeof pages === 'object')
    for (const [url, item] of Object.entries(pages)) add(url, item);
  return { values, skipped };
}

function esc(value: unknown): string {
  const div = document.createElement('div');
  div.textContent = String(value ?? '');
  return div.innerHTML;
}

function styles(): string {
  return `
    :host { all: initial; color-scheme: light dark; font-family: ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif; }
    .xc-mask { position: fixed; inset: 0; z-index: 2147483647; display:flex; align-items:center; justify-content:center; padding:14px; background:rgba(15,23,42,.52); }
    .xc-card { width:min(720px,calc(100vw - 20px)); max-height:min(760px,calc(100vh - 28px)); display:flex; flex-direction:column; overflow:hidden; border:1px solid color-mix(in srgb,#94a3b8 32%,transparent); border-radius:16px; background:Canvas; color:CanvasText; box-shadow:0 22px 70px rgba(15,23,42,.28); }
    .xc-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; padding:17px 18px 13px; border-bottom:1px solid color-mix(in srgb,#94a3b8 22%,transparent); }
    .xc-title { font-size:18px; font-weight:750; } .xc-sub { margin-top:4px; color:GrayText; font-size:12px; }
    .xc-close { border:0; background:transparent; color:inherit; font-size:22px; cursor:pointer; line-height:1; padding:2px 6px; }
    .xc-toolbar,.xc-tabs,.xc-footer { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:11px 15px; border-bottom:1px solid color-mix(in srgb,#94a3b8 18%,transparent); }
    .xc-tabs button,.xc-toolbar button,.xc-footer button { border:1px solid color-mix(in srgb,#64748b 38%,transparent); border-radius:8px; padding:7px 10px; background:transparent; color:inherit; cursor:pointer; font:inherit; }
    button.xc-primary { border-color:#4f46e5; background:#4f46e5; color:white; } button:disabled { opacity:.5; cursor:not-allowed; }
    .xc-tabs button[aria-selected=true] { border-color:#4f46e5; background:color-mix(in srgb,#4f46e5 16%,transparent); }
    .xc-search { flex:1 1 180px; min-width:150px; border:1px solid color-mix(in srgb,#64748b 38%,transparent); border-radius:8px; padding:8px 10px; background:transparent; color:inherit; font:inherit; }
    .xc-scroll { overflow:auto; padding:12px 15px; } .xc-status { padding:8px 15px; font-size:12px; color:GrayText; }
    .xc-row { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:10px; align-items:center; padding:10px 4px; border-bottom:1px solid color-mix(in srgb,#94a3b8 18%,transparent); }
    .xc-rule { min-width:0; overflow-wrap:anywhere; font-size:13px; } .xc-rule small { display:block; color:GrayText; margin-top:3px; }
    .xc-hit { color:#16a34a; } .xc-miss { color:#9ca3af; } .xc-actions { display:flex; gap:4px; } .xc-actions button { border:0; background:transparent; color:#2563eb; cursor:pointer; padding:4px; }
    .xc-empty { padding:36px 12px; text-align:center; color:GrayText; } .xc-dialog { width:min(430px,calc(100vw - 28px)); padding:18px; border-radius:14px; background:Canvas; }
    .xc-field { display:block; margin:13px 0; } .xc-field span { display:block; margin-bottom:5px; font-size:13px; } .xc-input { box-sizing:border-box; width:100%; border:1px solid color-mix(in srgb,#64748b 40%,transparent); border-radius:8px; padding:9px 10px; background:transparent; color:inherit; font:inherit; }
    .xc-check { display:flex; gap:8px; align-items:center; font-size:13px; } .xc-note { color:GrayText; font-size:12px; line-height:1.5; } .xc-preview { max-height:230px; overflow:auto; padding:8px; border:1px solid color-mix(in srgb,#64748b 24%,transparent); border-radius:8px; font-size:12px; white-space:pre-wrap; }
    @media (max-width: 520px) { .xc-mask { align-items:flex-end; padding:0; } .xc-card { width:100%; max-height:92vh; border-radius:16px 16px 0 0; } .xc-row { grid-template-columns:auto minmax(0,1fr); } .xc-actions { grid-column:2; } .xc-head { padding:14px; } .xc-toolbar,.xc-tabs,.xc-footer,.xc-scroll { padding-left:12px; padding-right:12px; } }
  `;
}

function mount(root: ShadowRoot): HTMLDivElement {
  root.innerHTML = '';
  const style = document.createElement('style');
  style.textContent = styles();
  root.append(style);
  const mask = document.createElement('div');
  mask.className = 'xc-mask';
  root.append(mask);
  return mask;
}

function button(label: string, action: string, primary = false): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.dataset.action = action;
  el.textContent = label;
  if (primary) el.classList.add('xc-primary');
  return el;
}

function ruleKey(entry: RuleEntry): string {
  return `${entry.isRegex ? 'r' : 's'}:${entry.flags || ''}:${entry.pattern}`;
}

function displayPattern(entry: RuleEntry): string {
  return entry.isRegex && entry.flags ? `/${entry.pattern}/${entry.flags}` : entry.pattern;
}

function dialog(root: ShadowRoot, en: boolean, title: string, close: () => void): HTMLDivElement {
  const mask = mount(root);
  const card = document.createElement('div');
  card.className = 'xc-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  const head = document.createElement('div');
  head.className = 'xc-head';
  const heading = document.createElement('div');
  heading.className = 'xc-title';
  heading.textContent = title;
  const closeButton = button('×', 'close');
  closeButton.className = 'xc-close';
  head.append(heading, closeButton);
  card.append(head);
  mask.append(card);
  const closeAll = () => {
    root.innerHTML = '';
    close();
  };
  mask.addEventListener('click', (event) => {
    if (event.target === mask) closeAll();
  });
  closeButton.addEventListener('click', closeAll);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAll();
    }
  });
  return card;
}

function editDialog(
  root: ShadowRoot,
  en: boolean,
  initial: RuleEntry | undefined,
  onSave: (entry: RuleEntry) => void,
  onClose: () => void,
): void {
  const card = dialog(root, en, t(en, initial ? 'editTitle' : 'addTitle'), onClose);
  const body = document.createElement('div');
  body.className = 'xc-scroll';
  const field = document.createElement('label');
  field.className = 'xc-field';
  const name = document.createElement('span');
  name.textContent = t(en, 'pattern');
  const input = document.createElement('input');
  input.className = 'xc-input';
  input.value = initial ? displayPattern(initial) : '';
  input.maxLength = 512;
  field.append(name, input);
  const check = document.createElement('label');
  check.className = 'xc-check';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = Boolean(initial?.isRegex);
  check.append(toggle, document.createTextNode(t(en, 'regexToggle')));
  body.append(field, check);
  const note = document.createElement('div');
  note.className = 'xc-note';
  note.textContent = en
    ? 'Plain text matches by inclusion. Regex is evaluated against protocol, host and pathname.'
    : '普通文本按包含匹配。正则会匹配协议、主机和路径。';
  body.append(note);
  const footer = document.createElement('div');
  footer.className = 'xc-footer';
  const cancel = button(t(en, 'cancel'), 'cancel');
  const save = button(t(en, 'save'), 'save', true);
  footer.append(cancel, save);
  card.append(body, footer);
  input.focus();
  const close = () => {
    root.innerHTML = '';
    onClose();
  };
  cancel.addEventListener('click', close);
  save.addEventListener('click', () => {
    const pattern = normalizePattern(input.value);
    if (!pattern) {
      input.setCustomValidity(t(en, 'invalid'));
      input.reportValidity();
      return;
    }
    const entry = normalizeEntry({ pattern, isRegex: toggle.checked });
    if (!entry) {
      input.setCustomValidity(toggle.checked ? t(en, 'badRegex') : t(en, 'invalid'));
      input.reportValidity();
      return;
    }
    input.setCustomValidity('');
    onSave(entry);
    close();
  });
}

function saveRule(
  bundle: RuleBundle,
  list: 'blacklist' | 'whitelist',
  entry: RuleEntry,
  index = -1,
): RuleBundle | null {
  const next = cloneBundle(bundle);
  const target = next[list];
  const key = ruleKey(entry);
  if (target.some((item, i) => i !== index && ruleKey(item) === key)) return null;
  if (index < 0) target.push(entry);
  else target[index] = entry;
  return next;
}

export function openRules(
  root: ShadowRoot,
  en: boolean,
  changed: () => void,
  close: () => void,
  previousRules: RuleBundle | null = null,
): void {
  const card = dialog(root, en, t(en, 'title'), close);
  const toolbar = document.createElement('div');
  toolbar.className = 'xc-toolbar';
  const search = document.createElement('input');
  search.className = 'xc-search';
  search.placeholder = t(en, 'search');
  search.setAttribute('aria-label', t(en, 'search'));
  const add = button(t(en, 'add'), 'add', true);
  const current = button(t(en, 'addCurrent'), 'current');
  const transfer = button(t(en, 'transfer'), 'transfer');
  const undo = button(t(en, 'undo'), 'undo');
  undo.disabled = true;
  toolbar.append(search, add, current, transfer, undo);
  card.append(toolbar);
  const tabs = document.createElement('div');
  tabs.className = 'xc-tabs';
  const modeSelect = document.createElement('select');
  modeSelect.className = 'xc-input';
  modeSelect.style.width = 'auto';
  modeSelect.innerHTML = `<option value="blacklist">${esc(t(en, 'blacklist'))}</option><option value="whitelist">${esc(t(en, 'whitelist'))}</option>`;
  const selectAll = button(t(en, 'selectAll'), 'all');
  const clear = button(t(en, 'clear'), 'clear');
  const remove = button(t(en, 'remove'), 'remove');
  remove.disabled = true;
  tabs.append(modeSelect, selectAll, clear, remove);
  card.append(tabs);
  const status = document.createElement('div');
  status.className = 'xc-status';
  const scroll = document.createElement('div');
  scroll.className = 'xc-scroll';
  card.append(status, scroll);
  let bundle = readBundle();
  let list: 'blacklist' | 'whitelist' = bundle.mode;
  const selected = new Set<string>();
  let visibleEntries: RuleEntry[] = [];
  let query = '';
  let undoBundle: RuleBundle | null = previousRules;
  const reopen = () => {
    root.innerHTML = '';
    openRules(root, en, changed, close, undoBundle);
  };
  const commit = (next: RuleBundle, previous = bundle) => {
    undoBundle = cloneBundle(previous);
    writeBundle(next);
    changed();
    refresh();
  };
  const refresh = () => {
    bundle = readBundle();
    modeSelect.value = list;
    const needle = query.toLowerCase();
    visibleEntries = bundle[list].filter((entry) =>
      displayPattern(entry).toLowerCase().includes(needle),
    );
    const hit = matchingEntry(bundle);
    status.textContent = `${bundle.mode === 'blacklist' ? t(en, 'blacklist') : t(en, 'whitelist')} · ${bundle[list].length} · ${hit ? `${t(en, 'match')}：${displayPattern(hit)}` : t(en, 'noMatch')}`;
    undo.disabled = !undoBundle;
    scroll.innerHTML = '';
    if (!visibleEntries.length) {
      const empty = document.createElement('div');
      empty.className = 'xc-empty';
      empty.textContent = t(en, 'empty');
      scroll.append(empty);
      remove.disabled = true;
      return;
    }
    for (const entry of visibleEntries) {
      const key = ruleKey(entry);
      const row = document.createElement('div');
      row.className = 'xc-row';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = selected.has(key);
      check.addEventListener('change', () => {
        check.checked ? selected.add(key) : selected.delete(key);
        remove.disabled = selected.size === 0;
      });
      const text = document.createElement('div');
      text.className = 'xc-rule';
      text.textContent = displayPattern(entry);
      const small = document.createElement('small');
      small.textContent = entry.isRegex ? t(en, 'regex') : t(en, 'string');
      if (matches(entry, currentUrl())) {
        small.textContent += ` · ${t(en, 'match')}`;
        small.className = 'xc-hit';
      }
      text.append(small);
      const actions = document.createElement('div');
      actions.className = 'xc-actions';
      const edit = button(t(en, 'edit'), 'edit');
      const del = button(t(en, 'removeOne'), 'removeOne');
      edit.addEventListener('click', () =>
        editDialog(
          root,
          en,
          entry,
          (next) => {
            const index = bundle[list].findIndex((item) => ruleKey(item) === key);
            const changedBundle = saveRule(bundle, list, next, index);
            if (!changedBundle) {
              alert(t(en, 'duplicate'));
              return;
            }
            commit(changedBundle);
          },
          reopen,
        ),
      );
      del.addEventListener('click', () => {
        const changedBundle = cloneBundle(bundle);
        changedBundle[list] = changedBundle[list].filter((item) => ruleKey(item) !== key);
        selected.delete(key);
        commit(changedBundle);
      });
      actions.append(edit, del);
      row.append(check, text, actions);
      scroll.append(row);
    }
    remove.disabled = selected.size === 0;
  };
  search.addEventListener('input', () => {
    query = search.value.trim();
    refresh();
  });
  modeSelect.addEventListener('change', () => {
    const next = cloneBundle(bundle);
    next.mode = modeSelect.value === 'whitelist' ? 'whitelist' : 'blacklist';
    list = next.mode;
    selected.clear();
    commit(next);
  });
  selectAll.addEventListener('click', () => {
    visibleEntries.forEach((entry) => selected.add(ruleKey(entry)));
    refresh();
  });
  clear.addEventListener('click', () => {
    selected.clear();
    refresh();
  });
  remove.addEventListener('click', () => {
    if (!selected.size) return;
    const next = cloneBundle(bundle);
    next[list] = next[list].filter((entry) => !selected.has(ruleKey(entry)));
    selected.clear();
    commit(next);
  });
  undo.addEventListener('click', () => {
    if (!undoBundle) return;
    const previous = undoBundle;
    undoBundle = null;
    writeBundle(previous);
    list = previous.mode;
    selected.clear();
    changed();
    refresh();
  });
  add.addEventListener('click', () =>
    editDialog(
      root,
      en,
      undefined,
      (entry) => {
        const next = saveRule(bundle, list, entry);
        if (!next) {
          alert(t(en, 'duplicate'));
          return;
        }
        commit(next);
      },
      reopen,
    ),
  );
  current.addEventListener('click', () => {
    const url = currentUrl();
    if (!url) return;
    const next = saveRule(bundle, list, { pattern: url, isRegex: false });
    if (!next) {
      alert(t(en, 'duplicate'));
      return;
    }
    commit(next);
  });
  transfer.addEventListener('click', () => openTransfer(root, en, changed, reopen));
  refresh();
}

export function openTransfer(
  root: ShadowRoot,
  en: boolean,
  changed: () => void,
  close: () => void,
): void {
  const card = dialog(root, en, t(en, 'transferTitle'), close);
  const body = document.createElement('div');
  body.className = 'xc-scroll';
  const exportButton = button(t(en, 'export'), 'export', true);
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.className = 'xc-input';
  const preview = document.createElement('pre');
  preview.className = 'xc-preview';
  preview.textContent = t(en, 'choose');
  const mergeHint = document.createElement('div');
  mergeHint.className = 'xc-note';
  mergeHint.textContent = t(en, 'mergeHint');
  const merge = button(t(en, 'merge'), 'merge', true);
  const replace = button(t(en, 'replace'), 'replace');
  const undo = button(t(en, 'undo'), 'undo');
  merge.disabled = true;
  replace.disabled = true;
  undo.disabled = true;
  body.append(exportButton, document.createElement('hr'), input, preview, mergeHint);
  const footer = document.createElement('div');
  footer.className = 'xc-footer';
  const cancel = button(t(en, 'cancel'), 'cancel');
  cancel.onclick = close;
  footer.append(merge, replace, undo, cancel);
  card.append(body, footer);
  let imported: { rules: RuleBundle; sites: SitePreferences } | null = null;
  let previous: { rules: RuleBundle; sites: SitePreferences } | null = null;
  const exportData = () => {
    const payload = {
      format: 'xiaochucaptcha-rules',
      version: 2,
      exportedAt: new Date().toISOString(),
      rules: readBundle(),
      sites: normalizeSites(readSites()),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = 'xiaochucaptcha-rules.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  };
  exportButton.addEventListener('click', exportData);
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error();
      const data = JSON.parse(await file.text()) as Record<string, unknown>;
      const rawRules = (data.urlAllowDenyLists || data.rules) as Partial<RuleBundle>;
      if (
        !rawRules ||
        !Array.isArray(rawRules.blacklist) ||
        !Array.isArray(rawRules.whitelist) ||
        !['whitelist', 'blacklist'].includes(rawRules.mode || '') ||
        [...rawRules.blacklist, ...rawRules.whitelist].some(
          (entry) =>
            typeof entry?.pattern !== 'string' || entry.pattern.length > 512 || !normalizeEntry(entry),
        )
      )
        throw new Error();
      const rules = normalizeBundle(rawRules);
      const old = legacySites(data);
      const sites = { ...old.values, ...normalizeSites(data.sites || data.pages || {}) };
      imported = { rules, sites };
      preview.textContent = `${t(en, 'rules')}：${rules.blacklist.length + rules.whitelist.length}\n${t(en, 'pages')}：${Object.keys(sites).length}\n${JSON.stringify(rules, null, 2)}`;
      merge.disabled = false;
      if (old.skipped || data.local_rules || data.site_configs || data.quota_config) {
        preview.textContent +=
          (en
            ? '\nIgnored page bindings, credentials and wildcard preferences. Skipped URLs: '
            : '\n不导入元素绑定、凭据及通配网址偏好。跳过网址数 ') + old.skipped;
      }
      replace.disabled = false;
    } catch {
      imported = null;
      preview.textContent = t(en, 'invalidFile');
      merge.disabled = true;
      replace.disabled = true;
    }
  });
  const finish = (mode: 'merge' | 'replace') => {
    if (!imported) return;
    previous = { rules: readBundle(), sites: readSites() };
    if (mode === 'replace') {
      writeBundle(imported.rules);
      writeSites(imported.sites);
    } else {
      const current = readBundle();
      const merged: RuleBundle = {
        mode: current.mode,
        blacklist: normalizeList([...current.blacklist, ...imported.rules.blacklist]),
        whitelist: normalizeList([...current.whitelist, ...imported.rules.whitelist]),
      };
      writeBundle(merged);
      writeSites({ ...imported.sites, ...readSites() });
    }
    changed();
    preview.textContent = t(en, 'imported');
    merge.disabled = true;
    replace.disabled = true;
    undo.disabled = false;
  };
  merge.addEventListener('click', () => finish('merge'));
  replace.addEventListener('click', () => finish('replace'));
  undo.addEventListener('click', () => {
    if (!previous) return;
    writeBundle(previous.rules);
    writeSites(previous.sites);
    previous = null;
    undo.disabled = true;
    preview.textContent = t(en, 'undo');
    changed();
  });
}

export function clearRules(): void {
  GM_deleteValue(RULE_KEY);
  GM_deleteValue(SITE_KEY);
}
