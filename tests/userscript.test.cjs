const assert = require("node:assert/strict"),
  path = require("node:path");
const { createRequire } = require("node:module");
const req = createRequire(
  path.resolve(__dirname, "../userscript/package.json"),
);
const endpoint = "https://captcha.example.test";
const alternateEndpoint = "https://other.example.test:8443";
const src = req("esbuild").buildSync({
  entryPoints: [path.resolve(__dirname, "../userscript/src/api.ts")],
  platform: "node",
  bundle: true,
  write: false,
  format: "cjs",
  define: { __VERSION__: JSON.stringify(req("./package.json").version) },
}).outputFiles[0].text;
const mod = { exports: {} },
  requests = [],
  stored = new Map();
Object.assign(global, {
  location: new URL("https://example.invalid/"),
  GM_getValue: (k, d) => (stored.has(k) ? stored.get(k) : d),
  GM_setValue: (k, v) => stored.set(k, v),
  GM_xmlhttpRequest: (o) => {
    requests.push(o);
    return { abort: () => o.onabort() };
  },
});
new Function("module", "exports", src)(mod, mod.exports);
const api = mod.exports;
const configSource = req("esbuild").buildSync({
  entryPoints: [path.resolve(__dirname, "../userscript/src/config.ts")],
  platform: "node",
  bundle: true,
  write: false,
  format: "cjs",
}).outputFiles[0].text;
const configMod = { exports: {} };
new Function("module", "exports", configSource)(configMod, configMod.exports);
const { normalize } = configMod.exports;
assert.equal(normalize(""), "");
assert.equal(normalize(endpoint), endpoint);
assert.equal(normalize(endpoint + "/"), endpoint);
assert.equal(normalize("https://user:pass@captcha.example.test"), "");
assert.equal(normalize(endpoint + "/path"), "");
assert.equal(normalize(endpoint + "?x=1"), "");
assert.equal(normalize(endpoint + "#fragment"), "");
assert.equal(normalize("https://captcha.example.test:0"), "");
assert.equal(normalize("http://example.test"), "");
assert.equal(normalize("http://localhost:17070"), "http://localhost:17070");
assert.equal(normalize("http://127.0.0.1:17070"), "http://127.0.0.1:17070");
assert.equal(normalize("http://[::1]:17070"), "http://[::1]:17070");
assert.throws(
  () => api.parse(401, '{"ok":false,"error":{"code":"API_KEY_INVALID"}}'),
  {
    code: "API_KEY_INVALID",
  },
);
assert.throws(
  () => api.parse(503, '{"ok":false,"error":{"message":"offline"}}'),
  /offline/,
);
assert.throws(() => api.parse(200, "not-json"), /无效 JSON/);
assert.throws(() => api.parse(200, "{}"), /返回结构无效/);
assert.ok(api.newer("9.1.0", "9.0.1"));
async function main() {
  await assert.rejects(api.capabilities(), { code: "API_KEY_INVALID" });
  stored.set("xiaochucaptcha.apiKey", "stale-tunnel-key");
  await assert.rejects(api.capabilities(), { code: "API_KEY_INVALID" });
  stored.set("captcha_ocr_custom_server_url", endpoint);
  await assert.rejects(api.capabilities(), { code: "API_KEY_INVALID" });
  stored.set("xiaochucaptcha.apiKey@" + endpoint, "secret");
  const job = api.capabilities();
  const caps = {
    apiVersion: 1,
    minClientVersion: "8.1.0",
    limits: { maxPixels: 4000000, maxBodyBytes: 2048 },
    features: {},
    modes: ["general"],
  };
  const first = requests[0];
  assert.equal(first.url, endpoint + "/api/v1/capabilities");
  assert.equal(first.anonymous, true);
  assert.equal(first.redirect, "error");
  const respond = (opts, data) =>
    opts.onload({
      status: 200,
      responseText: JSON.stringify({ ok: true, data }),
    });
  respond(first, caps);
  assert.deepEqual(await job, caps);
  await api.capabilities();
  assert.equal(requests.length, 1);
  const a = new AbortController();
  await assert.rejects(
    api.submit(["a".repeat(1024), "b".repeat(1024)], "", "big", caps, a.signal),
    {
      code: "BODY_TOO_LARGE",
    },
  );
  assert.equal(requests.length, 1);
  const normal = api.submit(["one"], "numeric", "id1", caps, a.signal);
  assert.equal(JSON.parse(requests[1].data).type, "numeric");
  respond(requests[1], { request_id: "id1", result: "1234" });
  assert.equal((await normal).result, "1234");
  const pair = api.submit(["left", "right"], "", "id2", caps, a.signal);
  assert.equal(JSON.parse(requests[2].data).backgroundImage, "left");
  assert.equal(JSON.parse(requests[2].data).targetImage, "right");
  a.abort();
  await assert.rejects(pair, { name: "AbortError" });
  const previous = api.request("/api/v1/version");
  stored.set("captcha_ocr_custom_server_url", alternateEndpoint);
  respond(requests.at(-1), {});
  await assert.rejects(previous, { name: "AbortError" });
  await assert.rejects(api.capabilities(), { code: "API_KEY_INVALID" });
  stored.set("captcha_ocr_custom_server_url", alternateEndpoint);
  stored.set("xiaochucaptcha.apiKey@" + alternateEndpoint, "other-secret");
  const custom = api.capabilities();
  assert.equal(requests.at(-1).url, alternateEndpoint + "/api/v1/capabilities");
  respond(requests.at(-1), caps);
  await custom;
  console.log(
    "API errors, combined payload, cancellation, response scope and endpoint isolation passed",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
