const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const { createRequire } = require("node:module");
const userRequire = createRequire(
  path.resolve(__dirname, "../userscript/package.json"),
);
const { JSDOM } = userRequire("jsdom");
const endpoint = "https://captcha.example.test";
const alternateEndpoint = "https://captcha2.example.test:8443";
const source = fs.readFileSync(
  path.resolve(__dirname, "../userscript/xiaochucaptcha.user.js"),
  "utf8",
);
const meta = fs.readFileSync(
  path.resolve(__dirname, "../userscript/xiaochucaptcha.meta.js"),
  "utf8",
);
assert.ok(source.startsWith(meta));
assert.equal(
  meta.match(/@version\s+(\S+)/)?.[1],
  userRequire("./package.json").version,
);
assert.match(
  meta,
  /@downloadURL\s+https:\/\/github\.com\/cwxsss\/husky-captcha-server\/releases\/latest\/download\/xiaochucaptcha\.user\.js/,
);
assert.match(
  meta,
  /@updateURL\s+https:\/\/github\.com\/cwxsss\/husky-captcha-server\/releases\/latest\/download\/xiaochucaptcha\.meta\.js/,
);
assert.doesNotMatch(
  source,
  /115\.191\.58\.84|测试版|内测版|SSH|隧道|连接助手|unsafeWindow|GM_webRequest/,
);
assert.deepEqual(
  [...meta.matchAll(/@connect\s+(\S+)/g)].map((x) => x[1]),
  ["*"],
);
const matches = [...meta.matchAll(/@match\s+(\S+)/g)].map((x) => x[1]);
assert.deepEqual(matches, ["http://*/*", "https://*/*"]);
assert.match(meta, /^\/\/ @noframes$/m);
function setup(url, language = "zh") {
  const dom = new JSDOM("<html><body></body></html>", {
    url,
    runScripts: "outside-only",
  });
  const w = dom.window,
    menus = new Map(),
    requests = [];
  const store = new Map([
    ["captcha_ocr_language_v2", language],
    ["captcha_ocr_custom_server_url", endpoint],
    [
      "captcha_ocr_user_url_allow_deny_v2",
      JSON.stringify({
        mode: "blacklist",
        blacklist: [{ pattern: "/DEMO/i", isRegex: true }],
        whitelist: [],
      }),
    ],
  ]);
  let root;
  const attach = w.Element.prototype.attachShadow;
  w.Element.prototype.attachShadow = function (...a) {
    return (root = attach.apply(this, a));
  };
  Object.assign(w, {
    GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
    GM_setValue: (k, v) => store.set(k, v),
    GM_deleteValue: (k) => store.delete(k),
    GM_listValues: () => [...store.keys()],
    GM_registerMenuCommand: (k, f) => {
      menus.set(k, f);
      return k;
    },
    GM_unregisterMenuCommand: (k) => menus.delete(k),
    GM_xmlhttpRequest: (o) => requests.push(o),
    confirm: () => true,
  });
  w.eval(source);
  assert.equal(requests.length, 0);
  return {
    dom,
    menus,
    requests,
    store,
    run: (s) => {
      const item = [...menus.keys()].find((k) => k.includes(s));
      assert.ok(item, s);
      menus.get(item)();
    },
    q: (s) => root.querySelector(s),
    click: (s) => {
      const b = [...root.querySelectorAll("button")].find(
        (b) => b.textContent === s,
      );
      assert.ok(b, s);
      b.click();
    },
  };
}
for (const url of [
  "http://example.invalid:8080/path",
  "https://images.example.invalid/view?photo=1#top",
  "http://localhost/",
  "http://127.0.0.1/",
]) {
  const tab = setup(url);
  assert.deepEqual(
    [...tab.menus.keys()],
    ["🎯 手动辅助识别", "📋 管理黑白名单", "🧰 更多识别工具", "⚙️ 设置与诊断"],
    url,
  );
  tab.run("更多识别工具");
  assert.equal(tab.q("section:last-child button").disabled, true);
  tab.run("设置与诊断");
  assert.equal(tab.q("input[type=url]").value, endpoint);
  assert.equal(tab.requests.length, 0, JSON.stringify(tab.requests.map((request) => request.url)));
  tab.dom.window.close();
}
for (const url of ["file:///local.html", "about:blank", "chrome://settings/"]) {
  const tab = setup(url);
  assert.equal(tab.menus.size, 0, url);
  tab.dom.window.close();
}
const en = setup("https://example.invalid/page", "en");
assert.deepEqual(
  [...en.menus.keys()],
  [
    "🎯 Manual recognition",
    "📋 Manage lists",
    "🧰 More tools",
    "⚙️ Settings & diagnostics",
  ],
);
en.run("More tools");
assert.match(en.q("main").textContent, /Image pair/);
en.run("Settings & diagnostics");
assert.ok(
  en.q("main").textContent.includes(userRequire("./package.json").version),
);
en.dom.window.close();
const { menus, requests, store, run, q, click, dom } = setup(
  "https://example.invalid/demo",
);
assert.equal(menus.size, 4);
run("手动辅助识别");
assert.match(q(".bad").textContent, /已停用/);
assert.equal(requests.length, 0);
run("管理黑白名单");
assert.match(q(".xc-status").textContent, /当前页命中/);
click("添加当前页面");
assert.equal(
  JSON.parse(store.get("captcha_ocr_user_url_allow_deny_v2")).blacklist.length,
  2,
);
click("撤销上一步");
assert.equal(
  JSON.parse(store.get("captcha_ocr_user_url_allow_deny_v2")).blacklist.length,
  1,
);
run("设置与诊断");
q("input[type=password]").value = "secret";
click("保存并诊断");
assert.equal(store.get("xiaochucaptcha.apiKey@" + endpoint), "secret");
assert.equal(requests.length, 1);
assert.equal(requests[0].headers["X-Api-Key"], "secret");
run("设置与诊断");
const address = q("input[aria-label]");
address.value = "https://user:pass@example.invalid";
click("保存");
assert.ok(q(".bad"));
address.value = "http://example.invalid:17071";
address.dispatchEvent(new dom.window.Event("input"));
click("保存");
assert.ok(q(".bad"));
address.value = alternateEndpoint;
address.dispatchEvent(new dom.window.Event("input"));
q("input[type=password]").value = "other-secret";
click("保存并诊断");
assert.equal(requests.length, 3, "Diagnosis, settings and custom HTTPS check");
assert.equal(requests[1].headers["X-Api-Key"], "secret");
assert.equal(requests[2].url, alternateEndpoint + "/api/v1/capabilities");
assert.equal(requests[2].headers["X-Api-Key"], "other-secret");
assert.ok(
  requests.every(
    (x) => x.url.startsWith(endpoint) || x.url.startsWith(alternateEndpoint),
  ),
);
run("设置与诊断");
click("清除脚本本地数据");
assert.equal(store.size, 0);
dom.window.close();
console.log(
  "Menu, URL safety, v8 settings, undo, credential isolation and reset passed",
);
