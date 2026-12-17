/** Validation build only. Read computed CSS, never collect text, values, IDs, paths or screenshots. */
export type RGBA = [number, number, number, number];
const clear: RGBA = [0, 0, 0, 0];
const paper: RGBA = [255, 255, 255, 1];
export function cssColour(css: string): RGBA | undefined {
  if (css === 'transparent') return clear;
  const match = css.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i);
  return match ? [+match[1], +match[2], +match[3], Number(match[4] ?? 1)] : undefined;
}
export function over(front: RGBA, back: RGBA): RGBA {
  const a = front[3],
    b = (1 - a) * back[3],
    opacity = a + b;
  if (!opacity) return clear;
  const value = (i: number) => (a * front[i] + b * back[i]) / opacity;
  return [value(0), value(1), value(2), opacity];
}
function light(rgb: RGBA) {
  const linear = (n: number) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(rgb[0] / 255) + 0.7152 * linear(rgb[1] / 255) + 0.0722 * linear(rgb[2] / 255);
}
export function ratio(ink: RGBA, page: RGBA) {
  const a = light(ink),
    b = light(page);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
export const threshold = (size: number, weight: number) =>
  size >= 24 || (size >= 18.666 && weight >= 700) ? 3 : 4.5;
function opacity(c: RGBA, value: number): RGBA {
  return [c[0], c[1], c[2], c[3] * value];
}
const colour = (c: RGBA) =>
  '#' +
  c
    .slice(0, 3)
    .map((n) => Math.round(n).toString(16).padStart(2, '0'))
    .join('');
function component(el: HTMLElement) {
  const names: string[] = [];
  for (let e: HTMLElement | null = el; e && names.length < 3; e = e.parentElement) {
    const kind = Array.from(e.classList).find((c) => /^[a-z-]{2,35}$/.test(c));
    if (kind || e === el) names.unshift(kind ? '.' + kind : e.tagName.toLowerCase());
  }
  return names.join(' ');
}

export function scanReading() {
  const list = new Map<HTMLElement, boolean>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode,
      parent = node.parentElement;
    if (parent && node.nodeValue?.trim() && !list.has(parent)) list.set(parent, false);
  }
  for (const e of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
    if (e.value || e.placeholder) list.set(e, !e.value);
  }
  const cached = new Map<HTMLElement, CSSStyleDeclaration>();
  const style = (el: HTMLElement) => {
    if (!cached.has(el)) cached.set(el, getComputedStyle(el));
    return cached.get(el)!;
  };
  let checked = 0,
    low = 0,
    unknown = 0,
    narrow = 0,
    disabled = 0;
  const details = new Set<string>();
  const overlaps = new Set<string>();
  const manual = new Set<string>();
  for (const [el, placeholder] of list) {
    if (
      !(el instanceof HTMLElement) ||
      el.closest('[inert],[hidden],script,style,template,[data-reading-report]') ||
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      continue;
    const r = el.getBoundingClientRect();
    let x0 = Math.max(r.left, 0),
      x1 = Math.min(r.right, innerWidth),
      y0 = Math.max(r.top, 0),
      y1 = Math.min(r.bottom, innerHeight);
    if (x0 >= x1 || y0 >= y1) continue;
    const font = placeholder ? getComputedStyle(el, '::placeholder') : style(el);
    let fg = cssColour(font.color),
      bg = clear;
    if (fg && placeholder) fg = opacity(fg, Number(font.opacity));
    let uncertain = !fg;
    for (let layer: HTMLElement | null = el; layer; layer = layer.parentElement) {
      const css = style(layer);
      if (layer !== el && (css.overflowX !== 'visible' || css.overflowY !== 'visible')) {
        const box = layer.getBoundingClientRect();
        if (css.overflowX !== 'visible') {
          x0 = Math.max(x0, box.left);
          x1 = Math.min(x1, box.right);
        }
        if (css.overflowY !== 'visible') {
          y0 = Math.max(y0, box.top);
          y1 = Math.min(y1, box.bottom);
        }
      }
      const base = cssColour(css.backgroundColor);
      if (bg[3] < 1 && (!base || css.backgroundImage !== 'none')) uncertain = true;
      if (css.mixBlendMode !== 'normal' || css.filter !== 'none') uncertain = true;
      bg = opacity(over(bg, base ?? clear), Number(css.opacity));
      if (fg) fg = opacity(over(fg, base ?? clear), Number(css.opacity));
    }
    if (x0 >= x1 || y0 >= y1) continue;
    const center = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
    if (center && !el.contains(center) && !center.contains(el)) continue;
    const label = component(el) + (placeholder ? '::placeholder' : '');
    if (
      el.clientWidth > 0 &&
      el.scrollWidth - el.clientWidth > 3 &&
      style(el).textOverflow !== 'ellipsis' &&
      !el.matches('input,textarea,pre,code,.cm-line') &&
      style(el).overflowX !== 'auto'
    ) {
      narrow++;
      overlaps.add(label + ' ' + Math.ceil(el.scrollWidth - el.clientWidth) + 'px');
    }
    if (!fg || uncertain) {
      unknown++;
      manual.add(label);
      continue;
    }
    checked++;
    const ink = over(fg, paper),
      sheet = over(bg, paper);
    const score = ratio(ink, sheet);
    if (score < threshold(parseFloat(font.fontSize), parseFloat(font.fontWeight))) {
      const inactive = !!el.closest(':disabled,[aria-disabled=true]');
      if (inactive) disabled++;
      low++;
      details.add(
        label + (inactive ? ' 禁用' : '') + ' ' + colour(ink) + '/' + colour(sheet) + ' ' + score.toFixed(2)
      );
    }
  }
  for (const parent of document.querySelectorAll<HTMLElement>(
    '.workspace,.page,.git-page,.diff-view,.modal-body,.editor-topbar,.project-sidebar,.right-panel,.agent-compose,.diff-title,.statusbar,.rail,.modal-actions,.review-compose,.preferences'
  )) {
    if (
      !parent.clientWidth ||
      parent.closest('[inert],[hidden]') ||
      parent.scrollWidth - parent.clientWidth < 4
    )
      continue;
    narrow++;
    overlaps.add(component(parent) + ' 容器 ' + (parent.scrollWidth - parent.clientWidth) + 'px');
  }
  return {
    checked,
    low,
    disabled,
    narrow,
    unknown,
    details: [...details],
    manual: [...manual],
    overlaps: [...overlaps],
  };
}

let active: AbortController | undefined;
export function displayReadingCheck() {
  active?.abort();
  const report = scanReading();
  const paint = performance.getEntriesByName('first-contentful-paint')[0];
  const box = document.createElement('output');
  box.dataset.readingReport = 'true';
  box.setAttribute('role', 'status');
  box.style.cssText =
    'position:fixed;right:16px;bottom:34px;max-width:min(720px,80vw);max-height:48vh;z-index:2147483647;overflow:auto;background:#202d2d;color:#fff;border-radius:6px;padding:15px;white-space:pre-wrap;pointer-events:none;font:13px/1.6 system-ui';
  box.textContent = [
    '可读性 ' +
      innerWidth +
      '×' +
      innerHeight +
      ' · 检查 ' +
      report.checked +
      ' · 低对比 ' +
      report.low +
      '（含禁用 ' +
      report.disabled +
      '） · 疑似溢出 ' +
      report.narrow +
      ' · 需目测 ' +
      report.unknown +
      (paint ? ' · 网页首绘 ' + Math.round(paint.startTime) + 'ms' : ''),
    ...report.details.slice(0, 15).map((x) => '低对比 / ' + x),
    ...report.overlaps.slice(0, 8).map((x) => '溢出 / ' + x),
    ...report.manual.slice(0, 5).map((x) => '目测 / ' + x),
  ].join('\n');
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')].at(-1);
  (dialog ?? document.body).append(box);
  const abort = (active = new AbortController());
  const dismiss = () => abort.abort();
  abort.signal.addEventListener('abort', () => box.remove(), { once: true });
  for (const type of ['pointerdown', 'keydown', 'wheel', 'resize', 'focusin'])
    window.addEventListener(type, dismiss, { capture: true, signal: abort.signal });
}
