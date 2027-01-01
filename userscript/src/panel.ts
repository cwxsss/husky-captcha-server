import css from './panel.css';
import { t } from './config';
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
export function button(label: string, action: () => void, cls = '') {
  const b = element('button', label, cls);
  b.type = 'button';
  b.onclick = action;
  return b;
}
export function row(title: string, control: HTMLElement) {
  const l = element('label', '', 'line');
  l.append(element('span', title), control);
  return l;
}
export function section(title: string, ...children: HTMLElement[]) {
  const s = element('section');
  s.append(element('h3', title), ...children);
  return s;
}
export function select(values: Record<string, string>, value: string) {
  const s = element('select');
  for (const [k, v] of Object.entries(values)) s.add(new Option(v, k, false, value === k));
  return s;
}
let active: AbortController | undefined;
export const isOpen = () => !!active && !active.signal.aborted;
export function close() {
  active?.abort();
  active = undefined;
}
export function layer() {
  close();
  const ctrl = (active = new AbortController()),
    signal = ctrl.signal;
  const host = element('div');
  const root = host.attachShadow({ mode: 'closed' });
  document.documentElement.append(host);
  signal.addEventListener('abort', () => host.remove(), { once: true });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        close();
      }
    },
    { signal },
  );
  return { root, signal };
}
export function panel(title: string, floating = false) {
  const { root, signal } = layer(),
    mask = element('div', '', floating ? 'shade floating' : 'shade');
  const card = element('article'),
    head = element('header', title),
    body = element('main'),
    foot = element('footer'),
    note = element('div', '', 'note');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', title);
  if (!floating) card.setAttribute('aria-modal', 'true');
  note.setAttribute('role', 'status');
  const exit = button('×', close);
  exit.setAttribute('aria-label', t('关闭', 'Close'));
  head.append(exit);
  card.append(head, body, note, foot);
  mask.append(card);
  root.append(element('style', css), mask);
  mask.onclick = (e) => {
    if (e.target === mask) close();
  };
  if (floating) {
    head.onpointerdown = (e) => {
      if (e.target !== head) return;
      const box = card.getBoundingClientRect(),
        dx = e.clientX - box.x,
        dy = e.clientY - box.y;
      head.setPointerCapture(e.pointerId);
      head.onpointermove = (m) => {
        Object.assign(card.style, {
          position: 'fixed',
          left: Math.max(0, Math.min(innerWidth - card.offsetWidth, m.clientX - dx)) + 'px',
          top: Math.max(0, Math.min(innerHeight - card.offsetHeight, m.clientY - dy)) + 'px',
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
    info: (msg: string, bad = false) => {
      note.textContent = msg;
      note.classList.toggle('bad', bad);
    },
  };
}
export function describe(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
