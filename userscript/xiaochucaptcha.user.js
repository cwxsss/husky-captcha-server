// ==UserScript==
// @name         xiaochucaptcha
// @namespace    https://xiaochucaptcha.local/
// @version      9.3.0
// @description  默认自动发现图片验证码、识别并填入对应输入框，不自动提交；支持手动选图、截图及本地图片。
// @license      MIT
// @author       xiaochucaptcha
// @match        http://*/*
// @match        https://*/*
// @connect      *
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @noframes
// @run-at       document-end
// @downloadURL  https://github.com/cwxsss/husky-captcha-server/releases/latest/download/xiaochucaptcha.user.js
// @updateURL    https://github.com/cwxsss/husky-captcha-server/releases/latest/download/xiaochucaptcha.meta.js
// ==/UserScript==

"use strict";
(() => {
  // src/config.ts
  var BASE = "";
  var SERVER_EXAMPLE = "https://captcha.example.com";
  var langKey = "captcha_ocr_language_v2";
  var serverKey = "captcha_ocr_custom_server_url";
  var pagesKey = "xiaochucaptcha.pages";
  var english = () => GM_getValue(langKey, "zh") === "en";
  var t = (zh, en) => english() ? en : zh;
  function normalize(input) {
    if (typeof input !== "string") return "";
    const text = input.trim();
    if (!/^https?:\/\//i.test(text)) return "";
    try {
      const u = new URL(text);
      if (u.username || u.password || u.port === "0" || u.pathname !== "/" || u.search || u.hash)
        return "";
      if (u.protocol === "https:" || u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
        return u.origin;
    } catch {
    }
    return "";
  }
  var server = () => normalize(GM_getValue(serverKey, "")) || BASE;
  var page = () => location.origin + location.pathname;
  var at = (name, address = server()) => "xiaochucaptcha." + name + "@" + address;
  var key = () => server() ? String(GM_getValue(at("apiKey"), "")).trim() : "";
  var read = (name, fallback = "") => GM_getValue("xiaochucaptcha." + name, fallback);
  var write = (name, value) => GM_setValue("xiaochucaptcha." + name, value);
  var modes = {
    general: ["智能识别", "Automatic"],
    numeric: ["纯数字", "Digits"],
    english: ["纯英文", "Letters"],
    alphanumeric: ["英文数字", "Letters and digits"],
    mixed: ["混合字符", "Mixed"],
    chinese: ["中文", "Chinese"],
    math: ["算术", "Arithmetic"]
  };
  function siteMap() {
    try {
      const map = JSON.parse(GM_getValue(pagesKey, "{}"));
      if (map && typeof map === "object" && !Array.isArray(map)) return map;
    } catch {
    }
    return {};
  }
  function site() {
    const item = siteMap()[page()];
    return {
      enabled: typeof item === "object" && item !== null ? item.enabled !== false : item !== false,
      mode: item && typeof item === "object" && Object.prototype.hasOwnProperty.call(modes, item.mode) ? item.mode : "general"
    };
  }
  var scope = () => [server(), page(), key()].join("\n");
  function saveSecret(name, address, value) {
    const k = at(name, address);
    if (value.trim()) GM_setValue(k, value.trim());
    else GM_deleteValue(k);
  }

  // src/api.ts
  var Failure = class extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  var advice = {
    API_KEY_INVALID: [
      "服务地址或访问密钥缺失或无效，请打开设置更新。",
      "Update the service address and API key in settings."
    ],
    BUSY: ["服务繁忙，请稍后重试。", "Service busy. Try again later."],
    BODY_TOO_LARGE: ["图片总大小超出限制，请选择较小图片。", "The combined upload is too large."],
    UNKNOWN_REQUEST: ["原识别记录已过期，无法保存反馈。", "The original result has expired."],
    INVALID_IMAGE: ["图片无效、过大或格式不支持。", "Unsupported, damaged or oversized image."],
    QUOTA_CODE_INVALID: ["额度码未填写或无效，请检查服务设置。", "Check the quota code in settings."],
    DAILY_LIMIT_EXCEEDED: ["已达今日使用上限。", "Daily quota reached."],
    OCR_UNAVAILABLE: [
      "文字引擎暂不可用，可在诊断中查看状态。",
      "OCR unavailable. Check diagnostics."
    ]
  };
  function parse(status, text) {
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      if (status === 401) throw new Failure("API_KEY_INVALID", t(...advice.API_KEY_INVALID));
      if (status === 413) throw new Failure("BODY_TOO_LARGE", t(...advice.BODY_TOO_LARGE));
      if (status === 429 || status === 503) throw new Failure("BUSY", t(...advice.BUSY));
      throw new Failure(
        "INVALID_JSON",
        t("服务返回了无效 JSON", "Invalid JSON") + " · HTTP " + status
      );
    }
    if (status < 200 || status >= 300 || body?.ok !== true || !body?.data || typeof body.data !== "object" || Array.isArray(body.data)) {
      const code = String(body?.error?.code || "HTTP_" + status);
      throw new Failure(
        code,
        Object.prototype.hasOwnProperty.call(advice, code) ? t(...advice[code]) : String(body?.error?.message || t("返回结构无效", "Invalid response")) + " · " + code
      );
    }
    return body.data;
  }
  function request(path, body, timeout = 9e3, signal, limit) {
    const origin = scope(), secret2 = key();
    return new Promise((resolve, reject) => {
      if (!secret2) return reject(new Failure("API_KEY_INVALID", t(...advice.API_KEY_INVALID)));
      const data = body ? JSON.stringify(body) : void 0;
      if (data && limit && new TextEncoder().encode(data).byteLength > limit)
        return reject(new Failure("BODY_TOO_LARGE", t(...advice.BODY_TOO_LARGE)));
      const cancel = () => reject(new DOMException("Cancelled", "AbortError"));
      if (signal?.aborted) return cancel();
      const h = GM_xmlhttpRequest({
        method: data ? "POST" : "GET",
        anonymous: true,
        redirect: "error",
        url: server() + path,
        headers: {
          "Content-Type": "application/json",
          "X-Api-Key": secret2,
          "X-Captcha-Protected": "1"
        },
        data,
        timeout,
        onload(r) {
          if (origin !== scope()) return cancel();
          try {
            resolve(parse(r.status, r.responseText));
          } catch (e) {
            reject(e);
          }
        },
        onabort: cancel,
        onerror() {
          reject(
            new Failure(
              "NETWORK",
              t(
                "连接失败，请检查 HTTPS 地址、证书和网络。",
                "Check the HTTPS address, certificate and network."
              )
            )
          );
        },
        ontimeout() {
          reject(
            new Failure(
              "TIMEOUT",
              t("请求超时，请检查连接后重试。", "Timed out. Check the connection.")
            )
          );
        }
      });
      signal?.addEventListener(
        "abort",
        () => {
          cancel();
          h?.abort?.();
        },
        { once: true }
      );
    });
  }
  var saved;
  function invalidate() {
    saved = void 0;
  }
  function cached() {
    return saved && saved.origin === scope() && saved.expires > Date.now() ? saved.caps : void 0;
  }
  function newer(a, b) {
    const left = a.split(".").map(Number), right = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i];
    return false;
  }
  async function capabilities(force = false, signal) {
    const old = cached();
    if (old && !force) return old;
    const origin = scope();
    const c = await request("/api/v1/capabilities", void 0, 8e3, signal);
    if (c.apiVersion !== 1 || !c.limits?.maxPixels || !c.limits?.maxBodyBytes || !c.features || !Array.isArray(c.modes) || typeof c.minClientVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(c.minClientVersion) || newer(c.minClientVersion, "9.3.0"))
      throw new Failure(
        "VERSION",
        t("版本不兼容，请更新脚本或服务。", "Incompatible client or service.")
      );
    saved = { origin, expires: Date.now() + 6e4, caps: c };
    return c;
  }
  async function submit(images, mode, requestId, c, signal) {
    const pair = images.length === 2;
    const payload = {
      ...pair ? { backgroundImage: images[0], targetImage: images[1] } : { image: images[0], type: mode },
      meta: { requestId },
      quotaCode: c.features.quotaCode ? GM_getValue(at("quota"), "") : ""
    };
    const r = await request(
      pair ? "/api/v1/image-pair" : "/api/v1/recognize",
      payload,
      Math.min(6e4, c.limits.requestTimeoutMs || 28e3),
      signal,
      c.limits.maxBodyBytes
    );
    if (r.request_id !== requestId || typeof r.result !== "string")
      throw new Failure("INVALID_RESPONSE", t("识别回执不匹配", "Unexpected result ID"));
    return r;
  }

  // src/images.ts
  function pick(count, use, error) {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = "image/png,image/jpeg,image/webp,image/gif,image/bmp";
    picker.multiple = count > 1;
    picker.onchange = () => {
      const files = Array.from(picker.files || []);
      if (files.length === count) use(files);
      else if (files.length)
        error(new Error(t("请选择 " + count + " 张图片", "Choose " + count + " image(s)")));
    };
    picker.click();
  }
  function fromPage(node) {
    const w = node.naturalWidth, h = node.naturalHeight;
    if (!w || !h || w * h > 16e6)
      throw new Error(
        t("请选择已加载且不超过 1600 万像素的图片。", "Select a loaded image up to 16 megapixels.")
      );
    const src = new URL(node.currentSrc || node.src, location.href);
    if (src.protocol !== "data:" && src.origin !== location.origin)
      throw new Error(
        t("仅支持同源图片，请改为粘贴截图。", "Choose a same-origin image or paste a screenshot.")
      );
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(t("无法读取图片", "Cannot read image"));
    ctx.drawImage(node, 0, 0);
    try {
      return canvas.toDataURL("image/png");
    } catch {
      throw new Error(t("浏览器限制读取，请粘贴截图。", "Use a pasted screenshot."));
    }
  }
  async function loadFile(file) {
    if (!/^image\/(?:png|jpeg|webp|gif|bmp)$/i.test(file.type) || file.size > 12 * 1024 * 1024)
      throw new Error(t("文件超过 12 MiB 或格式不支持。", "Unsupported image or file exceeds 12 MiB."));
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(t("图片读取失败", "Could not read image")));
      reader.readAsDataURL(file);
    });
  }
  async function validate(images, c) {
    if (images.reduce((n, s) => n + s.length, 0) > c.limits.maxBodyBytes)
      throw new Error(
        t("图片总大小超过服务限制，请选择较小的图片。", "Upload exceeds the service limit.")
      );
    for (const data of images) {
      const img = new Image();
      img.src = data;
      try {
        await img.decode();
      } catch {
        throw new Error(t("无法打开图片，请选择有效图片。", "Invalid image."));
      }
      if (!img.naturalWidth || img.naturalWidth * img.naturalHeight > c.limits.maxPixels)
        throw new Error(t("图片超过允许像素数 ", "Pixel limit exceeded: ") + c.limits.maxPixels);
    }
  }

  // src/panel.css
  var panel_default = ":host {\n  all: initial;\n  color-scheme: light dark;\n  --bg: #fff;\n  --ink: #172035;\n  --muted: #56647b;\n  --line: #dfe4f1;\n  --wash: #f4f6fc;\n  --accent: #5147d8;\n  --ring: #8d91f8;\n  --warn: #b42318;\n  --ok: #147a59;\n  font:\n    14px/1.55 system-ui,\n    'Microsoft YaHei',\n    sans-serif;\n  color: var(--ink);\n}\n* {\n  box-sizing: border-box;\n}\n.shade {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483647;\n  display: grid;\n  place-items: center;\n  background: #10182a52;\n  padding: 12px;\n}\n.shade.floating {\n  background: transparent;\n  pointer-events: none;\n  place-items: start end;\n  padding: 18px;\n}\narticle {\n  pointer-events: auto;\n  display: flex;\n  flex-direction: column;\n  max-height: calc(100dvh - 40px);\n  width: min(460px, calc(100vw - 32px));\n  border: 1px solid var(--line);\n  box-shadow:\n    0 16px 64px #12245630,\n    0 2px 8px #10264c10;\n  background: var(--bg);\n  border-radius: 18px;\n  overflow: hidden;\n}\n.floating article {\n  width: min(370px, calc(100vw - 38px));\n}\nheader,\nfooter,\n.line {\n  display: flex;\n  align-items: center;\n  gap: 9px;\n}\nheader {\n  padding: 16px 20px;\n  border-bottom: 1px solid var(--line);\n  font-size: 16px;\n  font-weight: 650;\n}\nheader::before {\n  content: 'x';\n  display: grid;\n  place-items: center;\n  color: white;\n  background: linear-gradient(135deg, #6966eb, #4838cc);\n  width: 28px;\n  height: 28px;\n  border-radius: 9px;\n  font: italic bold 22px/1 Georgia;\n}\n.floating header {\n  cursor: grab;\n  touch-action: none;\n}\nheader button {\n  margin-left: auto;\n  font-size: 20px;\n  padding: 0 8px;\n  border: none;\n}\nmain {\n  padding: 17px 20px;\n  overflow: auto;\n  overscroll-behavior: contain;\n  display: grid;\n  gap: 13px;\n  min-height: 0;\n}\nmain > * {\n  min-width: 0;\n}\nfooter {\n  padding: 13px 18px;\n  border-top: 1px solid var(--line);\n  justify-content: flex-end;\n  flex-wrap: wrap;\n}\nfooter:empty,\n.note:empty,\n[hidden] {\n  display: none !important;\n}\nbutton,\ninput,\nselect {\n  appearance: auto;\n  color: inherit;\n  font: inherit;\n  padding: 7px 11px;\n  border: 1px solid var(--line);\n  background: var(--bg);\n  border-radius: 9px;\n  min-width: 0;\n}\nbutton {\n  cursor: pointer;\n  font-weight: 550;\n}\nbutton:hover {\n  background: var(--wash);\n  border-color: var(--ring);\n}\n:focus-visible {\n  outline: 2px solid var(--ring);\n  outline-offset: 2px;\n}\nbutton:disabled {\n  opacity: 0.5;\n  cursor: not-allowed;\n}\nbutton.primary {\n  background: var(--accent);\n  color: white;\n  border-color: transparent;\n}\nbutton.primary:hover {\n  filter: brightness(1.12);\n}\n.line {\n  justify-content: space-between;\n  flex-wrap: wrap;\n  overflow-wrap: anywhere;\n}\ninput[type='checkbox'] {\n  width: 17px;\n  height: 17px;\n  accent-color: var(--accent);\n}\ninput:not([type='checkbox']) {\n  width: 100%;\n}\nselect {\n  max-width: 62%;\n}\nlabel {\n  display: grid;\n  gap: 6px;\n}\n.sub,\n.note {\n  font-size: 13px;\n  white-space: pre-line;\n  overflow-wrap: anywhere;\n  color: var(--muted);\n}\n.note {\n  margin: 0 20px 12px;\n  color: var(--ok);\n}\n.bad,\n.danger {\n  color: var(--warn);\n}\nsection {\n  background: var(--wash);\n  border-radius: 12px;\n  padding: 13px;\n  display: grid;\n  gap: 10px;\n  min-width: 0;\n  overflow-wrap: anywhere;\n}\nh3 {\n  font-size: 13px;\n  margin: 0;\n  color: var(--muted);\n  font-weight: 600;\n}\n.value {\n  font:\n    600 30px/1.35 ui-monospace,\n    Consolas,\n    monospace;\n  letter-spacing: 1px;\n  text-align: center;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  user-select: all;\n}\n.preview {\n  display: flex;\n  gap: 10px;\n  align-items: center;\n  justify-content: center;\n  min-width: 0;\n}\n.preview-options {\n  display: grid;\n  gap: 10px;\n  padding: 0;\n  margin: 0;\n  border: 0;\n  min-width: 0;\n}\nimg {\n  max-width: 100%;\n  max-height: 180px;\n  object-fit: contain;\n  border-radius: 6px;\n}\n.preview img:nth-last-child(2),\n.preview img + img {\n  max-width: 48%;\n}\nprogress {\n  width: 100%;\n  accent-color: var(--accent);\n}\n@media (prefers-color-scheme: dark) {\n  :host {\n    --bg: #1c2131;\n    --ink: #f0f3fa;\n    --muted: #b5c1d5;\n    --line: #38415a;\n    --wash: #272e42;\n    --accent: #6356dc;\n    --warn: #ff9a92;\n    --ok: #76debf;\n  }\n}\n@media (max-width: 400px) {\n  main {\n    padding: 12px;\n  }\n  footer {\n    padding: 10px;\n    gap: 6px;\n  }\n  button {\n    padding: 7px 8px;\n  }\n}\n";

  // src/panel.ts
  function element(tag, text = "", cls = "") {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function button(label, action, cls = "") {
    const b = element("button", label, cls);
    b.type = "button";
    b.onclick = action;
    return b;
  }
  function row(title, control) {
    const l = element("label", "", "line");
    l.append(element("span", title), control);
    return l;
  }
  function section(title, ...children) {
    const s = element("section");
    s.append(element("h3", title), ...children);
    return s;
  }
  function select(values, value) {
    const s = element("select");
    for (const [k, v] of Object.entries(values)) s.add(new Option(v, k, false, value === k));
    return s;
  }
  var active;
  var isOpen = () => !!active && !active.signal.aborted;
  function close() {
    active?.abort();
    active = void 0;
  }
  function layer() {
    close();
    const ctrl = active = new AbortController(), signal = ctrl.signal;
    const host = element("div");
    const root = host.attachShadow({ mode: "closed" });
    document.documentElement.append(host);
    signal.addEventListener("abort", () => host.remove(), { once: true });
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          close();
        }
      },
      { signal }
    );
    return { root, signal };
  }
  function panel(title, floating = false) {
    const { root, signal } = layer(), mask = element("div", "", floating ? "shade floating" : "shade");
    const card = element("article"), head = element("header", title), body = element("main"), foot = element("footer"), note = element("div", "", "note");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", title);
    if (!floating) card.setAttribute("aria-modal", "true");
    note.setAttribute("role", "status");
    const exit = button("×", close);
    exit.setAttribute("aria-label", t("关闭", "Close"));
    head.append(exit);
    card.append(head, body, note, foot);
    mask.append(card);
    root.append(element("style", panel_default), mask);
    mask.onclick = (e) => {
      if (e.target === mask) close();
    };
    if (floating) {
      head.onpointerdown = (e) => {
        if (e.target !== head) return;
        const box = card.getBoundingClientRect(), dx = e.clientX - box.x, dy = e.clientY - box.y;
        head.setPointerCapture(e.pointerId);
        head.onpointermove = (m) => {
          Object.assign(card.style, {
            position: "fixed",
            left: Math.max(0, Math.min(innerWidth - card.offsetWidth, m.clientX - dx)) + "px",
            top: Math.max(0, Math.min(innerHeight - card.offsetHeight, m.clientY - dy)) + "px"
          });
        };
        head.onlostpointercapture = () => {
          head.onpointermove = null;
        };
      };
    } else exit.focus();
    return {
      host: root.host,
      body,
      foot,
      signal,
      card,
      info: (msg, bad = false) => {
        note.textContent = msg;
        note.classList.toggle("bad", bad);
      }
    };
  }
  function describe(e) {
    return e instanceof Error ? e.message : String(e);
  }

  // src/rules.ts
  var RULE_KEY = "captcha_ocr_user_url_allow_deny_v2";
  var SITE_KEY = "xiaochucaptcha.pages";
  var DEFAULT_RULES = { mode: "blacklist", blacklist: [], whitelist: [] };
  var SITE_MODES = /* @__PURE__ */ new Set([
    "general",
    "numeric",
    "english",
    "alphanumeric",
    "mixed",
    "chinese",
    "math"
  ]);
  var TEXT = {
    zh: {
      title: "管理黑白名单",
      close: "关闭",
      mode: "生效模式",
      blacklist: "黑名单",
      whitelist: "白名单",
      search: "搜索规则",
      add: "添加规则",
      addCurrent: "添加当前页面",
      selected: "已选择",
      selectAll: "全选",
      clear: "清除选择",
      remove: "删除所选",
      edit: "编辑",
      removeOne: "移除",
      empty: "暂无规则",
      match: "当前页命中",
      noMatch: "未命中",
      regex: "正则",
      string: "文本",
      addTitle: "添加规则",
      editTitle: "编辑规则",
      pattern: "规则内容",
      regexToggle: "按正则匹配",
      save: "保存",
      cancel: "取消",
      invalid: "规则不能为空。",
      badRegex: "正则表达式无效。",
      duplicate: "该规则已经存在。",
      saved: "已保存",
      currentPage: "当前页面",
      allowed: "当前页面已启用",
      blocked: "当前页面已停用",
      undo: "撤销上一步",
      transfer: "导入/导出",
      transferTitle: "导入或导出本地规则",
      export: "导出配置",
      choose: "选择 JSON 文件",
      preview: "导入预览",
      merge: "合并导入",
      replace: "覆盖导入",
      noFile: "请选择 JSON 文件。",
      invalidFile: "配置文件格式不正确。",
      mergeHint: "合并会保留已有规则，并跳过重复项。",
      replaceHint: "覆盖会替换当前规则和页面开关。",
      imported: "配置已导入",
      importTitle: "导入规则",
      pages: "页面开关",
      rules: "规则"
    },
    en: {
      title: "Manage block / allow list",
      close: "Close",
      mode: "Active mode",
      blacklist: "Blocklist",
      whitelist: "Allowlist",
      search: "Search rules",
      add: "Add rule",
      addCurrent: "Add current page",
      selected: "selected",
      selectAll: "Select all",
      clear: "Clear selection",
      remove: "Remove selected",
      edit: "Edit",
      removeOne: "Remove",
      empty: "No rules yet",
      match: "Matches this page",
      noMatch: "No match",
      regex: "Regex",
      string: "Text",
      addTitle: "Add rule",
      editTitle: "Edit rule",
      pattern: "Rule",
      regexToggle: "Use regular expression",
      save: "Save",
      cancel: "Cancel",
      invalid: "Rule cannot be empty.",
      badRegex: "Invalid regular expression.",
      duplicate: "This rule already exists.",
      saved: "Saved",
      currentPage: "Current page",
      allowed: "Enabled on this page",
      blocked: "Disabled on this page",
      undo: "Undo last change",
      transfer: "Import / export",
      transferTitle: "Import or export local rules",
      export: "Export configuration",
      choose: "Choose JSON file",
      preview: "Import preview",
      merge: "Merge import",
      replace: "Replace import",
      noFile: "Choose a JSON file first.",
      invalidFile: "The configuration file is invalid.",
      mergeHint: "Merge keeps existing rules and skips duplicates.",
      replaceHint: "Replace overwrites rules and page preferences.",
      imported: "Configuration imported",
      importTitle: "Import rules",
      pages: "Page switches",
      rules: "Rules"
    }
  };
  var t2 = (en, key2) => TEXT[en ? "en" : "zh"][key2];
  function cloneBundle(bundle) {
    return JSON.parse(JSON.stringify(bundle));
  }
  function normalizePattern(value) {
    return String(value ?? "").trim().slice(0, 512);
  }
  function validRegex(value, flags = "") {
    try {
      new RegExp(value, flags);
      return true;
    } catch {
      return false;
    }
  }
  function splitRegex(value) {
    const match = value.match(/^\/([\s\S]*)\/([dgimsuvy]*)$/);
    if (match && validRegex(match[1], match[2])) return { pattern: match[1], flags: match[2] };
    return { pattern: value, flags: "" };
  }
  function normalizeEntry(item) {
    if (!item || typeof item !== "object") return null;
    const raw = item;
    const pattern = normalizePattern(raw.pattern);
    const isRegex = Boolean(raw.isRegex);
    if (!pattern) return null;
    if (!isRegex) return { pattern, isRegex: false };
    const parsed = splitRegex(pattern);
    const flags = normalizePattern(raw.flags).replace(/[^dgimsuvy]/g, "");
    const actualFlags = parsed.flags || flags;
    if (!validRegex(parsed.pattern, actualFlags)) return null;
    return { pattern: parsed.pattern, isRegex: true, ...actualFlags ? { flags: actualFlags } : {} };
  }
  function normalizeList(value) {
    if (!Array.isArray(value)) return [];
    const result = [];
    const seen = /* @__PURE__ */ new Set();
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const entry = normalizeEntry(item);
      if (!entry) continue;
      const key2 = ruleKey(entry);
      if (!seen.has(key2)) {
        seen.add(key2);
        result.push(entry);
      }
    }
    return result;
  }
  function normalizeBundle(value) {
    if (!value || typeof value !== "object") return cloneBundle(DEFAULT_RULES);
    const raw = value;
    return {
      mode: raw.mode === "whitelist" ? "whitelist" : "blacklist",
      blacklist: normalizeList(raw.blacklist),
      whitelist: normalizeList(raw.whitelist)
    };
  }
  function readBundle() {
    try {
      const raw = GM_getValue(RULE_KEY, "");
      return normalizeBundle(typeof raw === "string" ? JSON.parse(raw || "{}") : raw);
    } catch {
      return cloneBundle(DEFAULT_RULES);
    }
  }
  function writeBundle(bundle) {
    GM_setValue(RULE_KEY, JSON.stringify(normalizeBundle(bundle)));
  }
  function normalizeUrl(value) {
    try {
      const url = new URL(String(value || "").trim() || "about:blank");
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return `${url.protocol}//${url.host}${url.pathname}`;
    } catch {
      return "";
    }
  }
  function currentUrl() {
    return normalizeUrl(typeof location === "undefined" ? "" : location.href);
  }
  function matches(entry, url) {
    if (!entry.pattern || !url) return false;
    if (entry.isRegex) {
      try {
        return new RegExp(entry.pattern, entry.flags || "").test(url);
      } catch {
        return false;
      }
    }
    return url.includes(entry.pattern);
  }
  function matchingEntry(bundle, url = currentUrl()) {
    const list = bundle.mode === "whitelist" ? bundle.whitelist : bundle.blacklist;
    return list.find((entry) => matches(entry, url));
  }
  function ruleStatus() {
    const bundle = readBundle();
    const hit = matchingEntry(bundle);
    const matched = Boolean(hit);
    const allowed2 = bundle.mode === "blacklist" ? !matched : bundle.whitelist.length > 0 && matched;
    return { allowed: allowed2, mode: bundle.mode, matched, pattern: hit?.pattern || "" };
  }
  function readSites() {
    try {
      const raw = GM_getValue(SITE_KEY, "{}");
      const parsed = typeof raw === "string" ? JSON.parse(raw || "{}") : raw;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  function validSiteKey(value) {
    return normalizeUrl(value);
  }
  function normalizeSites(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const output = {};
    for (const [key2, preference] of Object.entries(value)) {
      const url = validSiteKey(key2);
      if (!url) continue;
      if (typeof preference === "boolean") output[url] = preference;
      else if (preference && typeof preference === "object") {
        const item = preference;
        const mode = String(item.mode || "");
        output[url] = { enabled: item.enabled !== false, ...SITE_MODES.has(mode) ? { mode } : {} };
      }
    }
    return output;
  }
  function writeSites(sites) {
    GM_setValue(SITE_KEY, JSON.stringify(normalizeSites(sites)));
  }
  function legacySites(data) {
    const values = {};
    let skipped = 0;
    function add(url, item) {
      if (!item || typeof item !== "object") return;
      const obj = item;
      const path = validSiteKey(url);
      if (!path || String(url).includes("*")) {
        skipped++;
        return;
      }
      const flag = obj.siteEnabled ?? obj.site_enabled;
      const mode = String(obj.captchaType ?? obj.captcha_type ?? "");
      if (flag == null && !SITE_MODES.has(mode)) return;
      values[path] = {
        enabled: flag !== false && flag !== "0" && flag !== 0,
        ...SITE_MODES.has(mode) ? { mode } : {}
      };
    }
    const rules2 = data.local_rules ?? data.localRules ?? data.page_rules ?? data.pageRules;
    if (Array.isArray(rules2)) for (const rule of rules2) add(rule?.urlPattern ?? rule?.url_pattern, rule);
    const pages = data.site_configs ?? data.siteConfigs ?? data.siteConfig;
    if (pages && typeof pages === "object")
      for (const [url, item] of Object.entries(pages)) add(url, item);
    return { values, skipped };
  }
  function esc(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }
  function styles() {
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
  function mount(root) {
    root.innerHTML = "";
    const style = document.createElement("style");
    style.textContent = styles();
    root.append(style);
    const mask = document.createElement("div");
    mask.className = "xc-mask";
    root.append(mask);
    return mask;
  }
  function button2(label, action, primary = false) {
    const el = document.createElement("button");
    el.type = "button";
    el.dataset.action = action;
    el.textContent = label;
    if (primary) el.classList.add("xc-primary");
    return el;
  }
  function ruleKey(entry) {
    return `${entry.isRegex ? "r" : "s"}:${entry.flags || ""}:${entry.pattern}`;
  }
  function displayPattern(entry) {
    return entry.isRegex && entry.flags ? `/${entry.pattern}/${entry.flags}` : entry.pattern;
  }
  function dialog(root, en, title, close2) {
    const mask = mount(root);
    const card = document.createElement("div");
    card.className = "xc-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    const head = document.createElement("div");
    head.className = "xc-head";
    const heading = document.createElement("div");
    heading.className = "xc-title";
    heading.textContent = title;
    const closeButton = button2("×", "close");
    closeButton.className = "xc-close";
    head.append(heading, closeButton);
    card.append(head);
    mask.append(card);
    const closeAll = () => {
      root.innerHTML = "";
      close2();
    };
    mask.addEventListener("click", (event) => {
      if (event.target === mask) closeAll();
    });
    closeButton.addEventListener("click", closeAll);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeAll();
      }
    });
    return card;
  }
  function editDialog(root, en, initial, onSave, onClose) {
    const card = dialog(root, en, t2(en, initial ? "editTitle" : "addTitle"), onClose);
    const body = document.createElement("div");
    body.className = "xc-scroll";
    const field = document.createElement("label");
    field.className = "xc-field";
    const name = document.createElement("span");
    name.textContent = t2(en, "pattern");
    const input = document.createElement("input");
    input.className = "xc-input";
    input.value = initial ? displayPattern(initial) : "";
    input.maxLength = 512;
    field.append(name, input);
    const check = document.createElement("label");
    check.className = "xc-check";
    const toggle2 = document.createElement("input");
    toggle2.type = "checkbox";
    toggle2.checked = Boolean(initial?.isRegex);
    check.append(toggle2, document.createTextNode(t2(en, "regexToggle")));
    body.append(field, check);
    const note = document.createElement("div");
    note.className = "xc-note";
    note.textContent = en ? "Plain text matches by inclusion. Regex is evaluated against protocol, host and pathname." : "普通文本按包含匹配。正则会匹配协议、主机和路径。";
    body.append(note);
    const footer = document.createElement("div");
    footer.className = "xc-footer";
    const cancel = button2(t2(en, "cancel"), "cancel");
    const save = button2(t2(en, "save"), "save", true);
    footer.append(cancel, save);
    card.append(body, footer);
    input.focus();
    const close2 = () => {
      root.innerHTML = "";
      onClose();
    };
    cancel.addEventListener("click", close2);
    save.addEventListener("click", () => {
      const pattern = normalizePattern(input.value);
      if (!pattern) {
        input.setCustomValidity(t2(en, "invalid"));
        input.reportValidity();
        return;
      }
      const entry = normalizeEntry({ pattern, isRegex: toggle2.checked });
      if (!entry) {
        input.setCustomValidity(toggle2.checked ? t2(en, "badRegex") : t2(en, "invalid"));
        input.reportValidity();
        return;
      }
      input.setCustomValidity("");
      onSave(entry);
      close2();
    });
  }
  function saveRule(bundle, list, entry, index = -1) {
    const next = cloneBundle(bundle);
    const target = next[list];
    const key2 = ruleKey(entry);
    if (target.some((item, i) => i !== index && ruleKey(item) === key2)) return null;
    if (index < 0) target.push(entry);
    else target[index] = entry;
    return next;
  }
  function openRules(root, en, changed2, close2, previousRules = null) {
    const card = dialog(root, en, t2(en, "title"), close2);
    const toolbar = document.createElement("div");
    toolbar.className = "xc-toolbar";
    const search = document.createElement("input");
    search.className = "xc-search";
    search.placeholder = t2(en, "search");
    search.setAttribute("aria-label", t2(en, "search"));
    const add = button2(t2(en, "add"), "add", true);
    const current2 = button2(t2(en, "addCurrent"), "current");
    const transfer = button2(t2(en, "transfer"), "transfer");
    const undo = button2(t2(en, "undo"), "undo");
    undo.disabled = true;
    toolbar.append(search, add, current2, transfer, undo);
    card.append(toolbar);
    const tabs = document.createElement("div");
    tabs.className = "xc-tabs";
    const modeSelect = document.createElement("select");
    modeSelect.className = "xc-input";
    modeSelect.style.width = "auto";
    modeSelect.innerHTML = `<option value="blacklist">${esc(t2(en, "blacklist"))}</option><option value="whitelist">${esc(t2(en, "whitelist"))}</option>`;
    const selectAll = button2(t2(en, "selectAll"), "all");
    const clear = button2(t2(en, "clear"), "clear");
    const remove = button2(t2(en, "remove"), "remove");
    remove.disabled = true;
    tabs.append(modeSelect, selectAll, clear, remove);
    card.append(tabs);
    const status = document.createElement("div");
    status.className = "xc-status";
    const scroll = document.createElement("div");
    scroll.className = "xc-scroll";
    card.append(status, scroll);
    let bundle = readBundle();
    let list = bundle.mode;
    const selected = /* @__PURE__ */ new Set();
    let visibleEntries = [];
    let query = "";
    let undoBundle = previousRules;
    const reopen = () => {
      root.innerHTML = "";
      openRules(root, en, changed2, close2, undoBundle);
    };
    const commit = (next, previous = bundle) => {
      undoBundle = cloneBundle(previous);
      writeBundle(next);
      changed2();
      refresh();
    };
    const refresh = () => {
      bundle = readBundle();
      modeSelect.value = list;
      const needle = query.toLowerCase();
      visibleEntries = bundle[list].filter(
        (entry) => displayPattern(entry).toLowerCase().includes(needle)
      );
      const hit = matchingEntry(bundle);
      status.textContent = `${bundle.mode === "blacklist" ? t2(en, "blacklist") : t2(en, "whitelist")} · ${bundle[list].length} · ${hit ? `${t2(en, "match")}：${displayPattern(hit)}` : t2(en, "noMatch")}`;
      undo.disabled = !undoBundle;
      scroll.innerHTML = "";
      if (!visibleEntries.length) {
        const empty = document.createElement("div");
        empty.className = "xc-empty";
        empty.textContent = t2(en, "empty");
        scroll.append(empty);
        remove.disabled = true;
        return;
      }
      for (const entry of visibleEntries) {
        const key2 = ruleKey(entry);
        const row2 = document.createElement("div");
        row2.className = "xc-row";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.checked = selected.has(key2);
        check.addEventListener("change", () => {
          check.checked ? selected.add(key2) : selected.delete(key2);
          remove.disabled = selected.size === 0;
        });
        const text = document.createElement("div");
        text.className = "xc-rule";
        text.textContent = displayPattern(entry);
        const small = document.createElement("small");
        small.textContent = entry.isRegex ? t2(en, "regex") : t2(en, "string");
        if (matches(entry, currentUrl())) {
          small.textContent += ` · ${t2(en, "match")}`;
          small.className = "xc-hit";
        }
        text.append(small);
        const actions = document.createElement("div");
        actions.className = "xc-actions";
        const edit = button2(t2(en, "edit"), "edit");
        const del = button2(t2(en, "removeOne"), "removeOne");
        edit.addEventListener(
          "click",
          () => editDialog(
            root,
            en,
            entry,
            (next) => {
              const index = bundle[list].findIndex((item) => ruleKey(item) === key2);
              const changedBundle = saveRule(bundle, list, next, index);
              if (!changedBundle) {
                alert(t2(en, "duplicate"));
                return;
              }
              commit(changedBundle);
            },
            reopen
          )
        );
        del.addEventListener("click", () => {
          const changedBundle = cloneBundle(bundle);
          changedBundle[list] = changedBundle[list].filter((item) => ruleKey(item) !== key2);
          selected.delete(key2);
          commit(changedBundle);
        });
        actions.append(edit, del);
        row2.append(check, text, actions);
        scroll.append(row2);
      }
      remove.disabled = selected.size === 0;
    };
    search.addEventListener("input", () => {
      query = search.value.trim();
      refresh();
    });
    modeSelect.addEventListener("change", () => {
      const next = cloneBundle(bundle);
      next.mode = modeSelect.value === "whitelist" ? "whitelist" : "blacklist";
      list = next.mode;
      selected.clear();
      commit(next);
    });
    selectAll.addEventListener("click", () => {
      visibleEntries.forEach((entry) => selected.add(ruleKey(entry)));
      refresh();
    });
    clear.addEventListener("click", () => {
      selected.clear();
      refresh();
    });
    remove.addEventListener("click", () => {
      if (!selected.size) return;
      const next = cloneBundle(bundle);
      next[list] = next[list].filter((entry) => !selected.has(ruleKey(entry)));
      selected.clear();
      commit(next);
    });
    undo.addEventListener("click", () => {
      if (!undoBundle) return;
      const previous = undoBundle;
      undoBundle = null;
      writeBundle(previous);
      list = previous.mode;
      selected.clear();
      changed2();
      refresh();
    });
    add.addEventListener(
      "click",
      () => editDialog(
        root,
        en,
        void 0,
        (entry) => {
          const next = saveRule(bundle, list, entry);
          if (!next) {
            alert(t2(en, "duplicate"));
            return;
          }
          commit(next);
        },
        reopen
      )
    );
    current2.addEventListener("click", () => {
      const url = currentUrl();
      if (!url) return;
      const next = saveRule(bundle, list, { pattern: url, isRegex: false });
      if (!next) {
        alert(t2(en, "duplicate"));
        return;
      }
      commit(next);
    });
    transfer.addEventListener("click", () => openTransfer(root, en, changed2, reopen));
    refresh();
  }
  function openTransfer(root, en, changed2, close2) {
    const card = dialog(root, en, t2(en, "transferTitle"), close2);
    const body = document.createElement("div");
    body.className = "xc-scroll";
    const exportButton = button2(t2(en, "export"), "export", true);
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.className = "xc-input";
    const preview2 = document.createElement("pre");
    preview2.className = "xc-preview";
    preview2.textContent = t2(en, "choose");
    const mergeHint = document.createElement("div");
    mergeHint.className = "xc-note";
    mergeHint.textContent = t2(en, "mergeHint");
    const merge = button2(t2(en, "merge"), "merge", true);
    const replace = button2(t2(en, "replace"), "replace");
    const undo = button2(t2(en, "undo"), "undo");
    merge.disabled = true;
    replace.disabled = true;
    undo.disabled = true;
    body.append(exportButton, document.createElement("hr"), input, preview2, mergeHint);
    const footer = document.createElement("div");
    footer.className = "xc-footer";
    const cancel = button2(t2(en, "cancel"), "cancel");
    cancel.onclick = close2;
    footer.append(merge, replace, undo, cancel);
    card.append(body, footer);
    let imported = null;
    let previous = null;
    const exportData = () => {
      const payload = {
        format: "xiaochucaptcha-rules",
        version: 2,
        exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
        rules: readBundle(),
        sites: normalizeSites(readSites())
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const anchor = document.createElement("a");
      anchor.href = URL.createObjectURL(blob);
      anchor.download = "xiaochucaptcha-rules.json";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1e3);
    };
    exportButton.addEventListener("click", exportData);
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        if (file.size > 2 * 1024 * 1024) throw new Error();
        const data = JSON.parse(await file.text());
        const rawRules = data.urlAllowDenyLists || data.rules;
        if (!rawRules || !Array.isArray(rawRules.blacklist) || !Array.isArray(rawRules.whitelist) || !["whitelist", "blacklist"].includes(rawRules.mode || "") || [...rawRules.blacklist, ...rawRules.whitelist].some(
          (entry) => typeof entry?.pattern !== "string" || entry.pattern.length > 512 || !normalizeEntry(entry)
        ))
          throw new Error();
        const rules2 = normalizeBundle(rawRules);
        const old = legacySites(data);
        const sites = { ...old.values, ...normalizeSites(data.sites || data.pages || {}) };
        imported = { rules: rules2, sites };
        preview2.textContent = `${t2(en, "rules")}：${rules2.blacklist.length + rules2.whitelist.length}
${t2(en, "pages")}：${Object.keys(sites).length}
${JSON.stringify(rules2, null, 2)}`;
        merge.disabled = false;
        if (old.skipped || data.local_rules || data.site_configs || data.quota_config) {
          preview2.textContent += (en ? "\nIgnored page bindings, credentials and wildcard preferences. Skipped URLs: " : "\n不导入元素绑定、凭据及通配网址偏好。跳过网址数 ") + old.skipped;
        }
        replace.disabled = false;
      } catch {
        imported = null;
        preview2.textContent = t2(en, "invalidFile");
        merge.disabled = true;
        replace.disabled = true;
      }
    });
    const finish = (mode) => {
      if (!imported) return;
      previous = { rules: readBundle(), sites: readSites() };
      if (mode === "replace") {
        writeBundle(imported.rules);
        writeSites(imported.sites);
      } else {
        const current2 = readBundle();
        const merged = {
          mode: current2.mode,
          blacklist: normalizeList([...current2.blacklist, ...imported.rules.blacklist]),
          whitelist: normalizeList([...current2.whitelist, ...imported.rules.whitelist])
        };
        writeBundle(merged);
        writeSites({ ...imported.sites, ...readSites() });
      }
      changed2();
      preview2.textContent = t2(en, "imported");
      merge.disabled = true;
      replace.disabled = true;
      undo.disabled = false;
    };
    merge.addEventListener("click", () => finish("merge"));
    replace.addEventListener("click", () => finish("replace"));
    undo.addEventListener("click", () => {
      if (!previous) return;
      writeBundle(previous.rules);
      writeSites(previous.sites);
      previous = null;
      undo.disabled = true;
      preview2.textContent = t2(en, "undo");
      changed2();
    });
  }
  function clearRules() {
    GM_deleteValue(RULE_KEY);
    GM_deleteValue(SITE_KEY);
  }

  // src/settings.ts
  function modePicker(current2, available = Object.keys(modes)) {
    return select(
      Object.fromEntries(
        Object.entries(modes).filter(([k]) => available.includes(k)).map(([k, v]) => [k, t(...v)])
      ),
      current2
    );
  }
  function toggle(checked) {
    const box = element("input");
    box.type = "checkbox";
    box.checked = checked;
    return box;
  }
  function secret(placeholder) {
    const field = element("input");
    field.type = "password";
    field.autocomplete = "off";
    field.placeholder = placeholder;
    field.maxLength = 256;
    return field;
  }
  function rules(changed2, transfer = false) {
    const { root } = layer();
    (transfer ? openTransfer : openRules)(root, english(), changed2, close);
  }
  function settings(changed2, diagnose2, remaining) {
    const p = panel(t("设置与诊断", "Settings & diagnostics")), origin = scope();
    const state = site(), enabled = toggle(state.enabled), mode = modePicker(state.mode, cached()?.modes);
    const language = select({ zh: "简体中文", en: "English" }, english() ? "en" : "zh");
    const showTime = toggle(read("timing", "yes") === "yes");
    const auto = toggle(read("auto", "yes") === "yes");
    const delay = select(
      {
        "0": t("手动关闭", "Manual"),
        "5": t("5 秒", "5 seconds"),
        "15": t("15 秒", "15 seconds"),
        "30": t("30 秒", "30 seconds")
      },
      read("delay", "0")
    );
    const address = element("input");
    address.type = "url";
    address.placeholder = SERVER_EXAMPLE;
    address.autocomplete = "off";
    address.spellcheck = false;
    address.value = server();
    address.setAttribute("aria-label", t("设置识别服务器地址", "Set recognition server"));
    const apiKey = secret(
      key() ? t("已保存 · 留空保留", "Saved · leave blank to keep") : t("粘贴客户端 API Key", "Paste client API key")
    );
    const quota = secret(t("留空保留", "Leave blank to keep"));
    quota.maxLength = 128;
    const quotaRow = row(t("额度码", "Quota code"), quota);
    quotaRow.hidden = !cached()?.features.quotaCode;
    const status = element(
      "div",
      key() ? t("已配置密钥", "Key saved") : t(
        "填写你自己的服务地址和客户端 API Key，再选择「保存并诊断」。",
        "Enter your service address and client API key, then select Save & check."
      ),
      "sub"
    );
    const reason = element(
      "div",
      ruleStatus().allowed ? "" : t("名单已停用此网址，请检查黑白名单。", "Blocked by the current URL list."),
      "sub"
    );
    const clear = button(t("清除当前凭据", "Clear credentials"), () => {
      if (scope() !== origin || !confirm(t("清除当前地址的密钥和额度码？", "Clear credentials for this address?")))
        return;
      saveSecret("apiKey", server(), "");
      saveSecret("quota", server(), "");
      invalidate();
      changed2();
      settings(changed2, diagnose2);
    });
    address.oninput = () => {
      apiKey.value = "";
      quota.value = "";
      quotaRow.hidden = true;
      apiKey.placeholder = t("更换地址后请单独配置密钥", "Use a separate key for this address");
      status.textContent = t(
        "使用你自己的 HTTPS 服务；本机调试可用 HTTP。密钥按地址保存。",
        "Use your own HTTPS service, or HTTP on localhost. Keys are stored per address."
      );
      clear.hidden = true;
    };
    const reset = button(
      t("清除脚本本地数据", "Clear local data"),
      () => {
        if (!confirm(
          t("清除所有网址设置、名单、密钥及本地偏好？", "Clear all preferences, lists and keys?")
        ))
          return;
        for (const k of GM_listValues())
          if (k.startsWith("xiaochucaptcha.") || [langKey, serverKey].includes(k)) GM_deleteValue(k);
        clearRules();
        invalidate();
        changed2();
        close();
      },
      "danger"
    );
    const save = (check = false) => {
      if (origin !== scope())
        return p.info(
          t(
            "页面或连接已变更，请重新打开设置。",
            "Reopen settings after changing pages or connections."
          ),
          true
        );
      const next = normalize(address.value);
      if (!next)
        return p.info(
          t(
            "请输入 HTTPS 服务地址，可指定端口；HTTP 仅支持本机地址，不包含路径或登录信息。",
            "Enter an HTTPS service origin, or HTTP localhost, without a path or login details."
          ),
          true
        );
      if (apiKey.value.trim() && !/^[!-~]+$/.test(apiKey.value.trim()))
        return p.info(t("请检查密钥，不应包含空格或换行。", "Remove whitespace from the key."), true);
      GM_setValue(serverKey, next);
      if (apiKey.value.trim()) saveSecret("apiKey", next, apiKey.value);
      if (!quotaRow.hidden && quota.value.trim()) saveSecret("quota", next, quota.value);
      GM_setValue(langKey, language.value);
      GM_setValue(
        pagesKey,
        JSON.stringify({
          ...siteMap(),
          [page()]: { enabled: enabled.checked, mode: mode.value || state.mode }
        })
      );
      write("timing", showTime.checked ? "yes" : "no");
      write("auto", auto.checked ? "yes" : "no");
      write("delay", delay.value);
      invalidate();
      changed2();
      close();
      if (check) diagnose2();
    };
    p.body.append(
      section(
        t("当前网站", "Current page"),
        element("div", page(), "sub"),
        row(t("启用当前网址", "Enable this URL"), enabled),
        reason,
        row(t("默认识别类型", "Preferred mode"), mode)
      ),
      section(
        t("通用设置", "Preferences"),
        row(t("语言", "Language"), language),
        row(t("自动识别并填入验证码", "Automatically recognize and fill captchas"), auto),
        element(
          "div",
          t(
            "默认开启。自动处理可确定的图片验证码，不自动提交表单。",
            "Enabled by default. Recognizes matching image captchas without submitting forms."
          ),
          "sub"
        ),
        row(t("显示处理耗时", "Show duration"), showTime),
        row(t("结果自动隐藏", "Hide results"), delay)
      ),
      section(
        t("服务设置", "Connection"),
        status,
        row(t("服务器地址", "Server"), address),
        row("API Key", apiKey),
        quotaRow,
        clear
      ),
      section(
        t("本地规则", "Local rules"),
        button(t("管理黑白名单", "Manage lists"), () => rules(changed2)),
        button(t("导入或导出本地规则", "Import or export rules"), () => rules(changed2, true))
      ),
      section(
        "xiaochucaptcha v9.3.0",
        button(t("诊断与检查版本", "Diagnostics & updates"), diagnose2),
        reset
      )
    );
    if (!key()) {
      clear.hidden = true;
      p.body.prepend(status.parentElement);
      if (!server()) address.focus();
      else apiKey.focus();
    }
    p.foot.append(
      button(t("取消", "Cancel"), close),
      button(t("保存并诊断", "Save & check"), () => save(true)),
      button(t("保存", "Save"), () => save(), "primary")
    );
    if (key())
      capabilities(false, p.signal).then((c) => {
        if (p.signal.aborted || address.value !== server()) return;
        quotaRow.hidden = !c.features.quotaCode;
        status.textContent = t("已连接", "Connected") + " · v" + c.serviceVersion + (c.limits.dailyLimit ? " · " + t("每日额度 ", "Daily limit ") + c.limits.dailyLimit + (remaining != null ? t("  剩余 ", "  Remaining ") + remaining : "") : "");
        if (c.modes.length) {
          const next = modePicker(mode.value, c.modes), v = next.value;
          mode.replaceChildren(...Array.from(next.options));
          mode.value = v;
        }
      }).catch((e) => {
        if (!p.signal.aborted) status.textContent = describe(e);
      });
  }
  async function diagnostics(configure2) {
    const p = panel(t("常见问题与诊断", "FAQ & Diagnosis"));
    const status = element("div", t("正在连接…", "Connecting…"));
    p.body.append(section(server(), status));
    p.foot.append(
      button(t("连接设置", "Settings"), configure2),
      button(t("重新检查", "Check again"), () => diagnostics(configure2), "primary")
    );
    try {
      const caps = await capabilities(true, p.signal);
      const r = ruleStatus();
      const yn = (ok) => ok ? t("已启用", "Enabled") : t("未启用", "Disabled");
      status.textContent = t("已连接", "Connected") + " · API v" + caps.apiVersion;
      p.body.append(
        section(
          "xiaochucaptcha 9.3.0",
          row(t("服务端", "Server"), element("span", "v" + caps.serviceVersion)),
          row(t("文字识别", "OCR"), element("span", yn(caps.features.ocr))),
          row(t("双图分析", "Image pair"), element("span", yn(caps.features.imagePair))),
          row(t("当前网址", "This URL"), element("span", yn(r.allowed && site().enabled))),
          element(
            "div",
            r.pattern ? t("命中规则 ", "Matched ") + r.pattern : t("未命中名单规则", "No matching rule"),
            "sub"
          ),
          element(
            "div",
            t("请求上限 ", "Request limit ") + caps.limits.maxBodyBytes / 1048576 + " MiB · " + caps.limits.maxPixels + " px",
            "sub"
          )
        )
      );
      if (newer(caps.clientVersion, "9.3.0")) {
        const link = element("a", t("安装新版 ", "Install ") + caps.clientVersion);
        link.href = server() + "/userscript/xiaochucaptcha.user.js";
        link.target = "_blank";
        link.rel = "noopener";
        p.body.append(link);
      }
      const health = await request(
        "/api/userscript/health",
        void 0,
        8e3,
        p.signal
      );
      p.body.append(row(t("记录存储", "Storage"), element("span", yn(!!health.storage))));
    } catch (e) {
      p.info(describe(e), true);
      status.textContent = t(
        "请检查连接、版本与 API Key。",
        "Check connection, versions and API key."
      );
    }
  }

  // src/fields.ts
  function usableField(node) {
    return (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement && ["text", "search", "tel", "url", "email", "number"].includes(node.type)) && node.isConnected && node.ownerDocument === document && !node.readOnly && !node.matches(":disabled");
  }
  function fillField(field, value, focus = true) {
    if (!value || !usableField(field)) return false;
    try {
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setValue = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (!setValue) return false;
      const previous = field.value;
      setValue.call(field, value);
      if (field.value !== value) {
        setValue.call(field, previous);
        return false;
      }
      field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      if (!usableField(field) || field.value !== value) return false;
      if (focus) field.focus();
      return true;
    } catch {
      return false;
    }
  }

  // src/auto.ts
  var captchaHint = /captcha|vcode|verify[\s_-]*code|verification[\s_-]*code|check[\s_-]*code|valid[\s_-]*code|auth[\s_-]*code|seccode|security[\s_-]*code|image[\s_-]*code|验证码|校验码|图形验证|text from (?:the )?image/i;
  var decoration = /logo|avatar|favicon|qr[\s_-]*code|二维码|\bicon\b|banner/i;
  function visible(node) {
    if (!node.isConnected || !node.getClientRects().length) return false;
    const style = getComputedStyle(node);
    return style.visibility !== "hidden" && style.visibility !== "collapse" && style.opacity !== "0";
  }
  function hint(node) {
    return ["id", "class", "name", "alt", "title", "placeholder", "aria-label", "src"].map((name) => {
      const value = node.getAttribute(name) || "";
      if (name !== "src") return value.slice(0, 256);
      try {
        const url = new URL(value, location.href);
        return ["http:", "https:"].includes(url.protocol) ? url.pathname.slice(0, 256) : "";
      } catch {
        return "";
      }
    }).join(" ");
  }
  function fieldHint(field) {
    const labels = Array.from(field.labels || []).map((label) => label.textContent || "");
    const named = (field.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id ? document.getElementById(id)?.textContent || "" : "");
    return [hint(field), ...labels, ...named].join(" ").slice(0, 2e3);
  }
  function proximity(image, field) {
    const a = image.getBoundingClientRect(), b = field.getBoundingClientRect();
    const dx = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
    const dy = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
    const distance = Math.hypot(dx, dy);
    if (distance > 300) return;
    let parent = image.parentElement;
    for (let depth = 0; parent && depth < 5; depth++, parent = parent.parentElement) {
      if (parent === document.body || parent === document.documentElement) break;
      if (parent.contains(field)) return { distance, depth };
    }
    if (image.parentElement === field.parentElement && distance < 120) return { distance, depth: 4 };
  }
  function pairs() {
    const fields = Array.from(document.querySelectorAll("input,textarea")).filter((node) => usableField(node) && visible(node)).slice(0, 100).filter((field) => {
      if (field instanceof HTMLInputElement && ["email", "url", "search"].includes(field.type))
        return false;
      const text = fieldHint(field);
      return captchaHint.test(text) || !/password|username|account|e-?mail|phone|mobile|search|用户名|手机号|邮箱|搜索/i.test(text);
    });
    if (!fields.length) return [];
    const proposed = [];
    for (const image of Array.from(document.querySelectorAll("img,canvas")).slice(0, 200)) {
      if (!(image instanceof HTMLImageElement || image instanceof HTMLCanvasElement) || !visible(image))
        continue;
      const rect = image.getBoundingClientRect(), text = hint(image);
      if (rect.width < 35 || rect.width > 650 || rect.height < 15 || rect.height > 250 || rect.width / rect.height > 14 || decoration.test(text))
        continue;
      if (image instanceof HTMLImageElement && (!image.complete || !image.naturalWidth)) continue;
      const imageMatch = captchaHint.test(text);
      const candidates = [];
      for (const field of fields) {
        const fieldMatch = captchaHint.test(fieldHint(field));
        if (!imageMatch && !fieldMatch) continue;
        const near = proximity(image, field);
        if (!near) continue;
        candidates.push({
          image,
          field,
          score: (imageMatch ? 6 : 0) + (fieldMatch ? 6 : 0) + 5 - near.depth * 0.8 - near.distance / 100
        });
      }
      candidates.sort((a, b) => b.score - a.score);
      if (candidates[0]?.score >= 7 && (!candidates[1] || candidates[0].score - candidates[1].score > 1.1))
        proposed.push(candidates[0]);
    }
    return proposed.filter(
      (pair) => !proposed.some(
        (other) => other !== pair && other.field === pair.field && other.score >= pair.score - 1.1
      )
    );
  }
  function capture(image) {
    if (image instanceof HTMLImageElement) return fromPage(image);
    if (!image.width || !image.height || image.width * image.height > 16e6)
      throw new Error("Invalid canvas dimensions");
    return image.toDataURL("image/png");
  }
  function automaticRecognition(onResult, manual) {
    let stopped = true, timer, poll;
    let active2, attempts = [], signature = "";
    let unreadable = /* @__PURE__ */ new WeakMap();
    const filled = /* @__PURE__ */ new WeakMap();
    let host, message;
    let hideNotice;
    let noticePending = false;
    const clearNotice = () => {
      clearTimeout(hideNotice);
      host?.remove();
      host = void 0;
      message = void 0;
      noticePending = false;
    };
    const notify = (text, pending = false) => {
      if (!host) {
        host = document.createElement("div");
        host.setAttribute("data-xiaochucaptcha-status", "");
        const root = host.attachShadow({ mode: "closed" });
        const style = document.createElement("style");
        style.textContent = ":host{all:initial;position:fixed;bottom:18px;right:18px;z-index:2147483646;max-width:min(420px,calc(100vw - 36px));font:14px/1.6 system-ui;color:#172035}section{padding:12px 16px;border:1px solid #dfe4f1;background:#fff;border-radius:12px;box-shadow:0 5px 25px #17203526}button{margin-left:10px;color:#5147d8;background:none;border:0;cursor:pointer;font:inherit}";
        const box = document.createElement("section");
        box.setAttribute("role", "status");
        message = document.createElement("span");
        const help = document.createElement("button");
        help.type = "button";
        help.textContent = t("手动辅助识别", "Manual recognition");
        help.onclick = () => {
          clearNotice();
          manual();
        };
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.textContent = "×";
        dismiss.setAttribute("aria-label", t("关闭提示", "Dismiss"));
        dismiss.onclick = clearNotice;
        box.append(message, help, dismiss);
        root.append(style, box);
        document.documentElement.append(host);
      }
      message.textContent = text;
      noticePending = pending;
      clearTimeout(hideNotice);
      if (!pending) hideNotice = window.setTimeout(clearNotice, 7e3);
    };
    const enabled = () => read("auto", "yes") === "yes" && !!key() && site().enabled && ruleStatus().allowed;
    const writable = (field, origin) => !field.value || filled.get(field)?.origin === origin && filled.get(field)?.value === field.value;
    const cancel = () => {
      const job = active2;
      active2 = void 0;
      if (job) {
        job.cancelled = true;
        job.controller.abort();
      }
    };
    const schedule = () => {
      if (stopped || timer !== void 0) return;
      timer = window.setTimeout(() => {
        timer = void 0;
        scan();
      }, 180);
    };
    const current2 = (job) => !job.controller.signal.aborted && active2 === job && !stopped && enabled() && !isOpen() && scope() === job.origin && site().mode === job.mode;
    const sameImage = (job) => {
      try {
        return pairs().some((pair) => pair.image === job.image && pair.field === job.field) && capture(job.image) === job.data;
      } catch {
        return false;
      }
    };
    async function recognize(job) {
      try {
        const c = await capabilities(false, job.controller.signal);
        if (!current2(job) || !sameImage(job)) return;
        if (!c.features.ocr) throw new Error("OCR unavailable");
        await validate([job.data], c);
        if (!current2(job) || !sameImage(job)) return;
        const mode = c.modes.includes(job.mode) ? job.mode : c.modes[0];
        if (!mode) throw new Error("No supported mode");
        if (job.submittedMode && job.submittedMode !== mode)
          job.requestId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
        job.submittedMode = mode;
        const result = await submit([job.data], mode, job.requestId, c, job.controller.signal);
        if (!current2(job) || !sameImage(job)) return;
        onResult({ origin: job.origin, images: [job.data], mode, result });
        if (!result.result) {
          notify(
            t("未识别到文字，可使用手动辅助识别。", "No text recognized. Try manual recognition.")
          );
        } else if (job.field.value !== job.value || !writable(job.field, job.origin)) {
          notify(
            t("输入框内容已改变，已保留你的输入。", "Kept your input because the field changed.")
          );
        } else if (fillField(job.field, result.result, false)) {
          filled.set(job.field, { origin: job.origin, value: result.result });
          notify(t("验证码已自动填入，未提交表单。", "Captcha filled. Form not submitted."));
        } else {
          notify(
            t(
              "无法自动填入，可从更多识别工具复制最近结果。",
              "Could not fill. Copy the recent result from More tools."
            )
          );
        }
      } catch (error) {
        if (current2(job))
          notify(
            t(
              "自动识别失败，可使用手动辅助识别。",
              "Automatic recognition failed. Try manual recognition."
            )
          );
      } finally {
        if (active2 === job) {
          if (isOpen()) job.cancelled = true;
          active2 = void 0;
          schedule();
        }
      }
    }
    function scan() {
      if (stopped) return;
      const next = [scope(), site().mode, enabled()].join("\n");
      if (signature !== next) {
        cancel();
        attempts = [];
        unreadable = /* @__PURE__ */ new WeakMap();
        signature = next;
      }
      if (!enabled() || isOpen()) {
        cancel();
        clearNotice();
        return;
      }
      const origin = scope(), mode = site().mode;
      const found = pairs().filter((pair2) => writable(pair2.field, origin));
      const available = [];
      for (const pair2 of found) {
        const source = pair2.image instanceof HTMLImageElement ? pair2.image.currentSrc || pair2.image.src : "";
        const identity = [source, pair2.image.width, pair2.image.height].join(":");
        if (unreadable.get(pair2.image) === identity) continue;
        try {
          available.push({ ...pair2, data: capture(pair2.image) });
        } catch {
          unreadable.set(pair2.image, identity);
          notify(
            t(
              "无法读取验证码图片，可使用手动辅助识别或粘贴截图。",
              "Cannot read the captcha image. Use manual recognition or paste a screenshot."
            )
          );
        }
      }
      if (active2 && (!current2(active2) || !available.some(
        (pair2) => pair2.image === active2.image && pair2.field === active2.field && pair2.data === active2.data
      ))) {
        cancel();
        clearNotice();
      }
      if (active2) return;
      const pair = available.find(
        (candidate) => !attempts.some(
          (attempt) => attempt.origin === origin && attempt.mode === mode && attempt.field === candidate.field && attempt.data === candidate.data && !attempt.cancelled
        )
      );
      if (!pair) {
        if (noticePending) clearNotice();
        return;
      }
      const reusable = attempts.find(
        (attempt) => attempt.origin === origin && attempt.mode === mode && attempt.field === pair.field && attempt.data === pair.data && attempt.cancelled && Date.now() - attempt.created < 24e4
      );
      attempts = attempts.filter(
        (attempt) => !(attempt.origin === origin && attempt.mode === mode && attempt.field === pair.field && attempt.data === pair.data)
      );
      const job = {
        ...pair,
        origin,
        mode,
        requestId: reusable?.requestId || Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
        created: reusable?.created || Date.now(),
        submittedMode: reusable?.submittedMode,
        value: pair.field.value,
        controller: new AbortController()
      };
      attempts.push(job);
      if (attempts.length > 32) attempts.shift();
      active2 = job;
      notify(t("正在自动识别验证码…", "Recognizing captcha…"), true);
      void recognize(job);
    }
    const observer = new MutationObserver(schedule);
    document.addEventListener("load", schedule, true);
    document.addEventListener(
      "input",
      (event) => {
        if (event.isTrusted && usableField(event.target)) filled.delete(event.target);
        schedule();
      },
      true
    );
    const stop = () => {
      stopped = true;
      cancel();
      clearNotice();
      clearTimeout(timer);
      timer = void 0;
      clearInterval(poll);
      poll = void 0;
      observer.disconnect();
    };
    const refresh = () => {
      cancel();
      clearNotice();
      if (stopped) {
        stopped = false;
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true
        });
        poll = window.setInterval(schedule, 1200);
      }
      schedule();
    };
    refresh();
    return { refresh, stop };
  }

  // src/main.ts
  var last;
  var automatic;
  var current = () => last?.origin === scope() ? last : void 0;
  var configure = () => settings(changed, diagnose, current()?.result.daily_request_remaining);
  var diagnose = () => diagnostics(configure);
  function changed() {
    last = void 0;
    menus();
    automatic?.refresh();
  }
  function problem(error, retry) {
    const p = panel("xiaochucaptcha");
    p.info(describe(error), true);
    p.foot.append(
      button(t("设置与诊断", "Settings & diagnostics"), configure),
      button(t("诊断", "Diagnosis"), diagnose)
    );
    if (retry) p.foot.append(button(t("重试", "Retry"), retry, "primary"));
  }
  function allowed(origin) {
    if (origin !== scope())
      throw new Error(
        t("页面或连接已改变，请重新选择。", "Page or connection changed. Select again.")
      );
    if (!site().enabled || !ruleStatus().allowed)
      throw new Error(
        t("此网址已停用，请检查当前网站设置和黑白名单。", "Disabled by page settings or URL list.")
      );
  }
  function start(action) {
    const origin = scope();
    try {
      allowed(origin);
      if (!key()) return configure();
      action(origin);
    } catch (e) {
      problem(e);
    }
  }
  function local(count) {
    start((origin) => {
      const p = panel(count === 2 ? t("双图分析", "Image pair") : t("本地图片", "Local image"));
      const choose = () => pick(
        count,
        async (files) => {
          try {
            const imgs = await Promise.all(files.map(loadFile));
            if (!p.signal.aborted) preview(origin, imgs);
          } catch (e) {
            p.info(describe(e), true);
          }
        },
        (e) => p.info(describe(e), true)
      );
      p.body.append(
        element(
          "div",
          count === 2 ? t("选择两张图片，在预览中确认先后顺序。", "Choose two images and check the order.") : t("支持 PNG、JPEG、WebP、GIF 和 BMP", "PNG, JPEG, WebP, GIF or BMP"),
          "sub"
        )
      );
      p.foot.append(
        button(t("取消", "Cancel"), close),
        button(t("选择图片", "Choose images"), choose, "primary")
      );
      choose();
    });
  }
  function clipboard() {
    start((origin) => {
      const p = panel(t("粘贴图片", "Paste image"));
      const area = element(
        "section",
        t(
          "在此按 Ctrl + V 粘贴一张图片，预览后再提交。",
          "Press Ctrl + V here. Review before sending."
        )
      );
      area.tabIndex = 0;
      p.body.append(area);
      area.focus();
      area.onpaste = async (e) => {
        e.stopPropagation();
        e.preventDefault();
        const file = e.clipboardData?.files[0];
        if (!file) return p.info(t("剪贴板里没有图片。", "No image in clipboard."), true);
        try {
          const img = await loadFile(file);
          if (!p.signal.aborted) preview(origin, [img]);
        } catch (e2) {
          p.info(describe(e2), true);
        }
      };
    });
  }
  function pickOnPage(p, origin, onPick) {
    document.addEventListener(
      "click",
      (e) => {
        if (!e.isTrusted || e.target === p.host) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        try {
          allowed(origin);
          onPick(e.target);
        } catch (error) {
          p.info(describe(error), true);
        }
      },
      { capture: true, signal: p.signal }
    );
  }
  function onPage() {
    start((origin) => {
      const p = panel(t("手动辅助识别", "Manual recognition"), true);
      p.body.append(
        element(
          "div",
          t(
            "点选一张同源图片，再确认预览。需要时可在预览中选择输入框。按 Esc 退出。",
            "Pick a same-origin image. You can choose a text field in the preview. Esc cancels."
          )
        )
      );
      p.foot.append(
        button(t("取消", "Cancel"), close),
        button(t("粘贴图片", "Paste image"), clipboard)
      );
      pickOnPage(p, origin, (target) => {
        if (!(target instanceof HTMLImageElement))
          return p.info(
            t("此处不是可选图片，可改用粘贴图片。", "Not an image. Try pasting an image."),
            true
          );
        preview(origin, [fromPage(target)]);
      });
    });
  }
  function pickField(origin, back) {
    const p = panel(t("选择输入框", "Choose a text field"), true);
    p.body.append(
      element(
        "div",
        t(
          "点击可编辑的普通文本框。识别成功后会自动填入，不会自动提交表单。",
          "Click an editable text field. Recognition will fill it automatically without submitting the form."
        )
      )
    );
    p.foot.append(button(t("返回预览", "Back to preview"), () => back()));
    pickOnPage(p, origin, (target) => {
      if (!usableField(target))
        return p.info(
          t("请选择可编辑的普通文本框。", "Choose an editable, non-password field."),
          true
        );
      back(target);
    });
  }
  async function preview(origin, images, preferred = site().mode, field) {
    const pair = images.length === 2;
    const p = panel(pair ? t("双图分析", "Image pair") : t("确认图片", "Review image"));
    const view = element("div", "", "preview");
    for (const source of images) {
      const img = element("img");
      img.src = source;
      img.alt = t("待处理图片", "Image preview");
      view.append(img);
    }
    p.body.append(
      view,
      element(
        "div",
        pair ? t("从左到右依次为背景图、目标图。", "Left to right: background, target.") : t("仅发送所选图片，不发送页面内容。", "Only the chosen image will be sent."),
        "sub"
      )
    );
    if (pair)
      p.body.append(
        button(t("对调顺序", "Swap order"), () => preview(origin, images.slice().reverse()))
      );
    p.info(t("正在检查服务…", "Checking service…"));
    p.foot.append(button(t("取消", "Cancel"), close));
    try {
      allowed(origin);
      const c = await capabilities(false, p.signal);
      if (pair ? !c.features.imagePair : !c.features.ocr)
        throw new Error(t("当前服务未启用此功能。", "This feature is unavailable."));
      await validate(images, c);
      if (p.signal.aborted) return;
      const mode = modePicker(preferred, c.modes);
      const actions = element("fieldset");
      actions.className = "preview-options";
      if (!pair) {
        const selection = element("div", "", "line");
        selection.append(
          element(
            "span",
            field ? t("识别成功后自动填入", "Fill automatically after recognition") : t("输入框（可选）", "Text field (optional)")
          ),
          button(field ? t("取消选择", "Clear") : t("选择输入框", "Choose a text field"), () => {
            const restore = (target) => preview(origin, images, mode.value, target);
            if (field) restore();
            else pickField(origin, restore);
          })
        );
        actions.append(row(t("识别类型", "Mode"), mode), selection);
        p.body.append(actions);
      }
      if (!pair && !mode.value) throw new Error(t("没有可用的文字模式", "No supported text mode"));
      p.info("");
      let retryId = "", previous = "";
      const go = button(
        pair ? t("开始分析", "Analyze") : t("开始识别", "Recognize"),
        async () => {
          if (go.disabled) return;
          go.disabled = true;
          actions.disabled = true;
          const progress = element("progress");
          p.body.append(progress);
          try {
            allowed(origin);
            if (!retryId || previous !== mode.value)
              retryId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
            previous = mode.value;
            p.info(t("正在处理，关闭可取消等待…", "Processing. Close to cancel waiting…"));
            const res = await submit(images, previous, retryId, c, p.signal);
            if (p.signal.aborted) return;
            allowed(origin);
            last = { origin, images, mode: previous, result: res };
            show(last, true, false, field);
          } catch (e) {
            if (!(e instanceof Failure) || !["NETWORK", "TIMEOUT"].includes(e.code)) retryId = "";
            go.textContent = t("重试", "Retry");
            p.info(describe(e), true);
          } finally {
            progress.remove();
            go.disabled = false;
            actions.disabled = false;
          }
        },
        "primary"
      );
      p.foot.append(go);
    } catch (e) {
      if (!p.signal.aborted) {
        p.info(describe(e), true);
        p.foot.append(
          button(t("设置", "Settings"), configure),
          button(
            t("重新检查", "Check again"),
            () => preview(origin, images, preferred, field),
            "primary"
          )
        );
      }
    }
  }
  function show(task, auto = false, review = false, field) {
    if (!task) return problem(new Error(t("本页还没有可用的识别结果。", "No result on this page.")));
    const p = panel(t("识别结果", "Result"), true), r = task.result, pair = task.images.length === 2;
    const title = pair ? t("双图位移", "Distance") : t(...modes[task.mode]);
    const output = element(
      "div",
      r.result ? r.result + (pair ? " px" : "") : t("未识别到文字", "No text found"),
      r.result ? "value" : "bad"
    );
    p.body.append(section(title, output));
    if (auto && !pair && field && r.result) {
      const filled = fillField(field, r.result);
      const status = element(
        "div",
        filled ? t(
          "已自动填入选定的输入框，未提交表单。",
          "Filled the selected field. Form not submitted."
        ) : t(
          "无法自动填入原输入框，请复制结果后手动粘贴。",
          "Could not fill the selected field. Copy the result and paste manually."
        ),
        filled ? "sub" : "bad"
      );
      status.setAttribute("role", "status");
      p.body.append(status);
    }
    if (r.rawText && r.rawText !== r.result)
      p.body.append(element("div", t("原始内容  ", "Original  ") + r.rawText, "sub"));
    if (read("timing", "yes") === "yes")
      p.body.append(
        element(
          "div",
          t("处理 ", "Processing ") + r.durationMs + " ms · " + t("排队 ", "Queue ") + r.queueMs + " ms",
          "sub"
        )
      );
    const again = button(
      t("重新识别", "Try again"),
      () => preview(task.origin, task.images, task.mode, field)
    );
    const copy = button(
      field ? t("复制并返回输入框", "Copy & return") : t("复制结果", "Copy"),
      () => {
        if (task !== current())
          return p.info(t("页面已变更，请重新选图。", "Page changed. Select again."), true);
        GM_setClipboard(r.result, "text");
        if (field) {
          if (usableField(field)) {
            field.focus();
            if (document.activeElement === field) return close();
          }
          return p.info(
            t("已复制，原输入框已不可用，请手动粘贴。", "Copied. Field unavailable. Paste manually.")
          );
        }
        p.info(t("已复制", "Copied"));
      },
      "primary"
    );
    const feedback = button(t("反馈", "Feedback"), () => show(task, false, true, field));
    if (!review) {
      p.foot.append(again);
      if (r.logged && !task.reviewed) p.foot.append(feedback);
      if (r.result) p.foot.append(copy);
      if (task.reviewed) p.info(t("反馈已保存", "Feedback saved"));
      if (!r.logged) p.info(t("本次结果未入库，无法反馈。", "Not logged. Feedback unavailable."));
      const seconds = Number(read("delay", "0"));
      if (auto && [5, 15, 30].includes(seconds)) {
        const timer = setTimeout(close, seconds * 1e3);
        p.signal.addEventListener("abort", () => clearTimeout(timer));
        p.card.onpointerenter = () => clearTimeout(timer);
      }
      return;
    }
    if (!r.logged || task.reviewed) return show(task);
    const correction = element("input");
    correction.maxLength = 200;
    correction.placeholder = t("可填写正确结果", "Optional correction");
    p.body.append(correction);
    const send = async (accepted) => {
      try {
        allowed(task.origin);
        if (task !== last || ok.disabled && bad.disabled) return;
        if (accepted && correction.value.trim())
          return p.info(t("已填纠正值，请选择识别错误。", "Submit the correction instead."), true);
        ok.disabled = bad.disabled = true;
        const receipt = await request(
          "/api/v1/feedback",
          {
            requestId: r.request_id,
            accepted,
            recognizedValue: r.result,
            correctedValue: correction.value.trim(),
            correctedSubmitted: !accepted
          },
          9e3,
          p.signal
        );
        if (!receipt.saved) throw new Error(t("未保存，请稍后重试。", "Not saved. Please retry."));
        task.reviewed = true;
        if (!p.signal.aborted) show(task, false, false, field);
      } catch (e) {
        p.info(describe(e), true);
      } finally {
        ok.disabled = !r.result;
        bad.disabled = false;
      }
    };
    const ok = button(t("识别正确", "Correct"), () => send(true), "primary"), bad = button(t("识别错误", "Incorrect"), () => send(false));
    ok.disabled = !r.result;
    p.foot.append(button(t("暂不反馈", "Skip"), close), bad, ok);
  }
  function moreTools() {
    const p = panel(t("更多识别工具", "More tools"));
    const task = current();
    const recent = button(t("查看最近识别结果", "Recent result"), () => show(current()));
    const feedback = button(t("反馈识别结果", "Send feedback"), () => show(current(), false, true));
    recent.disabled = !task;
    feedback.disabled = !task?.result.logged || !!task.reviewed;
    p.body.append(
      section(
        t("选择图片", "Image source"),
        button(t("粘贴图片", "Paste image"), clipboard, "primary"),
        button(t("选择本地图片", "Local image"), () => local(1)),
        button(t("双图分析", "Image pair"), () => local(2))
      ),
      section(t("当前页面", "Current page"), recent, feedback)
    );
    if (!task) p.info(t("本页还没有识别结果。", "No result on this page yet."));
    else if (task.reviewed) p.info(t("反馈已保存", "Feedback saved"));
    else if (!task.result.logged)
      p.info(t("本次结果未入库，无法反馈。", "Not logged. Feedback unavailable."));
  }
  var ids = [];
  function menus() {
    for (const id of ids.splice(0)) GM_unregisterMenuCommand(id);
    const add = (label, action) => ids.push(GM_registerMenuCommand(label, action));
    add("🎯 " + t("手动辅助识别", "Manual recognition"), onPage);
    add("📋 " + t("管理黑白名单", "Manage lists"), () => rules(changed));
    add("🧰 " + t("更多识别工具", "More tools"), moreTools);
    add("⚙️ " + t("设置与诊断", "Settings & diagnostics"), configure);
  }
  if (window.top === window && ["http:", "https:"].includes(location.protocol)) {
    menus();
    automatic = automaticRecognition((task) => {
      last = task;
    }, onPage);
    window.addEventListener("pagehide", () => {
      automatic?.stop();
      last = void 0;
      close();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) automatic?.refresh();
    });
    window.addEventListener("popstate", () => {
      close();
      changed();
    });
  }
})();
