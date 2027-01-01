import { key, scope, site, t, modes, read } from './config';
import { capabilities, request, submit, type Result, Failure } from './api';
import { pick, fromPage, loadFile, validate } from './images';
import { panel, element, button, row, section, describe, close } from './panel';
import { ruleStatus } from './rules';
import { modePicker, settings, diagnostics, rules } from './settings';
import { usableField, fillField, type TextField } from './fields';
import { automaticRecognition } from './auto';

type Task = {
  origin: string;
  images: string[];
  mode: string;
  result: Result;
  reviewed?: boolean;
};
let last: Task | undefined;
let automatic: ReturnType<typeof automaticRecognition> | undefined;
const current = () => (last?.origin === scope() ? last : undefined);
const configure = () => settings(changed, diagnose, current()?.result.daily_request_remaining);
const diagnose = () => diagnostics(configure);
function changed() {
  last = undefined;
  menus();
  automatic?.refresh();
}
function problem(error: unknown, retry?: () => void) {
  const p = panel('xiaochucaptcha');
  p.info(describe(error), true);
  p.foot.append(
    button(t('设置与诊断', 'Settings & diagnostics'), configure),
    button(t('诊断', 'Diagnosis'), diagnose),
  );
  if (retry) p.foot.append(button(t('重试', 'Retry'), retry, 'primary'));
}
function allowed(origin: string) {
  if (origin !== scope())
    throw new Error(
      t('页面或连接已改变，请重新选择。', 'Page or connection changed. Select again.'),
    );
  if (!site().enabled || !ruleStatus().allowed)
    throw new Error(
      t('此网址已停用，请检查当前网站设置和黑白名单。', 'Disabled by page settings or URL list.'),
    );
}
function start(action: (origin: string) => void) {
  const origin = scope();
  try {
    allowed(origin);
    if (!key()) return configure();
    action(origin);
  } catch (e) {
    problem(e);
  }
}
function local(count: number) {
  start((origin) => {
    const p = panel(count === 2 ? t('双图分析', 'Image pair') : t('本地图片', 'Local image'));
    const choose = () =>
      pick(
        count,
        async (files) => {
          try {
            const imgs = await Promise.all(files.map(loadFile));
            if (!p.signal.aborted) preview(origin, imgs);
          } catch (e) {
            p.info(describe(e), true);
          }
        },
        (e) => p.info(describe(e), true),
      );
    p.body.append(
      element(
        'div',
        count === 2
          ? t('选择两张图片，在预览中确认先后顺序。', 'Choose two images and check the order.')
          : t('支持 PNG、JPEG、WebP、GIF 和 BMP', 'PNG, JPEG, WebP, GIF or BMP'),
        'sub',
      ),
    );
    p.foot.append(
      button(t('取消', 'Cancel'), close),
      button(t('选择图片', 'Choose images'), choose, 'primary'),
    );
    choose();
  });
}
function clipboard() {
  start((origin) => {
    const p = panel(t('粘贴图片', 'Paste image'));
    const area = element(
      'section',
      t(
        '在此按 Ctrl + V 粘贴一张图片，预览后再提交。',
        'Press Ctrl + V here. Review before sending.',
      ),
    );
    area.tabIndex = 0;
    p.body.append(area);
    area.focus();
    area.onpaste = async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const file = e.clipboardData?.files[0];
      if (!file) return p.info(t('剪贴板里没有图片。', 'No image in clipboard.'), true);
      try {
        const img = await loadFile(file);
        if (!p.signal.aborted) preview(origin, [img]);
      } catch (e) {
        p.info(describe(e), true);
      }
    };
  });
}
function pickOnPage(
  p: ReturnType<typeof panel>,
  origin: string,
  onPick: (target: EventTarget | null) => void,
) {
  document.addEventListener(
    'click',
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
    { capture: true, signal: p.signal },
  );
}
function onPage() {
  start((origin) => {
    const p = panel(t('手动辅助识别', 'Manual recognition'), true);
    p.body.append(
      element(
        'div',
        t(
          '点选一张同源图片，再确认预览。需要时可在预览中选择输入框。按 Esc 退出。',
          'Pick a same-origin image. You can choose a text field in the preview. Esc cancels.',
        ),
      ),
    );
    p.foot.append(
      button(t('取消', 'Cancel'), close),
      button(t('粘贴图片', 'Paste image'), clipboard),
    );
    pickOnPage(p, origin, (target) => {
      if (!(target instanceof HTMLImageElement))
        return p.info(
          t('此处不是可选图片，可改用粘贴图片。', 'Not an image. Try pasting an image.'),
          true,
        );
      preview(origin, [fromPage(target)]);
    });
  });
}
function pickField(origin: string, back: (field?: TextField) => void) {
  const p = panel(t('选择输入框', 'Choose a text field'), true);
  p.body.append(
    element(
      'div',
      t(
        '点击可编辑的普通文本框。识别成功后会自动填入，不会自动提交表单。',
        'Click an editable text field. Recognition will fill it automatically without submitting the form.',
      ),
    ),
  );
  p.foot.append(button(t('返回预览', 'Back to preview'), () => back()));
  pickOnPage(p, origin, (target) => {
    if (!usableField(target))
      return p.info(
        t('请选择可编辑的普通文本框。', 'Choose an editable, non-password field.'),
        true,
      );
    back(target);
  });
}
async function preview(
  origin: string,
  images: string[],
  preferred = site().mode,
  field?: TextField,
) {
  const pair = images.length === 2;
  const p = panel(pair ? t('双图分析', 'Image pair') : t('确认图片', 'Review image'));
  const view = element('div', '', 'preview');
  for (const source of images) {
    const img = element('img');
    img.src = source;
    img.alt = t('待处理图片', 'Image preview');
    view.append(img);
  }
  p.body.append(
    view,
    element(
      'div',
      pair
        ? t('从左到右依次为背景图、目标图。', 'Left to right: background, target.')
        : t('仅发送所选图片，不发送页面内容。', 'Only the chosen image will be sent.'),
      'sub',
    ),
  );
  if (pair)
    p.body.append(
      button(t('对调顺序', 'Swap order'), () => preview(origin, images.slice().reverse())),
    );
  p.info(t('正在检查服务…', 'Checking service…'));
  p.foot.append(button(t('取消', 'Cancel'), close));
  try {
    allowed(origin);
    const c = await capabilities(false, p.signal);
    if (pair ? !c.features.imagePair : !c.features.ocr)
      throw new Error(t('当前服务未启用此功能。', 'This feature is unavailable.'));
    await validate(images, c);
    if (p.signal.aborted) return;
    const mode = modePicker(preferred, c.modes);
    const actions = element('fieldset');
    actions.className = 'preview-options';
    if (!pair) {
      const selection = element('div', '', 'line');
      selection.append(
        element(
          'span',
          field
            ? t('识别成功后自动填入', 'Fill automatically after recognition')
            : t('输入框（可选）', 'Text field (optional)'),
        ),
        button(field ? t('取消选择', 'Clear') : t('选择输入框', 'Choose a text field'), () => {
          const restore = (target?: TextField) => preview(origin, images, mode.value, target);
          if (field) restore();
          else pickField(origin, restore);
        }),
      );
      actions.append(row(t('识别类型', 'Mode'), mode), selection);
      p.body.append(actions);
    }
    if (!pair && !mode.value) throw new Error(t('没有可用的文字模式', 'No supported text mode'));
    p.info('');
    let retryId = '',
      previous = '';
    const go = button(
      pair ? t('开始分析', 'Analyze') : t('开始识别', 'Recognize'),
      async () => {
        if (go.disabled) return;
        go.disabled = true;
        actions.disabled = true;
        const progress = element('progress');
        p.body.append(progress);
        try {
          allowed(origin);
          if (!retryId || previous !== mode.value)
            retryId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
          previous = mode.value;
          p.info(t('正在处理，关闭可取消等待…', 'Processing. Close to cancel waiting…'));
          const res = await submit(images, previous, retryId, c, p.signal);
          if (p.signal.aborted) return;
          allowed(origin);
          last = { origin, images, mode: previous, result: res };
          show(last, true, false, field);
        } catch (e) {
          if (!(e instanceof Failure) || !['NETWORK', 'TIMEOUT'].includes(e.code)) retryId = '';
          go.textContent = t('重试', 'Retry');
          p.info(describe(e), true);
        } finally {
          progress.remove();
          go.disabled = false;
          actions.disabled = false;
        }
      },
      'primary',
    );
    p.foot.append(go);
  } catch (e) {
    if (!p.signal.aborted) {
      p.info(describe(e), true);
      p.foot.append(
        button(t('设置', 'Settings'), configure),
        button(
          t('重新检查', 'Check again'),
          () => preview(origin, images, preferred, field),
          'primary',
        ),
      );
    }
  }
}
function show(task?: Task, auto = false, review = false, field?: TextField) {
  if (!task) return problem(new Error(t('本页还没有可用的识别结果。', 'No result on this page.')));
  const p = panel(t('识别结果', 'Result'), true),
    r = task.result,
    pair = task.images.length === 2;
  const title = pair ? t('双图位移', 'Distance') : t(...modes[task.mode]);
  const output = element(
    'div',
    r.result ? r.result + (pair ? ' px' : '') : t('未识别到文字', 'No text found'),
    r.result ? 'value' : 'bad',
  );
  p.body.append(section(title, output));
  if (auto && !pair && field && r.result) {
    const filled = fillField(field, r.result);
    const status = element(
      'div',
      filled
        ? t(
            '已自动填入选定的输入框，未提交表单。',
            'Filled the selected field. Form not submitted.',
          )
        : t(
            '无法自动填入原输入框，请复制结果后手动粘贴。',
            'Could not fill the selected field. Copy the result and paste manually.',
          ),
      filled ? 'sub' : 'bad',
    );
    status.setAttribute('role', 'status');
    p.body.append(status);
  }
  if (r.rawText && r.rawText !== r.result)
    p.body.append(element('div', t('原始内容  ', 'Original  ') + r.rawText, 'sub'));
  if (read('timing', 'yes') === 'yes')
    p.body.append(
      element(
        'div',
        t('处理 ', 'Processing ') +
          r.durationMs +
          ' ms · ' +
          t('排队 ', 'Queue ') +
          r.queueMs +
          ' ms',
        'sub',
      ),
    );
  const again = button(t('重新识别', 'Try again'), () =>
    preview(task.origin, task.images, task.mode, field),
  );
  const copy = button(
    field ? t('复制并返回输入框', 'Copy & return') : t('复制结果', 'Copy'),
    () => {
      if (task !== current())
        return p.info(t('页面已变更，请重新选图。', 'Page changed. Select again.'), true);
      GM_setClipboard(r.result, 'text');
      if (field) {
        if (usableField(field)) {
          field.focus();
          if (document.activeElement === field) return close();
        }
        return p.info(
          t('已复制，原输入框已不可用，请手动粘贴。', 'Copied. Field unavailable. Paste manually.'),
        );
      }
      p.info(t('已复制', 'Copied'));
    },
    'primary',
  );
  const feedback = button(t('反馈', 'Feedback'), () => show(task, false, true, field));
  if (!review) {
    p.foot.append(again);
    if (r.logged && !task.reviewed) p.foot.append(feedback);
    if (r.result) p.foot.append(copy);
    if (task.reviewed) p.info(t('反馈已保存', 'Feedback saved'));
    if (!r.logged) p.info(t('本次结果未入库，无法反馈。', 'Not logged. Feedback unavailable.'));
    const seconds = Number(read('delay', '0'));
    if (auto && [5, 15, 30].includes(seconds)) {
      const timer = setTimeout(close, seconds * 1000);
      p.signal.addEventListener('abort', () => clearTimeout(timer));
      p.card.onpointerenter = () => clearTimeout(timer);
    }
    return;
  }
  if (!r.logged || task.reviewed) return show(task);
  const correction = element('input');
  correction.maxLength = 200;
  correction.placeholder = t('可填写正确结果', 'Optional correction');
  p.body.append(correction);
  const send = async (accepted: boolean) => {
    try {
      allowed(task.origin);
      if (task !== last || (ok.disabled && bad.disabled)) return;
      if (accepted && correction.value.trim())
        return p.info(t('已填纠正值，请选择识别错误。', 'Submit the correction instead.'), true);
      ok.disabled = bad.disabled = true;
      const receipt = await request<{ saved: boolean }>(
        '/api/v1/feedback',
        {
          requestId: r.request_id,
          accepted,
          recognizedValue: r.result,
          correctedValue: correction.value.trim(),
          correctedSubmitted: !accepted,
        },
        9000,
        p.signal,
      );
      if (!receipt.saved) throw new Error(t('未保存，请稍后重试。', 'Not saved. Please retry.'));
      task.reviewed = true;
      if (!p.signal.aborted) show(task, false, false, field);
    } catch (e) {
      p.info(describe(e), true);
    } finally {
      ok.disabled = !r.result;
      bad.disabled = false;
    }
  };
  const ok = button(t('识别正确', 'Correct'), () => send(true), 'primary'),
    bad = button(t('识别错误', 'Incorrect'), () => send(false));
  ok.disabled = !r.result;
  p.foot.append(button(t('暂不反馈', 'Skip'), close), bad, ok);
}
function moreTools() {
  const p = panel(t('更多识别工具', 'More tools'));
  const task = current();
  const recent = button(t('查看最近识别结果', 'Recent result'), () => show(current()));
  const feedback = button(t('反馈识别结果', 'Send feedback'), () => show(current(), false, true));
  recent.disabled = !task;
  feedback.disabled = !task?.result.logged || !!task.reviewed;
  p.body.append(
    section(
      t('选择图片', 'Image source'),
      button(t('粘贴图片', 'Paste image'), clipboard, 'primary'),
      button(t('选择本地图片', 'Local image'), () => local(1)),
      button(t('双图分析', 'Image pair'), () => local(2)),
    ),
    section(t('当前页面', 'Current page'), recent, feedback),
  );
  if (!task) p.info(t('本页还没有识别结果。', 'No result on this page yet.'));
  else if (task.reviewed) p.info(t('反馈已保存', 'Feedback saved'));
  else if (!task.result.logged)
    p.info(t('本次结果未入库，无法反馈。', 'Not logged. Feedback unavailable.'));
}
const ids: (number | string)[] = [];
function menus() {
  for (const id of ids.splice(0)) GM_unregisterMenuCommand(id);
  const add = (label: string, action: () => void) =>
    ids.push(GM_registerMenuCommand(label, action));
  add('🎯 ' + t('手动辅助识别', 'Manual recognition'), onPage);
  add('📋 ' + t('管理黑白名单', 'Manage lists'), () => rules(changed));
  add('🧰 ' + t('更多识别工具', 'More tools'), moreTools);
  add('⚙️ ' + t('设置与诊断', 'Settings & diagnostics'), configure);
}
if (window.top === window && ['http:', 'https:'].includes(location.protocol)) {
  menus();
  automatic = automaticRecognition((task) => {
    last = task;
  }, onPage);
  window.addEventListener('pagehide', () => {
    automatic?.stop();
    last = undefined;
    close();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) automatic?.refresh();
  });
  window.addEventListener('popstate', () => {
    close();
    changed();
  });
}
