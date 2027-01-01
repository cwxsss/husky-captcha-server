const { buildSync } = require('esbuild');
const fs = require('node:fs'),
  path = require('node:path');
const { version } = require('./package.json');
const base =
  'https://github.com/cwxsss/husky-captcha-server/releases/latest/download/xiaochucaptcha';
const files = ['user', 'meta'];
const meta = [
  '// ==UserScript==',
  '// @name         xiaochucaptcha',
  '// @namespace    https://xiaochucaptcha.local/',
  '// @version      ' + version,
  '// @description  默认自动发现图片验证码、识别并填入对应输入框，不自动提交；支持手动选图、截图及本地图片。',
  '// @license      MIT',
  '// @author       xiaochucaptcha',
  '// @match        http://*/*',
  '// @match        https://*/*',
  '// @connect      *',
  ...[
    'getValue',
    'setValue',
    'deleteValue',
    'listValues',
    'registerMenuCommand',
    'unregisterMenuCommand',
    'xmlhttpRequest',
    'setClipboard',
  ].map((g) => '// @grant        GM_' + g),
  '// @noframes',
  '// @run-at       document-end',
  '// @downloadURL  ' + base + '.user.js',
  '// @updateURL    ' + base + '.meta.js',
  '// ==/UserScript==',
  '',
].join('\n');
const built = buildSync({
  absWorkingDir: __dirname,
  entryPoints: ['src/main.ts'],
  write: false,
  bundle: true,
  target: 'es2021',
  platform: 'browser',
  format: 'iife',
  charset: 'utf8',
  legalComments: 'inline',
  loader: { '.css': 'text' },
  define: { __VERSION__: JSON.stringify(version) },
});
for (const type of files) {
  const dest = path.join(__dirname, 'xiaochucaptcha.' + type + '.js');
  const data = meta + (type === 'user' ? '\n' + built.outputFiles[0].text : '');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(dest, 'utf8') !== data) throw new Error('Rebuild ' + dest);
  } else fs.writeFileSync(dest, data);
}
