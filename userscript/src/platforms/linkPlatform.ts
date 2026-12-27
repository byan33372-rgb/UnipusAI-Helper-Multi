/**
 * 雨课堂 / 知到这类「目录是链接卡片、任务是标准 HTML5 视频」平台的通用适配器工厂。
 *
 * 平台差异只在配置里：域名、登录 cookie/localStorage、目录/任务 URL 正则、
 * 卡片选择器、未适配题型的提示文案。扫描、打开、视频执行与登录态探测共用一套逻辑。
 */

import { safeClick } from '../browser/domUtils';
import { isReallyVisible } from '../browser/domUtils';
import { hasVisiblePasswordForm, readPageLoginState } from './login';
import { scanCatalogCards, type CardScanProfile } from './dom';
import { isExamPage } from './examGuard';
import { isExamloopExamPage, solveExamloopPage } from './examloop';
import { isDocTriageApplicable, triageDocumentLeaf } from './docTriage';
import { playMediaToEnd } from './media';
import { solveQuizPage } from './quizSolver';
import { resolveQuizDocument } from './quizParser';
import { currentHref, pathOf, routeOf } from './url';
import type { PageKind } from '../browser/playerDetect';
import type { CatalogTask } from '../types/models';
import type {
  PlatformAdapter,
  PlatformCapabilities,
  PlatformId,
  PlatformLoginState,
  PlatformOpenContext,
  PlatformOpenResult,
  PlatformPageKind,
  PlatformScanOptions,
  PlatformSolveContext,
  PlatformSolveResult,
} from './types';

export interface LinkPlatformConfig {
  id: PlatformId;
  displayName: string;
  hosts: readonly string[];
  cookieNames: readonly string[];
  storageKeys: readonly string[];
  userSelectors: readonly string[];
  /** 无文本的登录信号（头像/用户菜单等）；任一可见即视为已登录。 */
  loggedInSelectors?: readonly string[];
  loginPathRe: RegExp;
  catalogPathRe: RegExp;
  taskPathRe: RegExp;
  catalogSelectors: readonly string[];
  /**
   * 允许「没有 href 的可点击卡片」的目录选择器（雨课堂 v2 / 知到的目录项
   * 点击后由 SPA 路由或新开标签打开，DOM 里没有 `<a href>`）。
   * 只对这里列出的明确选择器放开，泛化兜底选择器仍要求有链接。
   */
  clickOnlySelectors?: readonly string[];
  /**
   * 「目录树 + 播放器」混合页的明确目录树标记（如智慧树 AI 智慧课程的学习页：
   * 左侧知识模块/单元/资源树 + 右侧视频播放器）。可见即优先判目录，
   * 不被同屏的 video/audio 抢先进成任务页，保证目录扫描与批量接力可用。
   */
  hybridCatalogSelectors?: readonly string[];
  /** 折叠容器内也接受的可点击卡片选择器（智慧树 AI 课程未展开单元里的叶子）。 */
  clickOnlyHiddenSelectors?: readonly string[];
  /**
   * 扫描前展开折叠树（智慧树 AI 课程知识模块/单元树懒挂载：刚加载时 DOM 里只有
   * 活动单元，未挂载单元的叶子既扫不到也重定位不到）。扫描/重定位前点击折叠头
   * 展开并等待挂载；`selector` 命中可折叠头，父项 `.el-collapse-item` 无
   * `is-active` 视为折叠。
   */
  preScanExpand?: {
    selector: string;
    rounds?: number;
    settleMs?: number;
  };
  titleSelectors?: readonly string[];
  statusSelectors?: readonly string[];
  unitSelectors?: readonly string[];
  urlAllow: RegExp;
  maxTasks?: number;
  quizReason: string;
  documentReason: string;
  capabilities?: Partial<PlatformCapabilities>;
}

/** 只认可见元素：目录页里隐藏的弹窗/输入框不能把页面误判成任务页。 */
function hasVisibleMatch(
  doc: Document | null,
  win: Window | null,
  selector: string,
): boolean {
  if (!doc) return false;
  try {
    return [...doc.querySelectorAll(selector)].some((element) => isReallyVisible(element, win));
  } catch {
    return false;
  }
}

/** 明确的答题页容器（不含泛化的 textarea / question class，避免误伤目录页搜索框）。 */
const STRONG_QUIZ_SELECTOR =
  '.subject_node, .q_main, #playTopic-dialog, [class*="topic-dialog"], .container-problem, .problem-box, [class*="quiz"], [class*="exam"], [class*="homework"]';
const WEAK_QUIZ_SELECTOR = '[class*="question"], textarea';
const CATALOG_LINK_SELECTOR = 'a[href], [data-url], [data-href], [data-link]';

function pageKindFrom(
  config: LinkPlatformConfig,
  win: Window | null,
  doc: Document | null,
): PlatformPageKind {
  if (!doc && !win) return 'other';
  const href = currentHref(win);
  const path = pathOf(href);
  const route = routeOf(href) || path;
  if (config.loginPathRe.test(path) || hasVisiblePasswordForm(doc, win)) return 'login';

  // 「目录树 + 播放器」混合页：明确的目录树标记先于媒体元素判目录。
  for (const selector of config.hybridCatalogSelectors ?? []) {
    if (hasVisibleMatch(doc, win, selector)) return 'catalog';
  }

  // 视频/音频媒体元素与明确答题容器最优先（含同源 iframe：雨课堂 exercise 在 iframe 里）。
  const resolved = resolveQuizDocument(doc, win) ?? doc;
  const resolvedWin = resolved?.defaultView ?? win;
  if (hasVisibleMatch(resolved, resolvedWin, 'video, audio')) return 'task';
  if (hasVisibleMatch(resolved, resolvedWin, STRONG_QUIZ_SELECTOR)) return 'task';

  // 明确的任务 URL 先于目录正则：ai-workspace/lms-graph 是目录，但 /exercise/ 是任务页。
  if (config.taskPathRe.test(route)) return 'task';
  if (config.catalogPathRe.test(route)) return 'catalog';

  for (const selector of config.catalogSelectors) {
    let elements: Element[];
    try {
      elements = [...(doc?.querySelectorAll(selector) ?? [])];
    } catch {
      continue;
    }
    // 目录兜底只认可含链接/数据链接的可见条目：播放器外壳、空容器不算目录
    if (
      elements.some(
        (element) =>
          isReallyVisible(element, win) &&
          (element.matches(CATALOG_LINK_SELECTOR) || Boolean(element.querySelector(CATALOG_LINK_SELECTOR))),
      )
    ) {
      return 'catalog';
    }
  }
  // 无链接的可点击目录卡片（雨课堂 v2 / 知到 SPA）
  for (const selector of config.clickOnlySelectors ?? []) {
    if (hasVisibleMatch(doc, win, selector)) return 'catalog';
  }
  if (hasVisibleMatch(doc, win, WEAK_QUIZ_SELECTOR)) return 'task';
  return 'other';
}

function classify(kind: PlatformPageKind): PageKind {
  if (kind === 'login') return 'sso';
  if (kind === 'catalog') return 'ucloud_directory';
  if (kind === 'task') return 'player_v2';
  return 'other';
}

/**
 * 扫描前展开折叠树：点击未激活的折叠头（父 `.el-collapse-item` 无 `is-active`），
 * 每轮等待挂载后再扫下一轮（模块头展开后其内单元头才进 DOM，需要多轮）。
 */
async function expandCollapsedHeaders(
  doc: Document | null,
  win: Window | null,
  config: LinkPlatformConfig,
): Promise<void> {
  const conf = config.preScanExpand;
  if (!doc || !conf) return;
  const rounds = Math.max(1, Math.trunc(conf.rounds ?? 2));
  const settleMs = Math.max(100, Math.trunc(conf.settleMs ?? 300));
  for (let round = 0; round < rounds; round += 1) {
    let headers: Element[];
    try {
      headers = [...doc.querySelectorAll(conf.selector)];
    } catch {
      return;
    }
    const collapsed = headers.filter((header) => {
      const item = header.closest('.el-collapse-item') ?? header.parentElement;
      return item !== null && !item.classList.contains('is-active');
    });
    if (!collapsed.length) return;
    for (const header of collapsed) {
      try {
        safeClick(header, win);
      } catch {
        // 单个头点击失败不阻断其余展开
      }
    }
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }
}

function inferTaskKind(doc: Document | null, win: Window | null): CatalogTask['task_kind'] {
  if (!doc) return 'unknown';
  // 题目可能在同源 iframe 里（雨课堂 #iframeExerciseId），要先解析答题文档再判断题型。
  const resolved = resolveQuizDocument(doc, win) ?? doc;
  const resolvedWin = resolved?.defaultView ?? win;
  if (hasVisibleMatch(resolved, resolvedWin, 'video, audio')) return 'video';
  if (
    hasVisibleMatch(resolved, resolvedWin, STRONG_QUIZ_SELECTOR) ||
    hasVisibleMatch(resolved, resolvedWin, WEAK_QUIZ_SELECTOR)
  ) {
    return 'quiz';
  }
  if (
    hasVisibleMatch(
      resolved,
      resolvedWin,
      '[class*="ppt"], [class*="pdf"], [class*="document"], [class*="courseware"], [class*="kejian"]',
    )
  ) {
    return 'document';
  }
  return 'unknown';
}

function unsupportedReason(config: LinkPlatformConfig, kind: CatalogTask['task_kind']): string {
  if (kind === 'quiz' || kind === 'homework') return config.quizReason;
  if (kind === 'document') return config.documentReason;
  return `${config.displayName}：未识别的任务类型，暂不自动执行`;
}

export function createLinkPlatform(config: LinkPlatformConfig): PlatformAdapter {
  const profile: CardScanProfile = {
    selectors: config.catalogSelectors,
    clickOnlySelectors: config.clickOnlySelectors,
    clickOnlyHiddenSelectors: config.clickOnlyHiddenSelectors,
    titleSelectors: config.titleSelectors,
    statusSelectors: config.statusSelectors,
    unitSelectors: config.unitSelectors,
    urlAllow: config.urlAllow,
    allowedHosts: config.hosts,
    maxTasks: config.maxTasks,
  };

  const capabilities: PlatformCapabilities = {
    scan: true,
    study: true,
    solve: true,
    loginState: true,
    supportedTaskKinds: ['video'],
    ...config.capabilities,
  };

  return {
    id: config.id,
    displayName: config.displayName,
    hosts: config.hosts,
    capabilities,

    classifyPage(win, doc): PageKind {
      return classify(pageKindFrom(config, win, doc));
    },

    pageKind(win, doc): PlatformPageKind {
      return pageKindFrom(config, win, doc);
    },

    readLoginState(win, doc): PlatformLoginState {
      return readPageLoginState(win, doc, {
        cookieNames: config.cookieNames,
        storageKeys: config.storageKeys,
        userSelectors: config.userSelectors,
        loggedInSelectors: config.loggedInSelectors,
        loginPathRe: config.loginPathRe,
      });
    },

    catalogUrl(win, doc): string {
      return pageKindFrom(config, win, doc) === 'catalog' ? currentHref(win) : '';
    },

    async scanTasks(options: PlatformScanOptions): Promise<CatalogTask[]> {
      const win = options.win ?? options.doc?.defaultView ?? null;
      const doc = options.doc ?? null;
      await expandCollapsedHeaders(doc, win, config);
      return scanCatalogCards(doc, config.id, profile, win, currentHref(win));
    },

    async openTask(task: CatalogTask, context: PlatformOpenContext): Promise<PlatformOpenResult> {
      if (context.signal?.aborted) return 'skipped';
      if (task.url) {
        context.logger?.info(`打开${config.displayName}任务：${task.l1_title || task.display}`);
        context.navigate(task.url);
        return 'opened';
      }
      const element = task._element;
      if (element && element.isConnected) {
        safeClick(element, context.win);
        return 'opened';
      }
      // 从任务页返回目录 / 刷新后，会话里的 _element 无法持久化；用当前目录 DOM
      // 重新扫描一遍，按稳定 id（或标题+单元）找回卡片再点击，避免批量第二项起全部 not_opened。
      // 懒挂载折叠树（AI 课程）先展开再扫，否则未挂载单元的叶子永远找不到；
      // 上一任务点击后树可能正在重渲（折叠漂移/单元标签漂移），单次扫描可能两路
      // 匹配全空：展开+扫描最多重试 3 次。
      let match: CatalogTask | undefined;
      for (let attempt = 0; attempt < 3 && !match; attempt += 1) {
        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        await expandCollapsedHeaders(context.doc ?? null, context.win ?? null, config);
        const fresh = scanCatalogCards(
          context.doc ?? null,
          config.id,
          profile,
          context.win ?? null,
          currentHref(context.win ?? null),
        );
        match =
          fresh.find((item) => item.id === task.id) ??
          fresh.find(
            (item) =>
              item.l1_title === task.l1_title &&
              String(item.unit_label ?? '') === String(task.unit_label ?? ''),
          );
      }
      if (match?._element && match._element.isConnected) {
        context.logger?.info(`重新定位${config.displayName}任务：${match.l1_title || match.display}`);
        safeClick(match._element, context.win);
        return 'opened';
      }
      context.logger?.warn(`${config.displayName}：任务缺少可用链接，无法打开`);
      return 'not_opened';
    },

    async solveCurrentPage(context: PlatformSolveContext): Promise<PlatformSolveResult> {
      if (context.signal?.aborted) return { outcome: 'error', reason: '已停止' };
      // examloop 考试页（段式 `/exam/\d+/\d+/\d+/\d+` + `examPaperId=` 双条件）先于
      // examGuard 分流，走 examloop 自有作答（API 主路线 + DOM 回退）；共享课
      // doexamination 等无段式路径的考试页不受影响，继续走下方 isExamPage 拦截。
      if (isExamloopExamPage(context.doc ?? null, context.win ?? null)) {
        return solveExamloopPage({
          doc: context.doc,
          win: context.win,
          signal: context.signal,
          logger: context.logger,
          askAi: context.askAi,
        });
      }
      if (isExamPage(context.doc ?? null, context.win ?? null)) {
        return {
          outcome: 'skipped_unsupported',
          reason: `${config.displayName}：检测到考试页，已跳过自动作答`,
        };
      }
      let kind = context.task?.task_kind ?? inferTaskKind(context.doc ?? null, context.win ?? null);
      if (kind === 'unknown') {
        // 懒加载媒体（智慧树 AI 课程资源面板晚于页面就绪挂载 <video>）：
        // 最多等 8 秒等媒体出现再重推题型，避免误判「未识别的任务类型」跳过。
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (context.signal?.aborted) break;
          await new Promise((resolve) => setTimeout(resolve, 500));
          kind = inferTaskKind(context.doc ?? null, context.win ?? null);
          if (kind !== 'unknown') break;
        }
      }
      if (kind === 'unknown') {
        // 文档/外链叶分诊（智慧树 AI 智慧课程）：8s 重推后仍无媒体无题 →
        // API list-knowledge-resource 分桶。全外链/文本·pdf 叶 → studyRecord/
        // completed 批量标记（双源判定，UI 勾滞后不伪 already_done）；含视频桶
        // → 回落下方 playMediaToEnd；非智慧树 learnPage 页 → 原「未识别的任务类型」。
        const triage = await triageDocumentLeaf({
          doc: context.doc ?? null,
          win: context.win ?? null,
          signal: context.signal,
          logger: context.logger,
        });
        if (triage.kind === 'video') {
          kind = 'video';
        } else if (triage.kind === 'done') {
          return { outcome: 'done', reason: triage.reason };
        } else if (triage.kind === 'already_done') {
          return { outcome: 'already_done', reason: triage.reason };
        } else if (triage.kind === 'error') {
          return { outcome: 'error', reason: triage.reason };
        } else if (triage.kind === 'not_applicable') {
          return { outcome: 'skipped_unsupported', reason: unsupportedReason(config, kind) };
        } else {
          // not_ready / skipped：智慧树 learnPage 族但定位不到 ID 或双路不可用
          return { outcome: 'skipped_unsupported', reason: triage.reason };
        }
      }
      // 文档叶误判 quiz/document：learnPage 文档叶的资源卡/预览区可能命中 quiz 类
      // （WEAK `[class*="question"]`）或文档类类名；docTriage 适用的页面先分诊——
      // 分诊判 video/done/already_done 就跟分诊，其余落回原题型路线。
      if (
        (kind === 'quiz' || kind === 'homework' || kind === 'document') &&
        isDocTriageApplicable(context.doc ?? null, context.win ?? null)
      ) {
        const misfireTriage = await triageDocumentLeaf({
          doc: context.doc ?? null,
          win: context.win ?? null,
          signal: context.signal,
          logger: context.logger,
        });
        if (misfireTriage.kind === 'video') {
          kind = 'video';
        } else if (misfireTriage.kind === 'done') {
          return { outcome: 'done', reason: misfireTriage.reason };
        } else if (misfireTriage.kind === 'already_done') {
          return { outcome: 'already_done', reason: misfireTriage.reason };
        } else if (misfireTriage.kind === 'error') {
          return { outcome: 'error', reason: misfireTriage.reason };
        }
        // not_ready / skipped / not_applicable：落回原题型路线
      }
      if (kind === 'video') {
        const result = await playMediaToEnd(context.doc ?? null, {
          win: context.win,
          signal: context.signal,
          muted: false,
          playbackRate: context.config?.video_playback_rate ?? 1,
        });
        return result.ok
          ? { outcome: 'done', reason: result.reason }
          : { outcome: 'error', reason: result.reason || '视频未能播放完成' };
      }
      if (kind === 'quiz' || kind === 'homework') {
        const quiz = await solveQuizPage({
          doc: context.doc,
          win: context.win,
          platformId: config.id,
          platformName: config.displayName,
          quizReason: config.quizReason,
          signal: context.signal,
          logger: context.logger,
          askAi: context.askAi,
        });
        if (quiz.outcome === 'skipped_unsupported') {
          return {
            outcome: 'skipped_unsupported',
            reason: quiz.reason || config.quizReason,
            question_types: quiz.question_types,
          };
        }
        return quiz;
      }
      return { outcome: 'skipped_unsupported', reason: unsupportedReason(config, kind) };
    },
  };
}
