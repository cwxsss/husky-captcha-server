// Isolated Edge checks with mocked GM APIs; no live recognition service is contacted.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { chromium } = createRequire(
  resolve(__dirname, "../userscript/package.json"),
)("playwright-core");
const script = resolve(__dirname, "../userscript/xiaochucaptcha.user.js");
const endpoint = "https://captcha.example.test";

async function setup(browser, language = "zh") {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><body><img id="sample" width="160" height="60"><form><input id="target" value="keep"><textarea id="area">keep</textarea><input id="number" type="number" value="77"><input id="other" value="untouched"><input id="private" type="password"><button type="submit">Submit</button></form></body>',
    }),
  );
  await page.goto("https://example.invalid/autofill");
  await page.evaluate(([language, endpoint]) => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 60;
    canvas.getContext("2d").fillText("1234", 10, 30);
    document.querySelector("#sample").src = canvas.toDataURL();
    const prefs = new Map([
      ["captcha_ocr_language_v2", language],
      ["captcha_ocr_custom_server_url", endpoint],
      ["xiaochucaptcha.apiKey@" + endpoint, "dummy"],
    ]);
    const commands = new Map();
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (options) {
      return attach.call(this, { ...options, mode: "open" });
    };
    window.events = [];
    window.submits = 0;
    document.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      window.submits++;
    });
    for (const type of ["input", "change"]) {
      document.querySelector("form").addEventListener(type, (event) => {
        window.events.push({
          type,
          value: event.target.value,
          target: event.target.id,
        });
      });
    }
    for (const method of ["submit", "requestSubmit"]) {
      HTMLFormElement.prototype[method] = () => window.submits++;
    }
    Object.assign(window, {
      calls: [],
      GM_getValue: (key, fallback) =>
        prefs.has(key) ? prefs.get(key) : fallback,
      GM_setValue: (key, value) => prefs.set(key, value),
      GM_deleteValue: (key) => prefs.delete(key),
      GM_listValues: () => [...prefs.keys()],
      GM_registerMenuCommand: (label, action) => {
        commands.set(label, action);
        return label;
      },
      GM_unregisterMenuCommand: (label) => commands.delete(label),
      GM_setClipboard: (value) => (window.copied = value),
      GM_xmlhttpRequest: (options) => {
        window.calls.push(options.url);
        let settled = false;
        const respond = (data) => {
          if (settled) return;
          settled = true;
          options.onload({
            status: 200,
            responseText: JSON.stringify({ ok: true, data }),
          });
        };
        if (options.url.endsWith("/capabilities")) {
          queueMicrotask(() =>
            respond({
              apiVersion: 1,
              minClientVersion: "9.1.0",
              features: { ocr: true, imagePair: true, feedback: true },
              modes: ["general", "numeric"],
              limits: { maxPixels: 4000000, maxBodyBytes: 2000000 },
            }),
          );
        } else if (options.url.endsWith("/recognize")) {
          const payload = JSON.parse(options.data);
          window.completeRecognition = (result) =>
            respond({
              request_id: payload.meta.requestId,
              result,
              logged: true,
            });
          window.failRecognition = () => {
            settled = true;
            options.onerror();
          };
        } else throw new Error("Unexpected request: " + options.url);
        return {
          abort() {
            if (!settled) {
              settled = true;
              options.onabort();
            }
          },
        };
      },
      menu: (label) => {
        const entry = [...commands].find(([name]) => name.includes(label));
        assertEntry(entry, label);
        entry[1]();
      },
    });
    function assertEntry(entry, label) {
      if (!entry) throw new Error("Missing menu: " + label);
    }
  }, [language, endpoint]);
  await page.addScriptTag({ path: script });
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  return {
    page,
    click,
    menu: (label) => page.evaluate((name) => window.menu(name), label),
    async finish(result) {
      await page.evaluate((value) => window.completeRecognition(value), result);
      await page
        .getByRole("dialog", {
          name: language === "en" ? "Result" : "识别结果",
          exact: true,
        })
        .waitFor();
    },
    async verify() {
      assert.equal(
        await page.evaluate(() => window.submits),
        0,
        "Never submit the form",
      );
      assert.equal(await page.locator("#other").inputValue(), "untouched");
      assert.deepEqual(errors, []);
      await page.close();
    },
  };
}

async function begin(tab, selector = "#target", english = false) {
  await tab.menu(english ? "Manual recognition" : "手动辅助识别");
  await tab.page.locator("#sample").click();
  await tab.page
    .getByRole("button", {
      name: english ? "Recognize" : "开始识别",
      exact: true,
    })
    .waitFor();
  if (selector) {
    await tab.click(english ? "Choose a text field" : "选择输入框");
    await tab.page.locator(selector).click();
    await tab.page
      .getByText(
        english ? "Fill automatically after recognition" : "识别成功后自动填入",
        {
          exact: true,
        },
      )
      .waitFor();
  }
  await tab.click(english ? "Recognize" : "开始识别");
  await tab.page.waitForFunction(
    () => typeof window.completeRecognition === "function",
  );
}

async function run() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  let checks = 0;
  try {
    for (const [selector, language] of [
      ["#target", "zh"],
      ["#area", "zh"],
      ["#target", "en"],
    ]) {
      const tab = await setup(browser, language);
      // Model a framework's own value setter and input-based state tracker.
      await tab.page.locator(selector).evaluate((field) => {
        const descriptor = Object.getOwnPropertyDescriptor(
          Object.getPrototypeOf(field),
          "value",
        );
        let tracked = field.value;
        Object.defineProperty(field, "value", {
          get() {
            return descriptor.get.call(this);
          },
          set(value) {
            tracked = value;
            descriptor.set.call(this, value);
          },
        });
        field.addEventListener("input", () => {
          if (field.value !== tracked)
            window.frameworkState = tracked = field.value;
        });
      });
      await begin(tab, selector, language === "en");
      assert.equal(await tab.page.locator(selector).inputValue(), "keep");
      await tab.finish("0123");
      assert.equal(await tab.page.locator(selector).inputValue(), "0123");
      assert.equal(
        await tab.page.evaluate(() => window.frameworkState),
        "0123",
      );
      assert.deepEqual(await tab.page.evaluate(() => window.events), [
        { type: "input", value: "0123", target: selector.slice(1) },
        { type: "change", value: "0123", target: selector.slice(1) },
      ]);
      await tab.click(language === "en" ? "Copy & return" : "复制并返回输入框");
      assert.equal(await tab.page.evaluate(() => window.copied), "0123");
      assert.equal(
        await tab.page.evaluate(() => document.activeElement.id),
        selector.slice(1),
      );
      await tab.page
        .locator(selector)
        .evaluate((field) => (field.value = "edited"));
      await tab.menu(language === "en" ? "More tools" : "更多识别工具");
      await tab.click(language === "en" ? "Recent result" : "查看最近识别结果");
      assert.equal(
        await tab.page.locator(selector).inputValue(),
        "edited",
        "Recent results do not refill",
      );
      await tab.verify();
      checks++;
    }
    for (const state of [
      "removed",
      "readonly",
      "disabled",
      "password",
      "rejected",
    ]) {
      const tab = await setup(browser);
      await begin(tab);
      await tab.page.locator("#target").evaluate((field, state) => {
        if (state === "removed") field.remove();
        if (state === "readonly") field.readOnly = true;
        if (state === "disabled") field.disabled = true;
        if (state === "password") field.type = "password";
        if (state === "rejected")
          field.addEventListener("input", () => (field.value = "keep"));
      }, state);
      await tab.finish("1234");
      await tab.page
        .getByText("无法自动填入原输入框，请复制结果后手动粘贴。", {
          exact: true,
        })
        .waitFor();
      if (state !== "removed")
        assert.equal(await tab.page.locator("#target").inputValue(), "keep");
      await tab.click("复制并返回输入框");
      assert.equal(await tab.page.evaluate(() => window.copied), "1234");
      await tab.verify();
      checks++;
    }
    for (const [selector, result, expected] of [
      ["#target", "", "keep"],
      ["#number", "abcd", "77"],
      ["#number", "0123", "0123"],
      [null, "1234", "keep"],
    ]) {
      const tab = await setup(browser);
      await begin(tab, selector);
      await tab.finish(result);
      assert.equal(
        await tab.page.locator(selector || "#target").inputValue(),
        expected,
      );
      if (!result || !selector || expected === "77")
        assert.deepEqual(await tab.page.evaluate(() => window.events), []);
      await tab.verify();
      checks++;
    }
    for (const action of ["cancel", "network", "navigation"]) {
      const tab = await setup(browser);
      await begin(tab);
      if (action === "cancel") await tab.page.keyboard.press("Escape");
      if (action === "network")
        await tab.page.evaluate(() => window.failRecognition());
      if (action === "navigation")
        await tab.page.evaluate(() => history.pushState({}, "", "/changed"));
      await tab.page.evaluate(() => window.completeRecognition("1234"));
      if (action === "network")
        await tab.page.getByText("重试", { exact: true }).waitFor();
      assert.equal(await tab.page.locator("#target").inputValue(), "keep");
      assert.deepEqual(await tab.page.evaluate(() => window.events), []);
      await tab.verify();
      checks++;
    }
    console.log(
      JSON.stringify({
        browser: browser.version(),
        checks,
        submits: 0,
        liveApiRequests: 0,
      }),
    );
  } finally {
    await browser.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
