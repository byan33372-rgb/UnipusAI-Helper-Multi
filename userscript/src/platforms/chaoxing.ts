/**
 * 学习通 / 超星（chaoxing）只读适配层。
 *
 * 学习通课程页的章节列表与练习内容都在 iframe 里：
 * - 练习页的嵌套 iframe 同源，可直接递归读取题目；
 * - 课程目录 iframe（`#frame_content-zj`）对顶层 JS 不可访问，需要注入 iframe 工作器，
 *   通过 postMessage 把章节列表回传给顶层（`@match` 已覆盖 `*.chaoxing.com`）。
 *
 * 当前不做自动作答/提交：返回 already_done（已提交）或 skipped_unsupported（只读），
 * 避免把「读取」误当成「完成」。
 */

import { isReallyVisible, safeClick } from '../browser/domUtils';
import type { PageKind } from '../browser/playerDetect';
import type { CatalogTask } from '../types/models';
import { compactText, hashTaskId, statusFromText } from './dom';
import { hasVisiblePasswordForm, readPageLoginState } from './login';
import { currentHref, pathOf, routeOf } from './url';
import type {
  PlatformAdapter,
  PlatformLoginState,
  PlatformOpenContext,
  PlatformOpenResult,
  PlatformPageKind,
  PlatformScanOptions,
  PlatformSolveContext,
  PlatformSolveResult,
} from './types';

const LOGIN_PATH_RE = /\/login(?:\/|$)|passport2\.chaoxing\.com/i;
const TASK_PATH_RE =
  /\/mycourse\/studentstudy|\/mooc-ans\/work\/|\/work\/|\/exam(?:\/|$)|\/knowledge\//i;
const CATALOG_PATH_RE = /\/space\/index|\/mycourse\/stu|\/mycourse\/studentcourse|\/course\//i;
const BRIDGE_SOURCE = 'unipus-chaoxing';
const BRIDGE_TIMEOUT_MS = 1600;

interface CatalogPayload {
  id: string;
  title: string;
  status: CatalogTask['status'];
  kind: CatalogTask['task_kind'];
  url: string;
}

/** 递归收集当前页与同源 iframe 文档（学习通章节/练习都在 iframe 里）。 */
function collectReadableDocuments(root: Document | null): Document[] {
  const result: Document[] = [];
  const seen = new Set<Document>();
  const walk = (doc: Document | null, depth: number): void => {
    if (!doc || seen.has(doc) || depth > 4) return;
    seen.add(doc);
    result.push(doc);
    for (const frame of doc.querySelectorAll('iframe')) {
      let child: Document | null = null;
      try {
        child = frame.contentDocument;
      } catch {
        child = null;
      }
      if (child?.body) walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return result;
}

function pageKindFrom(win: Window | null, doc: Document | null): PlatformPageKind {
  if (!doc && !win) return 'other';
  const href = currentHref(win);
  const path = pathOf(href);
  const route = routeOf(href) || path;
  if (LOGIN_PATH_RE.test(href) || hasVisiblePasswordForm(doc, win)) return 'login';
  if (TASK_PATH_RE.test(route)) return 'task';
  if (CATALOG_PATH_RE.test(route)) return 'catalog';
  // 兜底：iframe 里已经渲染出题目容器时按任务页处理
  const docs = collectReadableDocuments(doc);
  if (docs.some((item) => item.querySelector('.TiMu, .Zy_TItle'))) return 'task';
  return 'other';
}

function classify(kind: PlatformPageKind): PageKind {
  if (kind === 'login') return 'sso';
  if (kind === 'catalog') return 'ucloud_directory';
  if (kind === 'task') return 'player_v2';
  return 'other';
}

/** 章节条目标题：去掉「1.4」编号与状态文案。 */
function catalogTitleOf(node: Element): string {
  const anchor = node.querySelector('a.clicktitle') ?? node.querySelector('.catalog_name') ?? node;
  return compactText(anchor)
    .replace(/^\s*\d+(?:\.\d+)*\s*[、.．]?\s*/, '')
    .trim();
}

function taskKindOf(title: string): CatalogTask['task_kind'] {
  if (/(?:练习|作业|测验|考试|试题)/.test(title)) return 'quiz';
  if (/(?:视频|微课|录播)/.test(title)) return 'video';
  if (/(?:课件|文档|资料|阅读)/.test(title)) return 'document';
  return 'unknown';
}

function findCatalogFrame(doc: Document | null): HTMLIFrameElement | null {
  if (!doc) return null;
  try {
    return doc.querySelector<HTMLIFrameElement>(
      'iframe#frame_content-zj, iframe[src*="studentcourse"]',
    );
  } catch {
    return null;
  }
}

/** 扫描单个文档里的学习通章节条目（顶层或 iframe 内均可调用）。 */
export function scanChaoxingCatalog(doc: Document | null, win?: Window | null): CatalogTask[] {
  if (!doc) return [];
  const tasks: CatalogTask[] = [];
  const seen = new Set<string>();
  for (const node of doc.querySelectorAll('.catalog_title, .chapter_item')) {
    if (!isReallyVisible(node, win ?? doc.defaultView ?? null)) continue;
    const title = catalogTitleOf(node);
    if (!title || seen.has(title)) continue;
    const statusText = compactText(node.querySelector('.catalog_state, .catalog_task'));
    const { status } = statusFromText(statusText);
    const kind = taskKindOf(title);
    // 章节分组标题（无任务类型、无完成状态）不算任务
    if (kind === 'unknown' && status === 'unknown') continue;
    seen.add(title);
    tasks.push({
      id: hashTaskId('chaoxing', `title:${title}`),
      l1_idx: tasks.length,
      l2_idx: 0,
      l1_title: title,
      l2_title: '',
      display: title,
      is_l2: false,
      is_compulsory: true,
      section: '',
      status,
      status_text: statusText,
      is_scored: null,
      url: '',
      task_kind: kind,
      platform: 'chaoxing',
      _element: node,
      _directory_url: currentHref(win),
    });
  }
  return tasks;
}

/** 点击指定标题的章节条目（iframe 工作器内调用）。 */
export function clickChaoxingCatalogTask(
  doc: Document | null,
  win: Window | null,
  title: string,
): boolean {
  if (!doc) return false;
  for (const node of doc.querySelectorAll('.catalog_title, .chapter_item')) {
    if (catalogTitleOf(node) !== title) continue;
    safeClick(node.querySelector('a.clicktitle') ?? node, win);
    return true;
  }
  return false;
}

export function serializeChaoxingTasks(tasks: readonly CatalogTask[]): CatalogPayload[] {
  return tasks.map((task) => ({
    id: String(task.id ?? ''),
    title: task.l1_title,
    status: task.status,
    kind: task.task_kind ?? 'unknown',
    url: task.url ?? '',
  }));
}

function payloadToTask(payload: CatalogPayload, index: number, win: Window | null): CatalogTask {
  return {
    id: payload.id || hashTaskId('chaoxing', `title:${payload.title}`),
    l1_idx: index,
    l2_idx: 0,
    l1_title: payload.title,
    l2_title: '',
    display: payload.title,
    is_l2: false,
    is_compulsory: true,
    section: '',
    status: payload.status,
    status_text: '',
    is_scored: null,
    url: payload.url,
    task_kind: payload.kind,
    platform: 'chaoxing',
    _element: null,
    _directory_url: currentHref(win),
  };
}

function requestFromFrame<T>(
  win: Window | null,
  frame: HTMLIFrameElement,
  message: Record<string, unknown>,
  responseType: string,
  timeoutMs = BRIDGE_TIMEOUT_MS,
): Promise<T | null> {
  return new Promise((resolve) => {
    const target = frame.contentWindow;
    if (!win || !target) {
      resolve(null);
      return;
    }
    const requestId = `${responseType}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let timer: number | null = null;
    const cleanup = (): void => {
      win.removeEventListener('message', handler);
      if (timer !== null) {
        try {
          win.clearTimeout(timer);
        } catch {
          // ignore
        }
        timer = null;
      }
    };
    const handler = (event: MessageEvent): void => {
      if (event.source !== target) return;
      const data = event.data as
        | { source?: string; type?: string; requestId?: string; tasks?: CatalogPayload[]; opened?: boolean }
        | null;
      if (!data || data.source !== BRIDGE_SOURCE || data.type !== responseType) return;
      if (data.requestId !== requestId) return;
      cleanup();
      resolve(data as T);
    };
    win.addEventListener('message', handler);
    timer = win.setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);
    try {
      target.postMessage({ ...message, source: BRIDGE_SOURCE, requestId }, '*');
    } catch {
      cleanup();
      resolve(null);
    }
  });
}

const installedWorkers = new WeakSet<Window>();

/** 注入到课程目录 iframe 内：接收顶层扫描/打开请求，回传章节列表。 */
export function installChaoxingIframeWorker(win: Window, doc: Document): void {
  if (installedWorkers.has(win)) return;
  installedWorkers.add(win);
  win.addEventListener('message', (event) => {
    const data = event.data as
      | { source?: string; type?: string; requestId?: string; title?: string }
      | null;
    if (!data || data.source !== BRIDGE_SOURCE) return;
    if (event.source !== win.parent) return;
    const origin = event.origin === 'null' ? '*' : event.origin;
    if (data.type === 'scan-catalog') {
      const tasks = scanChaoxingCatalog(doc, win);
      win.parent?.postMessage(
        {
          source: BRIDGE_SOURCE,
          type: 'catalog-result',
          requestId: data.requestId,
          tasks: serializeChaoxingTasks(tasks),
        },
        origin,
      );
      return;
    }
    if (data.type === 'open-task') {
      const opened = clickChaoxingCatalogTask(doc, win, String(data.title ?? ''));
      win.parent?.postMessage(
        {
          source: BRIDGE_SOURCE,
          type: 'open-result',
          requestId: data.requestId,
          opened,
        },
        origin,
      );
    }
  });
}

export const chaoxingPlatform: PlatformAdapter = {
  id: 'chaoxing',
  displayName: '学习通',
  hosts: ['chaoxing.com', 'chaoxing.net'],
  capabilities: {
    scan: true,
    study: false,
    solve: false,
    loginState: true,
    supportedTaskKinds: [],
  },

  classifyPage(win, doc): PageKind {
    return classify(pageKindFrom(win, doc));
  },

  pageKind(win, doc): PlatformPageKind {
    return pageKindFrom(win, doc);
  },

  readLoginState(win, doc): PlatformLoginState {
    return readPageLoginState(win, doc, {
      cookieNames: ['_uid', 'UID', 'fid', 'uf', 'cx_p_token', 'xxtenc'],
      storageKeys: [],
      userSelectors: ['.username', '.userinfo', '.user-name', '.name'],
      loggedInSelectors: ['.userinfo', '#userSpace', 'img[alt="头像"]'],
      loginPathRe: LOGIN_PATH_RE,
    });
  },

  catalogUrl(win, doc): string {
    return pageKindFrom(win, doc) === 'catalog' ? currentHref(win) : '';
  },

  async scanTasks(options: PlatformScanOptions): Promise<CatalogTask[]> {
    const win = options.win ?? null;
    // 1) 同源 iframe 可直接读（练习页/部分课程页）
    const docs = collectReadableDocuments(options.doc ?? null);
    const direct = docs.flatMap((doc) => scanChaoxingCatalog(doc, win ?? doc.defaultView ?? null));
    if (direct.length) return direct;
    // 2) 课程目录 iframe 对顶层不可访问：postMessage 请求 iframe 工作器
    const frame = findCatalogFrame(options.doc ?? null);
    if (frame) {
      const response = await requestFromFrame<{ tasks?: CatalogPayload[] }>(
        win,
        frame,
        { type: 'scan-catalog' },
        'catalog-result',
      );
      const tasks = response?.tasks ?? [];
      if (tasks.length) return tasks.map((task, index) => payloadToTask(task, index, win));
    }
    return [];
  },

  async openTask(task, context): Promise<PlatformOpenResult> {
    if (context.signal?.aborted) return 'skipped';
    if (task.url) {
      context.navigate(task.url);
      return 'opened';
    }
    const docs = collectReadableDocuments(context.doc ?? null);
    for (const doc of docs) {
      if (clickChaoxingCatalogTask(doc, context.win ?? null, task.l1_title)) return 'opened';
    }
    const frame = findCatalogFrame(context.doc ?? null);
    if (frame) {
      const response = await requestFromFrame<{ opened?: boolean }>(
        context.win ?? null,
        frame,
        { type: 'open-task', title: task.l1_title },
        'open-result',
        1200,
      );
      if (response?.opened) return 'opened';
    }
    if (task._element?.isConnected) {
      safeClick(task._element, context.win);
      return 'opened';
    }
    return 'not_opened';
  },

  async solveCurrentPage(context): Promise<PlatformSolveResult> {
    const docs = collectReadableDocuments(context.doc ?? null);
    const exerciseDoc = docs.find((item) => item.querySelector('.TiMu')) ?? null;
    if (!exerciseDoc) {
      return {
        outcome: 'skipped_unsupported',
        reason: '学习通：当前页面未识别到题目（仅支持读取章节/练习页）',
      };
    }
    const questions = [...exerciseDoc.querySelectorAll('.TiMu')];
    let single = 0;
    let multiple = 0;
    let judge = 0;
    let other = 0;
    for (const question of questions) {
      const typeText = compactText(question.querySelector('.newZy_TItle'));
      if (/单选/.test(typeText)) single += 1;
      else if (/多选/.test(typeText)) multiple += 1;
      else if (/判断/.test(typeText)) judge += 1;
      else other += 1;
    }
    const submitted =
      Boolean(exerciseDoc.querySelector('.myAnswerBx, .correctAnswerBx')) ||
      /查看已批阅|已完成|本次成绩/.test(compactText(exerciseDoc.body));
    const summary =
      `已读取 ${questions.length} 题（单选 ${single} / 多选 ${multiple} / 判断 ${judge}` +
      (other ? ` / 其他 ${other}` : '') +
      '）';
    context.logger?.info?.(`学习通：${summary}${submitted ? '，页面已提交' : ''}`);
    return {
      outcome: submitted ? 'already_done' : 'skipped_unsupported',
      reason:
        `学习通：${summary}` +
        (submitted ? '，页面已提交，不重复作答' : '，当前适配层只读，不自动作答'),
      question_types: [
        ...(single ? ['single_choice'] : []),
        ...(multiple ? ['multiple_choice'] : []),
        ...(judge ? ['true_false'] : []),
        ...(other ? ['unsupported'] : []),
      ],
    };
  },
};
