/**
 * 多平台 DOM 公共工具：可见文本、链接归一化、状态识别、通用任务卡片扫描。
 *
 * 这里刻意只做「结构不敏感」的启发式提取，平台适配器再传自己的选择器画像。
 * 这样新平台先能用，后续拿到真实 DOM 时只需要补充选择器，不用改扫描逻辑。
 */

import { isReallyVisible } from '../browser/domUtils';
import type { CatalogTask, TaskStatus } from '../types/models';
import type { PlatformId, PlatformTaskKind } from './types';

export const STATUS_TEXT_PATTERNS: ReadonlyArray<[TaskStatus, RegExp]> = [
  // 「未完成」包含「完成」，必须先于 done 判 todo
  ['todo', /未完成|未开始|未学习|待学习|去学习|开始学习|未通过/],
  ['doing', /进行中|学习中|继续学习|待继续|已开始/],
  ['done', /已完成|已学完|已通过|已看完|已学习|完成/],
];

const MEDIA_TEXT_RE = /视频|video|观看|播放|微课|录播/i;
const QUIZ_TEXT_RE = /测验|测试|作业|考试|quiz|exam|homework|习题|答题/i;
const DOC_TEXT_RE = /文档|课件|ppt|pdf|资料|阅读|图文/i;

export function compactText(element: Element | null | undefined): string {
  if (!element) return '';
  const html = element as HTMLElement;
  const raw = typeof html.innerText === 'string' && html.innerText ? html.innerText : element.textContent;
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

export function safeQueryAll(root: ParentNode | null | undefined, selector: string): Element[] {
  if (!root) return [];
  try {
    return [...root.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

export function firstVisible(
  root: ParentNode | null | undefined,
  selectors: readonly string[],
  win?: Window | null,
): Element | null {
  for (const selector of selectors) {
    for (const element of safeQueryAll(root, selector)) {
      if (isReallyVisible(element, win)) return element;
    }
  }
  return null;
}

export function absoluteUrl(raw: unknown, base: string): string {
  const value = String(raw ?? '').trim();
  if (!value || value.startsWith('#') || /^(?:javascript|mailto|tel):/i.test(value)) return '';
  try {
    return new URL(value, base || 'https://invalid.local/').href;
  } catch {
    return '';
  }
}

export function hrefOf(element: Element | null | undefined, base: string): string {
  if (!element) return '';
  const anchor =
    element.tagName === 'A'
      ? element
      : element.closest('a[href]') ?? element.querySelector('a[href]');
  if (anchor) {
    const href = absoluteUrl(anchor.getAttribute('href'), base);
    if (href) return href;
  }
  for (const attr of ['data-url', 'data-href', 'data-link']) {
    const value = absoluteUrl(element.getAttribute(attr), base);
    if (value) return value;
  }
  return '';
}

export function statusFromText(text: string): { status: TaskStatus; statusText: string } {
  const source = String(text ?? '');
  for (const [status, pattern] of STATUS_TEXT_PATTERNS) {
    const match = pattern.exec(source);
    if (match) return { status, statusText: match[0] };
  }
  return { status: 'unknown', statusText: '' };
}

export function taskKindFromText(text: string, url = ''): PlatformTaskKind {
  const source = `${text} ${url}`;
  // 标题里的题型关键词优先于 URL（课程视频目录可能共用 /video/ 前缀）
  if (QUIZ_TEXT_RE.test(text)) return 'quiz';
  if (MEDIA_TEXT_RE.test(text)) return 'video';
  if (DOC_TEXT_RE.test(text)) return 'document';
  if (QUIZ_TEXT_RE.test(source)) return 'quiz';
  if (MEDIA_TEXT_RE.test(source)) return 'video';
  if (DOC_TEXT_RE.test(source)) return 'document';
  return 'unknown';
}

export function hashTaskId(platform: PlatformId, key: string): string {
  let hash = 2166136261;
  const source = `${platform}|${key}`;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${platform}-${(hash >>> 0).toString(36)}`;
}

export interface CardScanProfile {
  /** 任务卡片候选选择器；可包含较宽的 `[class*="task"]` 等。 */
  selectors: readonly string[];
  /** 卡片内标题选择器，按顺序取第一个可见非空。 */
  titleSelectors?: readonly string[];
  /** 卡片内状态选择器；读不到时回退整卡文本。 */
  statusSelectors?: readonly string[];
  /** 单元/章节标题选择器。 */
  unitSelectors?: readonly string[];
  /** 只保留匹配该正则的链接（默认允许同源 http/https）。 */
  urlAllow?: RegExp;
  /** 单次扫描上限，默认 400。 */
  maxTasks?: number;
}

const DEFAULT_TITLE_SELECTORS = [
  '[class*="title"]',
  '[class*="name"]',
  '[class*="chapter"]',
  '[class*="lesson"]',
  '[class*="task"]',
  'span',
];

const DEFAULT_STATUS_SELECTORS = [
  '[class*="status"]',
  '[class*="state"]',
  '[class*="progress"]',
  '[class*="finish"]',
  '[class*="complete"]',
];

const DEFAULT_UNIT_SELECTORS = [
  '[data-unit]',
  '[data-unit-name]',
  '[data-chapter]',
  '[data-section]',
  '[class*="chapter"]',
  '[class*="unit"]',
  '[class*="section"]',
];

const NAV_TEXT_RE = /^(?:首页|登录|注册|个人中心|设置|帮助|客服|下载|APP|返回|上一页|下一页|更多|全部课程)$/i;

function titleOf(node: Element, selectors: readonly string[], win?: Window | null): string {
  for (const selector of selectors) {
    for (const element of safeQueryAll(node, selector)) {
      if (element === node) continue;
      if (!isReallyVisible(element, win)) continue;
      const text = compactText(element);
      if (text.length >= 2 && text.length <= 160) return text;
    }
  }
  return compactText(node).slice(0, 160);
}

function unitOf(node: Element, selectors: readonly string[], win?: Window | null): string {
  for (const attr of ['data-unit', 'data-unit-name', 'data-chapter', 'data-section']) {
    const value = String(node.getAttribute(attr) ?? '').replace(/\s+/g, ' ').trim();
    if (value) return value.slice(0, 80);
  }
  let current: Element | null = node.parentElement;
  for (let depth = 0; current && depth < 5; depth += 1) {
    for (const selector of selectors) {
      if (!current.matches(selector)) continue;
      const text = titleOf(current, DEFAULT_TITLE_SELECTORS, win);
      if (text && text !== compactText(node)) return text.slice(0, 80);
    }
    current = current.parentElement;
  }
  return '';
}

/**
 * 通用任务卡片扫描：可见 + 有链接 + 标题非导航项的节点会被收为任务。
 *
 * 同一链接的嵌套卡片只保留文本最短的那个（通常是叶子标题），避免外层容器
 * 把整章标题也扫成一个重复任务。
 */
export function scanCatalogCards(
  doc: Document | null,
  platform: PlatformId,
  profile: CardScanProfile,
  win?: Window | null,
  directoryUrl = '',
): CatalogTask[] {
  if (!doc) return [];
  const base = directoryUrl || (win?.location?.href ?? doc.defaultView?.location?.href ?? '');
  const titleSelectors = profile.titleSelectors ?? DEFAULT_TITLE_SELECTORS;
  const statusSelectors = profile.statusSelectors ?? DEFAULT_STATUS_SELECTORS;
  const unitSelectors = profile.unitSelectors ?? DEFAULT_UNIT_SELECTORS;
  const maxTasks = Math.max(1, Math.min(1000, Math.trunc(profile.maxTasks ?? 400)));

  const byHref = new Map<string, { node: Element; href: string; title: string; textLength: number }>();
  const ordered: Array<{ node: Element; href: string; title: string; textLength: number }> = [];

  for (const selector of profile.selectors) {
    for (const node of safeQueryAll(doc, selector)) {
      if (!isReallyVisible(node, win)) continue;
      const fullText = compactText(node);
      if (!fullText || fullText.length > 500) continue;
      const href = hrefOf(node, base);
      if (!href) continue;
      if (!/^https?:/i.test(href)) continue;
      if (profile.urlAllow && !profile.urlAllow.test(href)) continue;
      const title = titleOf(node, titleSelectors, win);
      if (!title || NAV_TEXT_RE.test(title)) continue;

      const existing = byHref.get(href);
      const candidate = { node, href, title, textLength: fullText.length };
      if (!existing) {
        byHref.set(href, candidate);
        ordered.push(candidate);
      } else if (candidate.textLength < existing.textLength) {
        // 嵌套卡片：用更短的叶子文本替换外层容器。
        const index = ordered.indexOf(existing);
        if (index >= 0) ordered[index] = candidate;
        byHref.set(href, candidate);
      }
      if (ordered.length >= maxTasks) break;
    }
    if (ordered.length >= maxTasks) break;
  }

  return ordered.slice(0, maxTasks).map(({ node, href, title }, index) => {
    const statusSource = statusSelectors
      .map((selector) => compactText(node.querySelector(selector)))
      .filter(Boolean)
      .join(' ');
    const { status, statusText } = statusFromText(statusSource || compactText(node));
    const unit = unitOf(node, unitSelectors, win);
    const kind = taskKindFromText(title, href);
    const task: CatalogTask = {
      id: hashTaskId(platform, href || `${unit}|${title}`),
      l1_idx: index,
      l2_idx: 0,
      l1_title: title,
      l2_title: unit,
      display: title,
      is_l2: false,
      is_compulsory: true,
      unit_label: unit,
      unit_name: unit,
      section: unit,
      status,
      status_text: statusText,
      is_scored: null,
      url: href,
      task_kind: kind,
      platform,
      _directory_url: base,
    };
    return task;
  });
}
