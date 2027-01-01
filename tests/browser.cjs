// Local application only. Use a throwaway API instance and an isolated Edge profile.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { chromium } = createRequire(
  resolve(__dirname, "../userscript/package.json"),
)("playwright-core");
const base = "http://127.0.0.1:" + process.env.CAPTCHA_SERVER__PORT;
const publicBase = "https://captcha.example.test";
const apiKey = process.env.CAPTCHA_AUTH__API_KEY;
const script = resolve(__dirname, "../userscript/xiaochucaptcha.user.js");
async function checkMenuScope(browser) {
  const page = await browser.newPage();
  try {
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().endsWith("/nested")
          ? "<!doctype html><body>Child</body>"
          : '<!doctype html><body><iframe src="/nested"></iframe></body>',
      }),
    );
    await page.addInitScript(() => {
      window.commands = [];
      window.requests = [];
      window.GM_getValue = (name, fallback) =>
        name.includes(".apiKey@") ? "dummy" : fallback;
      window.GM_registerMenuCommand = (label) => window.commands.push(label);
      window.GM_xmlhttpRequest = (options) => window.requests.push(options.url);
    });
    for (const url of [
      "http://example.invalid/path",
      "https://sub.example.invalid/view",
    ]) {
      await page.goto(url);
      const frames = page.frames();
      assert.equal(frames.length, 2);
      for (const frame of frames) {
        await frame.addScriptTag({ path: script });
        const { commands, requests } = await frame.evaluate(() => ({
          commands: window.commands,
          requests: window.requests,
        }));
        assert.equal(commands.length, frame === page.mainFrame() ? 4 : 0);
        assert.deepEqual(requests, []);
      }
    }
    console.log(
      "HTTP and HTTPS menus, no frame duplication or background requests",
    );
  } finally {
    await page.close();
  }
}
async function run() {
  assert.ok(apiKey && Number(process.env.CAPTCHA_SERVER__PORT) >= 1024);
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    await checkMenuScope(browser);
    const pg = await browser.newPage({
      viewport: { width: 1100, height: 720 },
    });
    const errors = [];
    pg.on("pageerror", (e) => errors.push(String(e)));
    pg.setDefaultTimeout(5000);
    await pg.route(base + "/demo", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: '<html><body><img id="sample" width="220" height="72"><br><input id="target" value="keep"><br><input id="private" type="password"><br><input id="locked" readonly></body></html>',
      }),
    );
    await pg.goto(base + "/demo");
    await pg.evaluate(
      ({ apiKey, base, publicBase }) => {
        const canvas = document.createElement("canvas");
        canvas.width = 220;
        canvas.height = 72;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 220, 72);
        ctx.fillStyle = "black";
        ctx.font = "38px Arial";
        ctx.fillText("1234", 20, 48);
        document.querySelector("#sample").src = canvas.toDataURL();
        const prefs = new Map([
          ["captcha_ocr_custom_server_url", publicBase],
          ["xiaochucaptcha.apiKey@" + publicBase, apiKey],
        ]);
        const commands = new Map();
        const attach = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) {
          return attach.call(this, { ...init, mode: "open" });
        };
        Object.assign(window, {
          calls: [],
          GM_getValue: (k, d) => (prefs.has(k) ? prefs.get(k) : d),
          GM_setValue: (k, v) => prefs.set(k, v),
          GM_deleteValue: (k) => prefs.delete(k),
          GM_listValues: () => [...prefs.keys()],
          GM_registerMenuCommand: (label, fn) => {
            commands.set(label, fn);
            return label;
          },
          GM_unregisterMenuCommand: (id) => commands.delete(id),
          GM_setClipboard: (value) => (window.copied = value),
          GM_xmlhttpRequest: (opts) => {
            if (!opts.url.startsWith(publicBase + "/"))
              throw Error("wrong destination");
            const c = new AbortController();
            window.calls.push(opts.url);
            fetch(opts.url.replace(publicBase, base), {
              method: opts.method,
              headers: opts.headers,
              body: opts.data,
              signal: c.signal,
            })
              .then(async (r) =>
                opts.onload({ status: r.status, responseText: await r.text() }),
              )
              .catch((e) =>
                e.name === "AbortError" ? opts.onabort() : opts.onerror(),
              );
            return { abort: () => c.abort() };
          },
          menu: (label) => {
            const entry = [...commands].find(([k]) => k.includes(label));
            if (!entry) throw Error("Missing " + label);
            entry[1]();
          },
        });
      },
      { base, apiKey, publicBase },
    );
    const start = Date.now();
    await pg.addScriptTag({ path: script });
    const init = Date.now() - start;
    const menu = (s) => pg.evaluate((name) => window.menu(name), s);
    const click = (s) =>
      pg.getByRole("button", { name: s, exact: true }).click();
    const capture = async (name) => {
      if (process.env.CAPTURE_DIR)
        await pg.screenshot({
          path: resolve(process.env.CAPTURE_DIR, name + ".png"),
        });
    };
    const tools = async (label) => {
      await menu("更多识别工具");
      await click(label);
    };
    await menu("手动辅助识别");
    await pg.locator("#target").click();
    await pg.getByText("此处不是可选图片", { exact: false }).waitFor();
    await pg.keyboard.press("Escape");
    await pg.locator("#sample").click();
    assert.deepEqual(await pg.evaluate(() => calls), []);
    await menu("手动辅助识别");
    await pg.locator("#sample").click();
    await pg.getByText("开始识别").waitFor();
    await pg.locator("select").selectOption("numeric");
    await click("选择输入框");
    await pg.locator("#private").click();
    await pg.getByText("请选择可编辑的普通文本框。").waitFor();
    await pg.locator("#locked").click();
    await click("返回预览");
    await click("选择输入框");
    await pg.locator("#target").click();
    await pg.getByText("识别成功后自动填入").waitFor();
    assert.equal(await pg.locator("select").inputValue(), "numeric");
    assert.ok(
      (await pg.evaluate(() => calls)).every(
        (c) => c.startsWith(publicBase + "/") && c.endsWith("/capabilities"),
      ),
    );
    const opened = Date.now();
    await click("开始识别");
    await pg.locator(".value").waitFor();
    const duration = Date.now() - opened;
    const value = await pg.locator(".value").textContent();
    assert.equal(value, "1234");
    await pg.getByText("已自动填入选定的输入框，未提交表单。").waitFor();
    assert.equal(await pg.locator("#target").inputValue(), value);
    await capture("result");
    await click("复制并返回输入框");
    assert.equal(await pg.evaluate(() => copied), value);
    assert.equal(await pg.evaluate(() => document.activeElement.id), "target");
    assert.equal(await pg.locator("#target").inputValue(), value);
    await tools("查看最近识别结果");
    await click("复制结果");
    await tools("反馈识别结果");
    await click("识别正确");
    await pg.getByText("反馈已保存").waitFor();
    await menu("设置与诊断");
    await click("诊断与检查版本");
    await pg.getByText("记录存储").waitFor();
    await menu("设置与诊断");
    await pg.getByText("保存并诊断").waitFor();
    await capture("settings");
    await pg.locator("select").first().selectOption("math");
    await click("保存");
    await tools("粘贴图片");
    await pg.evaluate(async () => {
      const file = new File(
        [await (await fetch(document.querySelector("#sample").src)).blob()],
        "local.png",
        { type: "image/png" },
      );
      const data = new DataTransfer();
      data.items.add(file);
      const root = [...document.querySelectorAll("div")]
        .map((d) => d.shadowRoot)
        .find(Boolean);
      root.activeElement.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await pg.getByText("开始识别").waitFor();
    assert.equal(await pg.locator("select").inputValue(), "math");
    await pg.keyboard.press("Escape");
    const image = Buffer.from(
      (await pg.locator("#sample").getAttribute("src")).split(",")[1],
      "base64",
    );
    const picker = pg.waitForEvent("filechooser");
    await tools("选择本地图片");
    await (
      await picker
    ).setFiles({ name: "local.png", mimeType: "image/png", buffer: image });
    await pg.getByText("开始识别").waitFor();
    await pg.keyboard.press("Escape");
    const pairPicker = pg.waitForEvent("filechooser");
    await tools("双图分析");
    await (
      await pairPicker
    ).setFiles(
      ["a.png", "b.png"].map((name) => ({
        name,
        mimeType: "image/png",
        buffer: image,
      })),
    );
    await pg.getByText("开始分析").waitFor();
    await click("对调顺序");
    await pg.getByText("开始分析").waitFor();
    assert.equal(await pg.getByText("选择输入框", { exact: true }).count(), 0);
    await pg.keyboard.press("Escape");
    await menu("管理黑");
    await click("添加当前页面");
    await click("撤销上一步");
    await click("添加规则");
    await pg.locator("input.xc-input").fill("example.invalid");
    await click("保存");
    await pg.getByText("example.invalid", { exact: false }).first().waitFor();
    await click("导入/导出");
    const rules = {
      urlAllowDenyLists: {
        blacklist: [],
        whitelist: [{ pattern: "/demo", isRegex: false }],
        mode: "whitelist",
      },
      site_configs: {
        [base + "/demo"]: {
          siteEnabled: "0",
          captchaType: "numeric",
          binding: "ignore",
        },
      },
      local_rules: [{ urlPattern: "http://localhost/*" }],
    };
    await pg.locator("input[type=file]").setInputFiles({
      name: "legacy.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(rules)),
    });
    await click("覆盖导入");
    assert.deepEqual(
      await pg.evaluate(() => JSON.parse(GM_getValue("xiaochucaptcha.pages"))),
      {
        [base + "/demo"]: { enabled: false, mode: "numeric" },
      },
    );
    await click("撤销上一步");
    await click("取消");
    await pg.getByText("添加当前页面").waitFor();
    await pg.setViewportSize({ width: 375, height: 680 });
    await menu("设置与诊断");
    await capture("mobile");
    assert.ok(
      await pg
        .locator("article")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    await pg.locator("select").nth(1).selectOption("en");
    await click("保存");
    await menu("Settings & diagnostics");
    await click("Diagnostics & updates");
    await pg.getByText("Storage", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        browser: browser.version(),
        initMs: init,
        localUiAndRequestMs: duration,
        recognized: value,
        checks:
          "page, confirm, copy, feedback, settings, paste, files, URL rules, import, undo, mobile, English",
      }),
    );
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
