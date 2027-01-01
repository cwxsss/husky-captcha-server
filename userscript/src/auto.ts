import { key, read, scope, site, t } from './config';
import { capabilities, submit, type Result } from './api';
import { fillField, usableField, type TextField } from './fields';
import { fromPage, validate } from './images';
import { isOpen } from './panel';
import { ruleStatus } from './rules';

type Picture = HTMLImageElement | HTMLCanvasElement;
type Pair = { image: Picture; field: TextField; score: number };
type Task = { origin: string; images: string[]; mode: string; result: Result };
type Attempt = {
  origin: string;
  mode: string;
  data: string;
  field: TextField;
  requestId: string;
  created: number;
  submittedMode?: string;
  cancelled?: boolean;
};
type Active = Attempt & { image: Picture; controller: AbortController; value: string };

const captchaHint =
  /captcha|vcode|verify[\s_-]*code|verification[\s_-]*code|check[\s_-]*code|valid[\s_-]*code|auth[\s_-]*code|seccode|security[\s_-]*code|image[\s_-]*code|验证码|校验码|图形验证|text from (?:the )?image/i;
const decoration = /logo|avatar|favicon|qr[\s_-]*code|二维码|\bicon\b|banner/i;

function visible(node: HTMLElement) {
  if (!node.isConnected || !node.getClientRects().length) return false;
  const style = getComputedStyle(node);
  return style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.opacity !== '0';
}

function hint(node: HTMLElement) {
  return ['id', 'class', 'name', 'alt', 'title', 'placeholder', 'aria-label', 'src']
    .map((name) => {
      const value = node.getAttribute(name) || '';
      if (name !== 'src') return value.slice(0, 256);
      try {
        const url = new URL(value, location.href);
        // A site's hostname or a data URL is not evidence that an image is a captcha.
        return ['http:', 'https:'].includes(url.protocol) ? url.pathname.slice(0, 256) : '';
      } catch {
        return '';
      }
    })
    .join(' ');
}

function fieldHint(field: TextField) {
  const labels = Array.from(field.labels || []).map((label) => label.textContent || '');
  const named = (field.getAttribute('aria-labelledby') || '')
    .split(/\s+/)
    .map((id) => (id ? document.getElementById(id)?.textContent || '' : ''));
  return [hint(field), ...labels, ...named].join(' ').slice(0, 2000);
}

function proximity(image: Picture, field: TextField) {
  const a = image.getBoundingClientRect(),
    b = field.getBoundingClientRect();
  const dx = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
  const dy = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
  const distance = Math.hypot(dx, dy);
  if (distance > 300) return;
  let parent = image.parentElement;
  for (let depth = 0; parent && depth < 5; depth++, parent = parent.parentElement) {
    if (parent === document.body || parent === document.documentElement) break;
    if (parent.contains(field)) return { distance, depth };
  }
  // Some simple forms put the picture and input directly in body.
  if (image.parentElement === field.parentElement && distance < 120) return { distance, depth: 4 };
}

function pairs(): Pair[] {
  const fields = Array.from(document.querySelectorAll('input,textarea'))
    .filter((node): node is TextField => usableField(node) && visible(node))
    .slice(0, 100)
    .filter((field) => {
      if (field instanceof HTMLInputElement && ['email', 'url', 'search'].includes(field.type))
        return false;
      const text = fieldHint(field);
      return (
        captchaHint.test(text) ||
        !/password|username|account|e-?mail|phone|mobile|search|用户名|手机号|邮箱|搜索/i.test(text)
      );
    });
  if (!fields.length) return [];
  const proposed: Pair[] = [];
  for (const image of Array.from(document.querySelectorAll('img,canvas')).slice(0, 200)) {
    if (
      !(image instanceof HTMLImageElement || image instanceof HTMLCanvasElement) ||
      !visible(image)
    )
      continue;
    const rect = image.getBoundingClientRect(),
      text = hint(image);
    if (
      rect.width < 35 ||
      rect.width > 650 ||
      rect.height < 15 ||
      rect.height > 250 ||
      rect.width / rect.height > 14 ||
      decoration.test(text)
    )
      continue;
    if (image instanceof HTMLImageElement && (!image.complete || !image.naturalWidth)) continue;
    const imageMatch = captchaHint.test(text);
    const candidates: Pair[] = [];
    for (const field of fields) {
      const fieldMatch = captchaHint.test(fieldHint(field));
      if (!imageMatch && !fieldMatch) continue;
      const near = proximity(image, field);
      if (!near) continue;
      candidates.push({
        image,
        field,
        score:
          (imageMatch ? 6 : 0) + (fieldMatch ? 6 : 0) + 5 - near.depth * 0.8 - near.distance / 100,
      });
    }
    candidates.sort((a, b) => b.score - a.score);
    if (
      candidates[0]?.score >= 7 &&
      (!candidates[1] || candidates[0].score - candidates[1].score > 1.1)
    )
      proposed.push(candidates[0]);
  }
  // A field with two equally plausible pictures is left for manual selection.
  return proposed.filter(
    (pair) =>
      !proposed.some(
        (other) => other !== pair && other.field === pair.field && other.score >= pair.score - 1.1,
      ),
  );
}

function capture(image: Picture) {
  if (image instanceof HTMLImageElement) return fromPage(image);
  if (!image.width || !image.height || image.width * image.height > 16000000)
    throw new Error('Invalid canvas dimensions');
  return image.toDataURL('image/png');
}

export function automaticRecognition(onResult: (task: Task) => void, manual: () => void) {
  let stopped = true,
    timer: number | undefined,
    poll: number | undefined;
  let active: Active | undefined,
    attempts: Attempt[] = [],
    signature = '';
  let unreadable = new WeakMap<Picture, string>();
  const filled = new WeakMap<TextField, { value: string; origin: string }>();
  let host: HTMLDivElement | undefined, message: HTMLSpanElement | undefined;
  let hideNotice: number | undefined;
  let noticePending = false;
  const clearNotice = () => {
    clearTimeout(hideNotice);
    host?.remove();
    host = undefined;
    message = undefined;
    noticePending = false;
  };
  const notify = (text: string, pending = false) => {
    if (!host) {
      host = document.createElement('div');
      host.setAttribute('data-xiaochucaptcha-status', '');
      const root = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent =
        ':host{all:initial;position:fixed;bottom:18px;right:18px;z-index:2147483646;max-width:min(420px,calc(100vw - 36px));font:14px/1.6 system-ui;color:#172035}section{padding:12px 16px;border:1px solid #dfe4f1;background:#fff;border-radius:12px;box-shadow:0 5px 25px #17203526}button{margin-left:10px;color:#5147d8;background:none;border:0;cursor:pointer;font:inherit}';
      const box = document.createElement('section');
      box.setAttribute('role', 'status');
      message = document.createElement('span');
      const help = document.createElement('button');
      help.type = 'button';
      help.textContent = t('手动辅助识别', 'Manual recognition');
      help.onclick = () => {
        clearNotice();
        manual();
      };
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = '×';
      dismiss.setAttribute('aria-label', t('关闭提示', 'Dismiss'));
      dismiss.onclick = clearNotice;
      box.append(message, help, dismiss);
      root.append(style, box);
      document.documentElement.append(host);
    }
    message!.textContent = text;
    noticePending = pending;
    clearTimeout(hideNotice);
    if (!pending) hideNotice = window.setTimeout(clearNotice, 7000);
  };
  const enabled = () =>
    read('auto', 'yes') === 'yes' && !!key() && site().enabled && ruleStatus().allowed;
  const writable = (field: TextField, origin: string) =>
    !field.value ||
    (filled.get(field)?.origin === origin && filled.get(field)?.value === field.value);
  const cancel = () => {
    const job = active;
    active = undefined;
    if (job) {
      job.cancelled = true;
      job.controller.abort();
    }
  };
  const schedule = () => {
    if (stopped || timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      scan();
    }, 180);
  };
  const current = (job: Active) =>
    !job.controller.signal.aborted &&
    active === job &&
    !stopped &&
    enabled() &&
    !isOpen() &&
    scope() === job.origin &&
    site().mode === job.mode;
  const sameImage = (job: Active) => {
    try {
      return (
        pairs().some((pair) => pair.image === job.image && pair.field === job.field) &&
        capture(job.image) === job.data
      );
    } catch {
      return false;
    }
  };
  async function recognize(job: Active) {
    try {
      const c = await capabilities(false, job.controller.signal);
      if (!current(job) || !sameImage(job)) return;
      if (!c.features.ocr) throw new Error('OCR unavailable');
      await validate([job.data], c);
      if (!current(job) || !sameImage(job)) return;
      const mode = c.modes.includes(job.mode) ? job.mode : c.modes[0];
      if (!mode) throw new Error('No supported mode');
      if (job.submittedMode && job.submittedMode !== mode)
        job.requestId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      job.submittedMode = mode;
      const result = await submit([job.data], mode, job.requestId, c, job.controller.signal);
      if (!current(job) || !sameImage(job)) return;
      onResult({ origin: job.origin, images: [job.data], mode, result });
      if (!result.result) {
        notify(
          t('未识别到文字，可使用手动辅助识别。', 'No text recognized. Try manual recognition.'),
        );
      } else if (job.field.value !== job.value || !writable(job.field, job.origin)) {
        notify(
          t('输入框内容已改变，已保留你的输入。', 'Kept your input because the field changed.'),
        );
      } else if (fillField(job.field, result.result, false)) {
        filled.set(job.field, { origin: job.origin, value: result.result });
        notify(t('验证码已自动填入，未提交表单。', 'Captcha filled. Form not submitted.'));
      } else {
        notify(
          t(
            '无法自动填入，可从更多识别工具复制最近结果。',
            'Could not fill. Copy the recent result from More tools.',
          ),
        );
      }
    } catch (error) {
      if (current(job))
        notify(
          t(
            '自动识别失败，可使用手动辅助识别。',
            'Automatic recognition failed. Try manual recognition.',
          ),
        );
    } finally {
      if (active === job) {
        if (isOpen()) job.cancelled = true;
        active = undefined;
        schedule();
      }
    }
  }
  function scan() {
    if (stopped) return;
    const next = [scope(), site().mode, enabled()].join('\n');
    if (signature !== next) {
      cancel();
      attempts = [];
      unreadable = new WeakMap();
      signature = next;
    }
    if (!enabled() || isOpen()) {
      cancel();
      clearNotice();
      return;
    }
    const origin = scope(),
      mode = site().mode;
    const found = pairs().filter((pair) => writable(pair.field, origin));
    const available: (Pair & { data: string })[] = [];
    for (const pair of found) {
      const source =
        pair.image instanceof HTMLImageElement ? pair.image.currentSrc || pair.image.src : '';
      const identity = [source, pair.image.width, pair.image.height].join(':');
      if (unreadable.get(pair.image) === identity) continue;
      try {
        available.push({ ...pair, data: capture(pair.image) });
      } catch {
        unreadable.set(pair.image, identity);
        notify(
          t(
            '无法读取验证码图片，可使用手动辅助识别或粘贴截图。',
            'Cannot read the captcha image. Use manual recognition or paste a screenshot.',
          ),
        );
      }
    }
    if (
      active &&
      (!current(active) ||
        !available.some(
          (pair) =>
            pair.image === active!.image &&
            pair.field === active!.field &&
            pair.data === active!.data,
        ))
    ) {
      cancel();
      clearNotice();
    }
    if (active) return;
    const pair = available.find(
      (candidate) =>
        !attempts.some(
          (attempt) =>
            attempt.origin === origin &&
            attempt.mode === mode &&
            attempt.field === candidate.field &&
            attempt.data === candidate.data &&
            !attempt.cancelled,
        ),
    );
    if (!pair) {
      if (noticePending) clearNotice();
      return;
    }
    const reusable = attempts.find(
      (attempt) =>
        attempt.origin === origin &&
        attempt.mode === mode &&
        attempt.field === pair.field &&
        attempt.data === pair.data &&
        attempt.cancelled &&
        Date.now() - attempt.created < 240000,
    );
    attempts = attempts.filter(
      (attempt) =>
        !(
          attempt.origin === origin &&
          attempt.mode === mode &&
          attempt.field === pair.field &&
          attempt.data === pair.data
        ),
    );
    const job: Active = {
      ...pair,
      origin,
      mode,
      requestId:
        reusable?.requestId || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
      created: reusable?.created || Date.now(),
      submittedMode: reusable?.submittedMode,
      value: pair.field.value,
      controller: new AbortController(),
    };
    attempts.push(job);
    if (attempts.length > 32) attempts.shift();
    active = job;
    notify(t('正在自动识别验证码…', 'Recognizing captcha…'), true);
    void recognize(job);
  }
  const observer = new MutationObserver(schedule);
  document.addEventListener('load', schedule, true);
  document.addEventListener(
    'input',
    (event) => {
      if (event.isTrusted && usableField(event.target)) filled.delete(event.target);
      schedule();
    },
    true,
  );
  const stop = () => {
    stopped = true;
    cancel();
    clearNotice();
    clearTimeout(timer);
    timer = undefined;
    clearInterval(poll);
    poll = undefined;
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
        characterData: true,
      });
      // Polling also detects canvas redraws and SPA history changes without patching page APIs.
      poll = window.setInterval(schedule, 1200);
    }
    schedule();
  };
  refresh();
  return { refresh, stop };
}
