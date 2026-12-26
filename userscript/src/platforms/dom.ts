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
  // 「未完成」包含「完成」，必须先于 done 判 todo；「未读/未发言」同理
  ['todo', /未完成|未开始|未学习|未读|未发言|待学习|去学习|开始学习|未通过/],
  ['doing', /进行中|学习中|继续学习|待继续|已开始/],
  ['done', /已完成|已学完|已读|已发言|已回复|已通过|已看完|已学习|完成/],
];

const MEDIA_TEXT_RE = /视频|音频|video|audio|观看|播放|微课|录播|shipin/i;
const QUIZ_TEXT_RE =
  /测验|测试|作业|考试|quiz|exam|homework|习题|答题|练习|测评|zuoye|lianxi|ceping/i;
const DOC_TEXT_RE = /文档|课件|ppt|pdf|资料|阅读|图文|kejian/i;
/** 雨课堂考试（kaoshi）区域不自动作答；标题含「考试」也按未适配处理。 */
const EXAM_TEXT_RE = /考试|exam|kaoshi/i;
/** 课堂签到/公告/直播等不是可自动执行的学习任务，目录扫描时直接排除。 */
const NON_TASK_TAG_RE = /^(?:ketang|qiandao|gonggao|zhibo|jianmianhui|dayi|sign|notice|live)$/i;

/** 只认明确的完成图标，避免把含 finish/done 字样的外层容器误判为已完成。 */
const FINISH_ICON_SELECTORS: readonly string[] = [
  '.child-check',
  '.time_icofinish',
  '.icon-finish',
  '.finished-icon',
  '.finish-icon',
  // 智慧树 AI 智慧课程的叶子完成勾（.collapse-info-progress > .checked-img > img）
  '.checked-img',
  '[class*="yuanquangou"]',
  'i[class*="finish"], i[class*="done"], i[class*="complete"]',
  'span[class*="finish"], span[class*="done"], span[class*="complete"]',
];
const LOCK_ICON_SELECTORS: readonly string[] = ['.el-icon-lock', '.lock-icon', '.icon-lock'];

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
  // 数字进度：雨课堂「3/5」、知到「60%」这类没有「已完成/未开始」文案的状态列
  const fraction = /(\d+)\s*\/\s*(\d+)/.exec(source);
  if (fraction) {
    const current = Number(fraction[1]);
    const total = Number(fraction[2]);
    if (Number.isFinite(current) && Number.isFinite(total) && total > 0) {
      if (current >= total) return { status: 'done', statusText: fraction[0] };
      if (current > 0) return { status: 'doing', statusText: fraction[0] };
      return { status: 'todo', statusText: fraction[0] };
    }
  }
  const percent = /(\d+(?:\.\d+)?)\s*%/.exec(source);
  if (percent) {
    const value = Number(percent[1]);
    if (Number.isFinite(value)) {
      if (value >= 100) return { status: 'done', statusText: percent[0] };
      if (value > 0) return { status: 'doing', statusText: percent[0] };
      return { status: 'todo', statusText: percent[0] };
    }
  }
  return { status: 'unknown', statusText: '' };
}

/** 文本状态读不出时，用进度条 aria-valuenow / 完成图标 / 锁定图标兜底。 */
function statusFromCard(
  node: Element,
  statusSource: string,
  win?: Window | null,
  allowHidden = false,
): { status: TaskStatus; statusText: string } {
  const byText = statusFromText(statusSource);
  if (byText.status !== 'unknown') return byText;

  for (const bar of safeQueryAll(node, '[role="progressbar"][aria-valuenow], [aria-valuenow]')) {
    const raw = bar.getAttribute('aria-valuenow');
    if (raw === null || raw.trim() === '') continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const rounded = `${Math.round(value)}%`;
    if (value >= 100) return { status: 'done', statusText: rounded };
    if (value > 0) return { status: 'doing', statusText: rounded };
    return { status: 'todo', statusText: rounded };
  }

  // 折叠容器里的隐藏叶子（智慧树 AI 课程）：图标不要求可见，存在即算完成
  for (const selector of FINISH_ICON_SELECTORS) {
    if (safeQueryAll(node, selector).some((el) => allowHidden || isReallyVisible(el, win))) {
      return { status: 'done', statusText: '已完成' };
    }
  }
  for (const selector of LOCK_ICON_SELECTORS) {
    if (safeQueryAll(node, selector).some((el) => allowHidden || isReallyVisible(el, win))) {
      return { status: 'todo', statusText: '未解锁' };
    }
  }
  return byText;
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

/** 读取卡片上的类型标签（雨课堂 `.tag use[xlink:href]` 的 shipin/zuoye/... 与可见标签文字）。 */
export function typeTagOf(node: Element): string {
  const parts: string[] = [];
  for (const el of safeQueryAll(node, '.tag, [class*="tag"]')) {
    const text = compactText(el);
    if (text && text.length <= 24 && !parts.includes(text)) parts.push(text);
  }
  for (const use of safeQueryAll(node, 'use')) {
    const href = String(use.getAttribute('xlink:href') || use.getAttribute('href') || '');
    const token = href
      .replace(/^#/, '')
      .replace(/^icon[-_]?/i, '')
      .toLowerCase();
    if (token && token.length <= 24 && !parts.includes(token)) parts.push(token);
  }
  return parts.join(' ');
}

/** 无 href 的可点击卡片：用 data-* 属性或标题生成稳定去重键。 */
function clickKeyOf(node: Element, title: string): string {
  for (const attr of [
    'data-course-id',
    'data-item-id',
    'data-leaf-id',
    'data-syllabus-id',
    'data-video-id',
    'data-id',
    'data-key',
  ]) {
    const value = String(node.getAttribute(attr) ?? '').trim();
    if (value) return `${attr}:${value}`;
  }
  const id = String(node.id ?? '').trim();
  if (id) return `id:${id}`;
  return `title:${title}`;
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
  /** 允许没有 `<a href>` 的可点击卡片选择器（仅限明确列出的平台结构）。 */
  clickOnlySelectors?: readonly string[];
  /**
   * 折叠容器内也接受的可点击卡片选择器（智慧树 AI 智慧课程的知识模块/单元树：
   * 未展开的单元里叶子是 display:none，但点击头/叶子仍会加载对应资源）。
   * 只对这里明确列出的选择器放开可见性要求。
   */
  clickOnlyHiddenSelectors?: readonly string[];
  /** 卡片内标题选择器，按顺序取第一个可见非空。 */
  titleSelectors?: readonly string[];
  /** 卡片内状态选择器；读不到时回退整卡文本。 */
  statusSelectors?: readonly string[];
  /** 单元/章节标题选择器。 */
  unitSelectors?: readonly string[];
  /** 只保留匹配该正则的链接（默认允许同源 http/https）。 */
  urlAllow?: RegExp;
  /** 允许的站点域名后缀（通常传平台 hosts）；不传时只允许当前页面同源。 */
  allowedHosts?: readonly string[];
  /** 单次扫描上限，默认 400。 */
  maxTasks?: number;
}

function hostAllowed(
  href: string,
  base: string,
  allowedHosts?: readonly string[],
): boolean {
  let host = '';
  try {
    host = new URL(href).hostname.toLowerCase();
  } catch {
    return false;
  }
  let hosts: readonly string[] = allowedHosts ?? [];
  if (!hosts.length) {
    try {
      hosts = [new URL(base).hostname.toLowerCase()];
    } catch {
      hosts = [];
    }
  }
  if (!hosts.length) return true;
  return hosts.some((allowed) => {
    const suffix = String(allowed).toLowerCase();
    return host === suffix || host.endsWith(`.${suffix}`);
  });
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

function titleOf(
  node: Element,
  selectors: readonly string[],
  win?: Window | null,
  allowHidden = false,
): string {
  for (const selector of selectors) {
    for (const element of safeQueryAll(node, selector)) {
      if (element === node) continue;
      if (!allowHidden && !isReallyVisible(element, win)) continue;
      const text = compactText(element);
      if (text.length >= 2 && text.length <= 160) return text;
    }
  }
  return compactText(node).slice(0, 160);
}

function unitOf(
  node: Element,
  selectors: readonly string[],
  win?: Window | null,
  titleSelectors?: readonly string[],
  allowHidden = false,
): string {
  for (const attr of ['data-unit', 'data-unit-name', 'data-chapter', 'data-section']) {
    const value = String(node.getAttribute(attr) ?? '').replace(/\s+/g, ' ').trim();
    if (value) return value.slice(0, 80);
  }
  let current: Element | null = node.parentElement;
  for (let depth = 0; current && depth < 5; depth += 1) {
    for (const selector of selectors) {
      if (!current.matches(selector)) continue;
      // 单元标题优先用平台自己的标题选择器（如智慧树 AI 课程的 .sub-theme-name），
      // 否则默认选择器会先命中容器内第一个叶子的标题。
      const text = titleOf(
        current,
        titleSelectors ?? DEFAULT_TITLE_SELECTORS,
        win,
        allowHidden,
      );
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

  interface Candidate {
    node: Element;
    href: string;
    key: string;
    title: string;
    textLength: number;
    /** 来自「折叠容器内也接受」的白名单选择器（隐藏叶子仍是任务，不是标题容器）。 */
    allowHidden: boolean;
  }
  const byKey = new Map<string, Candidate>();
  const ordered: Candidate[] = [];

  const accept = (candidate: Candidate): void => {
    const existing = byKey.get(candidate.key);
    if (!existing) {
      byKey.set(candidate.key, candidate);
      ordered.push(candidate);
    } else if (candidate.textLength < existing.textLength) {
      // 嵌套卡片：用更短的叶子文本替换外层容器。
      const index = ordered.indexOf(existing);
      if (index >= 0) ordered[index] = candidate;
      byKey.set(candidate.key, candidate);
    }
  };

  const hiddenAllowed = (node: Element): boolean =>
    Boolean(profile.clickOnlyHiddenSelectors?.some((selector) => node.matches(selector)));

  const addNode = (node: Element, allowNoHref: boolean, allowHidden = false): void => {
    if (!allowHidden && !isReallyVisible(node, win)) return;
    const fullText = compactText(node);
    if (!fullText || fullText.length > 500) return;
    const href = hrefOf(node, base);
    if (href) {
      if (!/^https?:/i.test(href)) return;
      if (!hostAllowed(href, base, profile.allowedHosts)) return;
      if (profile.urlAllow && !profile.urlAllow.test(href)) return;
    } else if (!allowNoHref) {
      return;
    }
    const title = titleOf(node, titleSelectors, win, allowHidden);
    if (!title || NAV_TEXT_RE.test(title)) return;
    let key = href ? `href:${href}` : `click:${clickKeyOf(node, title)}`;
    if (!href) {
      // 无链接卡片：把单元拼进 key，避免不同单元里的同名叶子（如「Language Points」）被去重合并
      const unit = unitOf(node, unitSelectors, win, titleSelectors, allowHidden);
      if (unit) key += `@${unit.slice(0, 40)}`;
    }
    accept({ node, href, key, title, textLength: fullText.length, allowHidden });
  };

  for (const selector of profile.selectors) {
    for (const node of safeQueryAll(doc, selector)) addNode(node, false);
    if (ordered.length >= maxTasks) break;
  }

  // 无 href 的可点击卡片（雨课堂 v2 / 知到 SPA 目录）：只认明确列出的选择器，
  // 并剔除包含其它候选的外层容器，避免「批量区父节点 + 子项」重复。
  if (ordered.length < maxTasks && profile.clickOnlySelectors?.length) {
    const clickNodes: Element[] = [];
    for (const selector of profile.clickOnlySelectors) {
      for (const node of safeQueryAll(doc, selector)) {
        if (isReallyVisible(node, win) || hiddenAllowed(node)) clickNodes.push(node);
      }
    }
    const innermost = clickNodes.filter(
      (node) => !clickNodes.some((other) => other !== node && node.contains(other)),
    );
    for (const node of innermost) {
      if (ordered.length >= maxTasks) break;
      addNode(node, true, hiddenAllowed(node));
    }
  }

  return ordered.slice(0, maxTasks).map(({ node, href, key, title, allowHidden }, index) => {
    // 状态：先读平台状态选择器，读不出再回退整卡文本
    const statusSource = statusSelectors
      .map((selector) => compactText(node.querySelector(selector)))
      .filter(Boolean)
      .join(' ');
    const { status, statusText } = statusFromCard(
      node,
      statusSource || compactText(node),
      win,
      allowHidden,
    );
    const unit = unitOf(node, unitSelectors, win, titleSelectors, hiddenAllowed(node));
    const tagText = typeTagOf(node);
    // 课堂签到/公告/直播等不是可自动执行的学习任务
    if (tagText.split(/\s+/).some((tag) => NON_TASK_TAG_RE.test(tag))) {
      return null;
    }
    const typeText = tagText
      ? tagText
      : safeQueryAll(node, '[class*="type"], [class*="kind"]')
          .map((el) => compactText(el))
          .filter((text) => text && text.length <= 24)
          .join(' ');
    // 标题/链接读不出题型时，再看卡片里的类型标签（雨课堂 .tag、知到题型标签等）
    let kind = taskKindFromText(`${title} ${typeText}`, href);
    // 考试区域（雨课堂 kaoshi / 标题含「考试」）不自动作答，按未适配处理
    if (kind === 'quiz' && EXAM_TEXT_RE.test(`${title} ${typeText}`)) kind = 'unknown';
    // 过滤单元/章节标题容器：无类型标签、无状态、无链接，只是分组标题。
    // 真实雨课堂 studentLog 目录里，单元标题也会命中 .content-box section；
    // 不能用 typeText 判断，因为它可能来自泛化的 [class*="type"] 子节点。
    // 白名单隐藏叶子（allowHidden）是配置里明确的目录任务项，不参与该过滤。
    if (
      kind === 'unknown' &&
      status === 'unknown' &&
      !href &&
      !tagText &&
      !allowHidden
    ) {
      return null;
    }
    const task: CatalogTask = {
      id: hashTaskId(platform, key),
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
      _element: node,
      _directory_url: base,
    };
    return task;
  }).filter((task): task is CatalogTask => Boolean(task));
}
