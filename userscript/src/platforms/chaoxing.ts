/**
 * 学习通 / 超星（chaoxing）适配层：目录扫描 + work/练习自动作答。
 *
 * 学习通课程页的章节列表与练习内容都在 iframe 里：
 * - 练习页的嵌套 iframe 同源，可直接递归读取题目；
 * - 课程目录 iframe（`#frame_content-zj`）对顶层 JS 不可访问，需要注入 iframe 工作器，
 *   通过 postMessage 把章节列表回传给顶层（`@match` 已覆盖 `*.chaoxing.com`）。
 *
 * 作答（rc.15，DOM 路线，见 chaoxingSolver.ts）：
 * - `solveCurrentPage` 三态分诊：作答页（`a.btnSubmit`「提交」）→ 自动作答；
 *   已批阅/已完成（`.myAnswerBx` 等）→ already_done 并按 qId 缓存答案；
 *   壳/未识别（无 `.TiMu`，如实践作业文档提交活动）→ skipped_unsupported；
 * - 作答前先 `isExamPage` 硬拦截考试卷（只覆盖 workA/doHomeWorkNew 家族）；
 * - studentstudy 壳页上 work iframe 未挂载时，走「章节测验 tab → jobid 壳 →
 *   frame_content work 页」点击链（`openChaoxingWork`，ktoken/enc 一次性凭据
 *   不能存深链）；iframe 工作器新增 `open-work` 消息类型。
 */

import { isReallyVisible, safeClick } from '../browser/domUtils';
import type { PageKind } from '../browser/playerDetect';
import type { CatalogTask } from '../types/models';
import { compactText, hashTaskId, statusFromText } from './dom';
import { isExamPage } from './examGuard';
import { hasVisiblePasswordForm, readPageLoginState } from './login';
import { currentHref, pathOf, routeOf } from './url';
import {
  collectChaoxingDocuments,
  findChaoxingSubmitButton,
  harvestChaoxingAnswerCache,
  looksLikeStudentstudy,
  openChaoxingWork,
  parseChaoxingQuestions,
  saveChaoxingAnswers,
  solveChaoxingWork,
  type ChaoxingParsedQuestion,
} from './chaoxingSolver';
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

function pageKindFrom(win: Window | null, doc: Document | null): PlatformPageKind {
  if (!doc && !win) return 'other';
  const href = currentHref(win);
  const path = pathOf(href);
  const route = routeOf(href) || path;
  if (LOGIN_PATH_RE.test(href) || hasVisiblePasswordForm(doc, win)) return 'login';
  if (TASK_PATH_RE.test(route)) return 'task';
  if (CATALOG_PATH_RE.test(route)) return 'catalog';
  // 兜底：iframe 里已经渲染出题目容器/提交按钮时按任务页处理
  const docs = collectChaoxingDocuments(doc);
  if (docs.some((item) => item.querySelector('.TiMu, .Zy_TItle, .btnSubmit'))) return 'task';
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
        | {
            source?: string;
            type?: string;
            requestId?: string;
            tasks?: CatalogPayload[];
            opened?: boolean;
            result?: string;
          }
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

/** 注入到课程目录 iframe 内：接收顶层扫描/打开请求，回传章节列表；`open-work` 在 worker 文档内走点击链。 */
export function installChaoxingIframeWorker(win: Window, doc: Document): void {
  if (installedWorkers.has(win)) return;
  installedWorkers.add(win);
  win.addEventListener('message', (event) => {
    const data = event.data as
      | { source?: string; type?: string; requestId?: string; title?: string }
      | null;
    if (!data || data.source !== BRIDGE_SOURCE) return;
    if (event.source !== win.parent) return;
    // 不透明源（'null'）或空 origin（jsdom / 部分嵌入场景）一律回 '*'
    const origin = !event.origin || event.origin === 'null' ? '*' : event.origin;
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
      return;
    }
    if (data.type === 'open-work') {
      void openChaoxingWork(doc, { title: String(data.title ?? ''), timeoutMs: 15000 })
        .then((result) => {
          win.parent?.postMessage(
            {
              source: BRIDGE_SOURCE,
              type: 'open-work-result',
              requestId: data.requestId,
              result,
            },
            origin,
          );
        })
        .catch(() => {
          win.parent?.postMessage(
            {
              source: BRIDGE_SOURCE,
              type: 'open-work-result',
              requestId: data.requestId,
              result: 'not_ready',
            },
            origin,
          );
        });
    }
  });
}

/** 题型统计摘要（沿用只读版的「已读取 N 题（单选 x / …）」文案）。 */
function chaoxingQuestionSummary(questions: readonly ChaoxingParsedQuestion[]): {
  summary: string;
  questionTypes: string[];
} {
  let single = 0;
  let multiple = 0;
  let judge = 0;
  let other = 0;
  for (const question of questions) {
    if (question.type === 'single_choice') single += 1;
    else if (question.type === 'multiple_choice') multiple += 1;
    else if (question.type === 'true_false') judge += 1;
    else other += 1;
  }
  const summary =
    `已读取 ${questions.length} 题（单选 ${single} / 多选 ${multiple} / 判断 ${judge}` +
    (other ? ` / 其他 ${other}` : '') +
    '）';
  return { summary, questionTypes: questionTypesOf(questions) };
}

function questionTypesOf(questions: readonly ChaoxingParsedQuestion[]): string[] {
  const order: ChaoxingParsedQuestion['type'][] = [
    'single_choice',
    'multiple_choice',
    'true_false',
    'fill_blank',
    'unsupported',
  ];
  const present = new Set(questions.map((question) => question.type));
  return order.filter((type) => present.has(type));
}

/** solveCurrentPage 可选扩展字段（测试注入：缩短提交校验等待 / 注入 cxsecret 映射表）。 */
interface ChaoxingSolveContext extends PlatformSolveContext {
  submitVerifyMs?: number;
  secretMap?: Readonly<Record<string, string>>;
  /** 页面字体 cmap 码位集合（测试注入；缺省从文档实时读取）。 */
  secretCodepoints?: Set<number> | null;
}

export const chaoxingPlatform: PlatformAdapter = {
  id: 'chaoxing',
  displayName: '学习通',
  hosts: ['chaoxing.com', 'chaoxing.net'],
  capabilities: {
    scan: true,
    study: false,
    solve: true,
    loginState: true,
    supportedTaskKinds: ['quiz'],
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
    const docs = collectChaoxingDocuments(options.doc ?? null);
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
    const docs = collectChaoxingDocuments(context.doc ?? null);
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
    // studentstudy 壳页：work 模块 iframe 尚未挂载 → 「章节测验 tab → jobid 壳 →
    // frame_content work 页」点击链（每步轮询等 iframe 挂载，ktoken 一次性凭据
    // 不能存深链）。
    if (looksLikeStudentstudy(docs)) {
      const { openWorkTimeoutMs } = context as PlatformOpenContext & { openWorkTimeoutMs?: number };
      const result = await openChaoxingWork(context.doc ?? null, {
        title: task.l1_title,
        signal: context.signal,
        logger: context.logger,
        timeoutMs: openWorkTimeoutMs ?? 20000,
      });
      if (result === 'opened') return 'opened';
      if (result === 'aborted') return 'skipped';
      // 兜底：studentstudy 整体位于 iframe 内时由工作器在自己的文档里走点击链
      const contentFrame = findCatalogFrame(context.doc ?? null);
      if (contentFrame) {
        const response = await requestFromFrame<{ result?: string }>(
          context.win ?? null,
          contentFrame,
          { type: 'open-work', title: task.l1_title },
          'open-work-result',
          22000,
        );
        if (response?.result === 'opened') return 'opened';
      }
      return 'not_ready';
    }
    if (task._element?.isConnected) {
      safeClick(task._element, context.win);
      return 'opened';
    }
    return 'not_opened';
  },

  async solveCurrentPage(context): Promise<PlatformSolveResult> {
    const rootDoc = context.doc ?? null;
    let docs = collectChaoxingDocuments(rootDoc);
    let exerciseDoc = docs.find((item) => item.querySelector('.TiMu')) ?? null;
    if (!exerciseDoc && looksLikeStudentstudy(docs)) {
      // studentstudy 壳页上 work 模块还没挂载：先走点击链再找题目
      const opened = await openChaoxingWork(rootDoc, {
        title: context.task?.l1_title,
        signal: context.signal,
        logger: context.logger,
        timeoutMs: 20000,
      });
      if (opened === 'opened') {
        docs = collectChaoxingDocuments(rootDoc);
        exerciseDoc = docs.find((item) => item.querySelector('.TiMu')) ?? null;
      }
    }
    if (!exerciseDoc) {
      return {
        outcome: 'skipped_unsupported',
        reason: '学习通：当前页面未识别到题目（仅支持读取章节/练习页）',
      };
    }
    const win = exerciseDoc.defaultView ?? context.win ?? null;
    // 考试卷硬拦截：URL/考试 DOM/考试文本任一命中即跳过（只覆盖 work 家族）
    if (isExamPage(exerciseDoc, context.win ?? win)) {
      return {
        outcome: 'skipped_unsupported',
        reason: '学习通：检测到考试页，已跳过自动作答',
      };
    }
    // 三态分诊：已批阅/已完成 → already_done（顺带缓存答案）；作答页 → 作答；壳 → 只读
    const { submitVerifyMs, secretMap, secretCodepoints } = context as ChaoxingSolveContext;
    const questions = parseChaoxingQuestions(exerciseDoc, win, { secretMap, secretCodepoints });
    const { summary, questionTypes } = chaoxingQuestionSummary(questions);
    const submit = findChaoxingSubmitButton(exerciseDoc, win);
    const reviewedMark = Boolean(
      exerciseDoc.querySelector('.myAnswerBx, .correctAnswerBx'),
    );
    const bodyText = exerciseDoc.body ? compactText(exerciseDoc.body) : '';
    const reviewed =
      reviewedMark || (!submit && /查看已批阅|已完成|本次成绩/.test(bodyText));
    if (reviewed) {
      const harvested = harvestChaoxingAnswerCache(exerciseDoc, win);
      if (harvested.size) {
        saveChaoxingAnswers(Object.fromEntries(harvested));
        context.logger?.info?.(
          `学习通：已批阅视图缓存 ${harvested.size} 题答案（qid → 答案）`,
        );
      }
      context.logger?.info?.(`学习通：${summary}，页面已提交`);
      return {
        outcome: 'already_done',
        reason: `学习通：${summary}，页面已提交，不重复作答`,
        question_types: questionTypes,
      };
    }
    if (!submit) {
      return {
        outcome: 'skipped_unsupported',
        reason: `学习通：${summary}，当前适配层只读，不自动作答`,
        question_types: questionTypes,
      };
    }
    return solveChaoxingWork({
      doc: exerciseDoc,
      win: context.win ?? win,
      signal: context.signal,
      logger: context.logger,
      askAi: context.askAi,
      submitVerifyMs,
      secretMap,
      secretCodepoints,
    });
  },
};