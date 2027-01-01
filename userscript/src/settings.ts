import {
  server,
  key,
  t,
  site,
  modes,
  read,
  write,
  saveSecret,
  normalize,
  serverKey,
  langKey,
  english,
  page,
  pagesKey,
  siteMap,
  scope,
  SERVER_EXAMPLE,
} from './config';
import { panel, element, button, select, row, section, close, layer, describe } from './panel';
import { openRules, openTransfer, ruleStatus, clearRules } from './rules';
import { cached, capabilities, invalidate, newer, request } from './api';
export function modePicker(current: string, available = Object.keys(modes)) {
  return select(
    Object.fromEntries(
      Object.entries(modes)
        .filter(([k]) => available.includes(k))
        .map(([k, v]) => [k, t(...v)]),
    ),
    current,
  );
}
function toggle(checked: boolean) {
  const box = element('input');
  box.type = 'checkbox';
  box.checked = checked;
  return box;
}
function secret(placeholder: string) {
  const field = element('input');
  field.type = 'password';
  field.autocomplete = 'off';
  field.placeholder = placeholder;
  field.maxLength = 256;
  return field;
}
export function rules(changed: () => void, transfer = false) {
  const { root } = layer();
  (transfer ? openTransfer : openRules)(root, english(), changed, close);
}
export function settings(changed: () => void, diagnose: () => void, remaining?: number | null) {
  const p = panel(t('设置与诊断', 'Settings & diagnostics')),
    origin = scope();
  const state = site(),
    enabled = toggle(state.enabled),
    mode = modePicker(state.mode, cached()?.modes);
  const language = select({ zh: '简体中文', en: 'English' }, english() ? 'en' : 'zh');
  const showTime = toggle(read('timing', 'yes') === 'yes');
  const auto = toggle(read('auto', 'yes') === 'yes');
  const delay = select(
    {
      '0': t('手动关闭', 'Manual'),
      '5': t('5 秒', '5 seconds'),
      '15': t('15 秒', '15 seconds'),
      '30': t('30 秒', '30 seconds'),
    },
    read('delay', '0'),
  );
  const address = element('input');
  address.type = 'url';
  address.placeholder = SERVER_EXAMPLE;
  address.autocomplete = 'off';
  address.spellcheck = false;
  address.value = server();
  address.setAttribute('aria-label', t('设置识别服务器地址', 'Set recognition server'));
  const apiKey = secret(
    key()
      ? t('已保存 · 留空保留', 'Saved · leave blank to keep')
      : t('粘贴客户端 API Key', 'Paste client API key'),
  );
  const quota = secret(t('留空保留', 'Leave blank to keep'));
  quota.maxLength = 128;
  const quotaRow = row(t('额度码', 'Quota code'), quota);
  quotaRow.hidden = !cached()?.features.quotaCode;
  const status = element(
    'div',
    key()
      ? t('已配置密钥', 'Key saved')
      : t(
          '填写你自己的服务地址和客户端 API Key，再选择「保存并诊断」。',
          'Enter your service address and client API key, then select Save & check.',
        ),
    'sub',
  );
  const reason = element(
    'div',
    ruleStatus().allowed
      ? ''
      : t('名单已停用此网址，请检查黑白名单。', 'Blocked by the current URL list.'),
    'sub',
  );
  const clear = button(t('清除当前凭据', 'Clear credentials'), () => {
    if (
      scope() !== origin ||
      !confirm(t('清除当前地址的密钥和额度码？', 'Clear credentials for this address?'))
    )
      return;
    saveSecret('apiKey', server(), '');
    saveSecret('quota', server(), '');
    invalidate();
    changed();
    settings(changed, diagnose);
  });
  address.oninput = () => {
    apiKey.value = '';
    quota.value = '';
    quotaRow.hidden = true;
    apiKey.placeholder = t('更换地址后请单独配置密钥', 'Use a separate key for this address');
    status.textContent = t(
      '使用你自己的 HTTPS 服务；本机调试可用 HTTP。密钥按地址保存。',
      'Use your own HTTPS service, or HTTP on localhost. Keys are stored per address.',
    );
    clear.hidden = true;
  };
  const reset = button(
    t('清除脚本本地数据', 'Clear local data'),
    () => {
      if (
        !confirm(
          t('清除所有网址设置、名单、密钥及本地偏好？', 'Clear all preferences, lists and keys?'),
        )
      )
        return;
      for (const k of GM_listValues())
        if (k.startsWith('xiaochucaptcha.') || [langKey, serverKey].includes(k)) GM_deleteValue(k);
      clearRules();
      invalidate();
      changed();
      close();
    },
    'danger',
  );
  const save = (check = false) => {
    if (origin !== scope())
      return p.info(
        t(
          '页面或连接已变更，请重新打开设置。',
          'Reopen settings after changing pages or connections.',
        ),
        true,
      );
    const next = normalize(address.value);
    if (!next)
      return p.info(
        t(
          '请输入 HTTPS 服务地址，可指定端口；HTTP 仅支持本机地址，不包含路径或登录信息。',
          'Enter an HTTPS service origin, or HTTP localhost, without a path or login details.',
        ),
        true,
      );
    if (apiKey.value.trim() && !/^[!-~]+$/.test(apiKey.value.trim()))
      return p.info(t('请检查密钥，不应包含空格或换行。', 'Remove whitespace from the key.'), true);
    GM_setValue(serverKey, next);
    if (apiKey.value.trim()) saveSecret('apiKey', next, apiKey.value);
    if (!quotaRow.hidden && quota.value.trim()) saveSecret('quota', next, quota.value);
    GM_setValue(langKey, language.value);
    GM_setValue(
      pagesKey,
      JSON.stringify({
        ...siteMap(),
        [page()]: { enabled: enabled.checked, mode: mode.value || state.mode },
      }),
    );
    write('timing', showTime.checked ? 'yes' : 'no');
    write('auto', auto.checked ? 'yes' : 'no');
    write('delay', delay.value);
    invalidate();
    changed();
    close();
    if (check) diagnose();
  };
  p.body.append(
    section(
      t('当前网站', 'Current page'),
      element('div', page(), 'sub'),
      row(t('启用当前网址', 'Enable this URL'), enabled),
      reason,
      row(t('默认识别类型', 'Preferred mode'), mode),
    ),
    section(
      t('通用设置', 'Preferences'),
      row(t('语言', 'Language'), language),
      row(t('自动识别并填入验证码', 'Automatically recognize and fill captchas'), auto),
      element(
        'div',
        t(
          '默认开启。自动处理可确定的图片验证码，不自动提交表单。',
          'Enabled by default. Recognizes matching image captchas without submitting forms.',
        ),
        'sub',
      ),
      row(t('显示处理耗时', 'Show duration'), showTime),
      row(t('结果自动隐藏', 'Hide results'), delay),
    ),
    section(
      t('服务设置', 'Connection'),
      status,
      row(t('服务器地址', 'Server'), address),
      row('API Key', apiKey),
      quotaRow,
      clear,
    ),
    section(
      t('本地规则', 'Local rules'),
      button(t('管理黑白名单', 'Manage lists'), () => rules(changed)),
      button(t('导入或导出本地规则', 'Import or export rules'), () => rules(changed, true)),
    ),
    section(
      'xiaochucaptcha v' + __VERSION__,
      button(t('诊断与检查版本', 'Diagnostics & updates'), diagnose),
      reset,
    ),
  );
  if (!key()) {
    clear.hidden = true;
    p.body.prepend(status.parentElement!);
    if (!server()) address.focus();
    else apiKey.focus();
  }
  p.foot.append(
    button(t('取消', 'Cancel'), close),
    button(t('保存并诊断', 'Save & check'), () => save(true)),
    button(t('保存', 'Save'), () => save(), 'primary'),
  );
  if (key())
    capabilities(false, p.signal)
      .then((c) => {
        if (p.signal.aborted || address.value !== server()) return;
        quotaRow.hidden = !c.features.quotaCode;
        status.textContent =
          t('已连接', 'Connected') +
          ' · v' +
          c.serviceVersion +
          (c.limits.dailyLimit
            ? ' · ' +
              t('每日额度 ', 'Daily limit ') +
              c.limits.dailyLimit +
              (remaining != null ? t('  剩余 ', '  Remaining ') + remaining : '')
            : '');
        if (c.modes.length) {
          const next = modePicker(mode.value, c.modes),
            v = next.value;
          mode.replaceChildren(...Array.from(next.options));
          mode.value = v;
        }
      })
      .catch((e) => {
        if (!p.signal.aborted) status.textContent = describe(e);
      });
}
export async function diagnostics(configure: () => void) {
  const p = panel(t('常见问题与诊断', 'FAQ & Diagnosis'));
  const status = element('div', t('正在连接…', 'Connecting…'));
  p.body.append(section(server(), status));
  p.foot.append(
    button(t('连接设置', 'Settings'), configure),
    button(t('重新检查', 'Check again'), () => diagnostics(configure), 'primary'),
  );
  try {
    const caps = await capabilities(true, p.signal);
    const r = ruleStatus();
    const yn = (ok: boolean) => (ok ? t('已启用', 'Enabled') : t('未启用', 'Disabled'));
    status.textContent = t('已连接', 'Connected') + ' · API v' + caps.apiVersion;
    p.body.append(
      section(
        'xiaochucaptcha ' + __VERSION__,
        row(t('服务端', 'Server'), element('span', 'v' + caps.serviceVersion)),
        row(t('文字识别', 'OCR'), element('span', yn(caps.features.ocr))),
        row(t('双图分析', 'Image pair'), element('span', yn(caps.features.imagePair))),
        row(t('当前网址', 'This URL'), element('span', yn(r.allowed && site().enabled))),
        element(
          'div',
          r.pattern
            ? t('命中规则 ', 'Matched ') + r.pattern
            : t('未命中名单规则', 'No matching rule'),
          'sub',
        ),
        element(
          'div',
          t('请求上限 ', 'Request limit ') +
            caps.limits.maxBodyBytes / 1048576 +
            ' MiB · ' +
            caps.limits.maxPixels +
            ' px',
          'sub',
        ),
      ),
    );
    if (newer(caps.clientVersion, __VERSION__)) {
      const link = element('a', t('安装新版 ', 'Install ') + caps.clientVersion);
      link.href = server() + '/userscript/xiaochucaptcha.user.js';
      link.target = '_blank';
      link.rel = 'noopener';
      p.body.append(link);
    }
    const health = await request<{ storage: boolean | null }>(
      '/api/userscript/health',
      undefined,
      8000,
      p.signal,
    );
    p.body.append(row(t('记录存储', 'Storage'), element('span', yn(!!health.storage))));
  } catch (e) {
    p.info(describe(e), true);
    status.textContent = t(
      '请检查连接、版本与 API Key。',
      'Check connection, versions and API key.',
    );
  }
}
