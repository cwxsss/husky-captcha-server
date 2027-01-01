// Isolated Edge regression checks for default captcha discovery and autofill.
// The recognition endpoint is mocked through GM_xmlhttpRequest; no live API or form submit is used.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { chromium } = createRequire(
  resolve(__dirname, "../userscript/package.json"),
)("playwright-core");

const script = resolve(__dirname, "../userscript/xiaochucaptcha.user.js");
const endpoint = "https://captcha.example.test";
const imageData =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAeCAQAAABK4Y3QAAAAHElEQVR42u3NMQEAAAgDINc/9K3hHFQgE4kAAAAAAAAAAAAAAAD4G4wAAQAB";

async function setup(browser, options = {}) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><body><form id="captcha-form"><main id="root">${options.body || ""}</main></form></body></html>`,
    }),
  );
  await page.goto("https://example.invalid/captcha-demo");
  await page.evaluate(
    ({ endpoint, disabled, auto, autoMissing, key }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 60;
      canvas.getContext("2d").fillText("W9H5k", 10, 30);
      const imageData = canvas.toDataURL("image/png");
      const store = new Map([
        ["captcha_ocr_language_v2", "zh"],
        ["captcha_ocr_custom_server_url", endpoint],
        ["xiaochucaptcha.apiKey@" + endpoint, key ? "test-key" : ""],
        [
          "captcha_ocr_user_url_allow_deny_v2",
          JSON.stringify({
            mode: "blacklist",
            blacklist: disabled ? [{ pattern: "example.invalid" }] : [],
            whitelist: [],
          }),
        ],
      ]);
      if (!autoMissing) store.set("xiaochucaptcha.auto", auto ? "yes" : "no");
      const commands = new Map();
      const calls = [];
      const pending = [];
      let submitCount = 0;
      for (const form of document.forms) {
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          submitCount++;
        });
        form.addEventListener("keypress", (event) => {
          if (event.key === "Enter") submitCount++;
        });
      }
      for (const method of ["submit", "requestSubmit"]) {
        const original = HTMLFormElement.prototype[method];
        HTMLFormElement.prototype[method] = function (...args) {
          submitCount++;
          return original.apply(this, args);
        };
      }
      Object.assign(window, {
        __captchaCalls: calls,
        __captchaPending: pending,
        __submitCount: () => submitCount,
        __imageData: imageData,
        GM_getValue: (name, fallback) =>
          store.has(name) ? store.get(name) : fallback,
        GM_setValue: (name, value) => store.set(name, value),
        GM_deleteValue: (name) => store.delete(name),
        GM_listValues: () => [...store.keys()],
        GM_registerMenuCommand: (label, action) => {
          commands.set(label, action);
          return label;
        },
        GM_unregisterMenuCommand: (id) => commands.delete(id),
        GM_setClipboard: (value) => (window.__copied = value),
        GM_xmlhttpRequest: (options) => {
          calls.push({ url: options.url, options });
          let settled = false;
          const respond = (data) => {
            if (settled) return;
            settled = true;
            options.onload({
              status: 200,
              responseText: JSON.stringify({ ok: true, data }),
            });
          };
          if (options.url.endsWith("/api/v1/capabilities")) {
            queueMicrotask(() =>
              respond({
                apiVersion: 1,
                minClientVersion: "9.2.0",
                features: {
                  ocr: true,
                  imagePair: false,
                  feedback: true,
                  quotaCode: false,
                },
                modes: ["general", "numeric"],
                limits: {
                  maxPixels: 4000000,
                  maxBodyBytes: 2000000,
                  requestTimeoutMs: 2000,
                },
              }),
            );
          } else if (options.url.endsWith("/api/v1/recognize")) {
            const payload = JSON.parse(options.data);
            pending.push({
              payload,
              respond,
              options,
              fail: () => options.onerror?.(),
            });
          } else {
            throw new Error("Unexpected request " + options.url);
          }
          return {
            abort() {
              if (!settled) {
                settled = true;
                options.onabort();
              }
            },
          };
        },
        __complete: (index, result) => {
          const item = pending[index];
          if (!item) throw new Error("No pending recognition " + index);
          item.respond({
            request_id: item.payload.meta.requestId,
            result,
            logged: true,
          });
        },
        __fail: (index) => {
          const item = pending[index];
          if (!item) throw new Error("No pending recognition " + index);
          item.fail();
        },
        __commands: commands,
      });
    },
    {
      endpoint,
      disabled: !!options.disabled,
      auto: options.auto !== false,
      autoMissing: !!options.autoMissing,
      key: options.key !== false,
    },
  );
  await page.addScriptTag({ path: script });
  assert.deepEqual(
    await page.evaluate(() => __captchaCalls),
    [],
    "No startup request without a captcha",
  );
  return { page, errors };
}

async function recognitionCount(page) {
  return page.evaluate(
    () =>
      __captchaCalls.filter((item) => item.url.endsWith("/recognize")).length,
  );
}

async function addImage(page, id = "captcha", text = "Captcha code") {
  await page.evaluate(
    ({ id, text }) => {
      const root = document.querySelector("#root");
      root.insertAdjacentHTML(
        "beforeend",
        `<section class="captcha-block"><label for="answer-${id}">${text}</label><img id="${id}" class="captcha" alt="${text}" width="160" height="60" src="${window.__imageData}"><input id="answer-${id}" name="captcha" placeholder="Enter captcha" autocomplete="off"></section>`,
      );
    },
    { id, text },
  );
}

async function imageVariant(page, text) {
  return page.evaluate((value) => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 60;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 160, 60);
    ctx.fillStyle = "white";
    ctx.fillText(value, 10, 30);
    return canvas.toDataURL("image/png");
  }, text);
}

async function waitForRecognition(page, expected = 1) {
  await page.waitForFunction(
    (count) =>
      __captchaCalls.filter((item) => item.url.endsWith("/recognize")).length >=
      count,
    expected,
  );
}

async function run() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const results = [];
  try {
    {
      const { page, errors } = await setup(browser, { autoMissing: true });
      await addImage(page, "default");
      await waitForRecognition(page);
      await page.evaluate(() => __complete(0, "W9H5k"));
      await page.waitForFunction(
        () => document.querySelector("#answer-default").value === "W9H5k",
      );
      assert.equal(await page.evaluate(() => __submitCount()), 0);
      assert.equal(await recognitionCount(page), 1);
      const before = await recognitionCount(page);
      await page.evaluate(() =>
        document
          .querySelector("#root")
          .insertAdjacentHTML("beforeend", "<span>layout change</span>"),
      );
      await page.waitForTimeout(250);
      assert.equal(
        await recognitionCount(page),
        before,
        "Same captcha is deduplicated",
      );
      assert.deepEqual(errors, []);
      await page.close();
      results.push("default/dedup/no-submit");
    }
    {
      const { page } = await setup(browser, { autoMissing: true });
      await addImage(page, "panel-interrupt");
      await waitForRecognition(page);
      const firstId = await page.evaluate(
        () => __captchaPending[0].payload.meta.requestId,
      );
      await page.evaluate(() => {
        const entry = [...__commands].find(([label]) =>
          label.includes("设置与诊断"),
        );
        if (!entry) throw new Error("Settings menu missing");
        entry[1]();
      });
      await page.waitForTimeout(260);
      await page.keyboard.press("Escape");
      await waitForRecognition(page, 2);
      const secondId = await page.evaluate(
        () => __captchaPending[1].payload.meta.requestId,
      );
      assert.equal(
        secondId,
        firstId,
        "Panel interruption reuses the pending request id",
      );
      await page.evaluate(() => __complete(1, "PANEL"));
      await page.waitForFunction(
        () =>
          document.querySelector("#answer-panel-interrupt").value === "PANEL",
      );
      await page.close();
      results.push("panel-interrupt/resume/id-reuse");
    }
    {
      const { page } = await setup(browser, {
        body: '<section class="captcha-block"><label for="normal-answer">Enter text from the image</label><img id="normal-example" alt="normal captcha example" width="160" height="60"><input id="normal-answer" placeholder="Enter answer here..." name="answer"></section><img id="product-logo" alt="Logo of «Normal Captcha»" width="160" height="60">',
      });
      await page.evaluate(() =>
        document
          .querySelectorAll("img")
          .forEach((image) => (image.src = window.__imageData)),
      );
      await waitForRecognition(page);
      assert.equal(
        await recognitionCount(page),
        1,
        "2captcha-style product logo is excluded",
      );
      await page.evaluate(() => __complete(0, "W9H5k"));
      await page.waitForFunction(
        () => document.querySelector("#normal-answer").value === "W9H5k",
      );
      await page.close();
      results.push("2captcha-dom-pairing/logo-exclusion");
    }
    {
      const { page } = await setup(browser);
      await addImage(page, "dynamic");
      await waitForRecognition(page);
      const refreshed = await imageVariant(page, "different pixels");
      await page
        .locator("#dynamic")
        .evaluate((image, src) => (image.src = src), refreshed);
      await waitForRecognition(page, 2);
      await page.evaluate(() => __complete(0, "STALE"));
      await page.waitForTimeout(100);
      assert.notEqual(
        await page.locator("#answer-dynamic").inputValue(),
        "STALE",
        "Stale result cannot overwrite refresh",
      );
      await page.evaluate(() => __complete(1, "NEW"));
      await page.waitForFunction(
        () => document.querySelector("#answer-dynamic").value === "NEW",
      );
      await page.close();
      results.push("dynamic/refresh/stale-result");
    }
    {
      const { page } = await setup(browser);
      await addImage(page, "filled");
      await page.locator("#answer-filled").fill("user-entered");
      await page.waitForTimeout(350);
      assert.equal(
        await recognitionCount(page),
        0,
        "Prefilled user input is not sent automatically",
      );
      await page.close();
      results.push("preserve-prefilled-input");
    }
    {
      const { page } = await setup(browser);
      await addImage(page, "pending-input");
      await waitForRecognition(page);
      await page.locator("#answer-pending-input").fill("user-entered");
      await page.evaluate(() => __complete(0, "OCR"));
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator("#answer-pending-input").inputValue(),
        "user-entered",
        "Existing user text is preserved",
      );
      await page.close();
      results.push("preserve-pending-input");
    }
    {
      const { page } = await setup(browser);
      await addImage(page, "empty-result");
      await waitForRecognition(page);
      await page.evaluate(() => __complete(0, ""));
      await page.waitForTimeout(350);
      assert.equal(
        await recognitionCount(page),
        1,
        "Empty result is not retried repeatedly",
      );
      await page.close();
      results.push("empty-result-no-loop");
    }
    {
      const { page } = await setup(browser);
      await addImage(page, "failed-result");
      await waitForRecognition(page);
      await page.evaluate(() => __fail(0));
      await page.waitForTimeout(350);
      assert.equal(
        await recognitionCount(page),
        1,
        "Failed result is not retried repeatedly",
      );
      await page.close();
      results.push("failed-result-no-loop");
    }
    {
      const { page } = await setup(browser, {
        body: '<div class="captcha-block" style="position:relative;width:160px;height:100px"><img class="captcha" alt="captcha one" width="160" height="60" style="position:absolute;left:0;top:0"><img class="captcha" alt="captcha two" width="160" height="60" style="position:absolute;left:0;top:0"><input placeholder="answer" style="position:absolute;left:0;top:70px;width:160px"></div>',
      });
      await page.evaluate(() =>
        document
          .querySelectorAll("img")
          .forEach((img) => (img.src = window.__imageData)),
      );
      await page.waitForTimeout(350);
      assert.equal(
        await recognitionCount(page),
        0,
        "Ambiguous image/input pairing is skipped",
      );
      await page.close();
      results.push("ambiguous-pairing");
    }
    for (const options of [
      { disabled: true },
      { auto: false },
      { key: false },
    ]) {
      const { page } = await setup(browser, options);
      await addImage(page, "blocked");
      await page.waitForTimeout(350);
      assert.equal(
        await recognitionCount(page),
        0,
        "Disabled/opt-out/no-key page does not request",
      );
      await page.close();
      results.push(
        options.disabled
          ? "blacklist"
          : options.auto === false
            ? "auto-toggle"
            : "no-key",
      );
    }
    {
      const { page } = await setup(browser);
      await page.evaluate(() => {
        const root = document.querySelector("#root");
        root.innerHTML =
          '<label for="canvas-answer">Captcha verification</label><canvas id="captcha-canvas" width="160" height="60" data-captcha></canvas><input id="canvas-answer" placeholder="captcha answer">';
        const ctx = document.querySelector("canvas").getContext("2d");
        ctx.fillText("ABCD", 10, 30);
      });
      await page.waitForTimeout(350);
      assert.equal(
        await recognitionCount(page),
        1,
        "Canvas captcha is discovered",
      );
      await page.evaluate(() => __complete(0, "ABCD"));
      await page.waitForFunction(
        () => document.querySelector("#canvas-answer").value === "ABCD",
      );
      await page.close();
      results.push("canvas");
    }
    console.log(
      JSON.stringify({ browser: browser.version(), passed: results }),
    );
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
