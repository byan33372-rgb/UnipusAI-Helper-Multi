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
import { playMediaToEnd } from './media';
import { currentHref, pathOf } from './url';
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
  loginPathRe: RegExp;
  catalogPathRe: RegExp;
  taskPathRe: RegExp;
  catalogSelectors: readonly string[];
  titleSelectors?: readonly string[];
  statusSelectors?: readonly string[];
  unitSelectors?: readonly string[];
  urlAllow: RegExp;
  maxTasks?: number;
  quizReason: string;
  documentReason: string;
  capabilities?: Partial<PlatformCapabilities>;
}

function pageKindFrom(
  config: LinkPlatformConfig,
  win: Window | null,
  doc: Document | null,
): PlatformPageKind {
  if (!doc && !win) return 'other';
  const path = pathOf(currentHref(win));
  if (config.loginPathRe.test(path) || hasVisiblePasswordForm(doc, win)) return 'login';

  const hasMedia = Boolean(
    doc?.querySelector('video, audio'),
  );
  const hasQuiz = Boolean(
    doc?.querySelector(
      '[class*="question"], [class*="quiz"], [class*="exam"], [class*="homework"], textarea',
    ),
  );
  if (hasMedia || hasQuiz) return 'task';

  if (config.catalogPathRe.test(path)) return 'catalog';
  if (config.taskPathRe.test(path)) return 'task';

  for (const selector of config.catalogSelectors) {
    let elements: Element[];
    try {
      elements = [...(doc?.querySelectorAll(selector) ?? [])];
    } catch {
      continue;
    }
    if (elements.some((element) => isReallyVisible(element, win))) return 'catalog';
  }
  return 'other';
}

function classify(kind: PlatformPageKind): PageKind {
  if (kind === 'login') return 'sso';
  if (kind === 'catalog') return 'ucloud_directory';
  if (kind === 'task') return 'player_v2';
  return 'other';
}

function inferTaskKind(doc: Document | null): CatalogTask['task_kind'] {
  if (!doc) return 'unknown';
  if (doc.querySelector('video, audio')) return 'video';
  if (doc.querySelector('[class*="question"], [class*="quiz"], [class*="exam"], textarea')) {
    return 'quiz';
  }
  if (doc.querySelector('[class*="ppt"], [class*="pdf"], [class*="document"], [class*="courseware"]')) {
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
    titleSelectors: config.titleSelectors,
    statusSelectors: config.statusSelectors,
    unitSelectors: config.unitSelectors,
    urlAllow: config.urlAllow,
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
        loginPathRe: config.loginPathRe,
      });
    },

    catalogUrl(win, doc): string {
      return pageKindFrom(config, win, doc) === 'catalog' ? currentHref(win) : '';
    },

    async scanTasks(options: PlatformScanOptions): Promise<CatalogTask[]> {
      const win = options.win ?? options.doc?.defaultView ?? null;
      return scanCatalogCards(options.doc ?? null, config.id, profile, win, currentHref(win));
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
      context.logger?.warn(`${config.displayName}：任务缺少可用链接，无法打开`);
      return 'not_opened';
    },

    async solveCurrentPage(context: PlatformSolveContext): Promise<PlatformSolveResult> {
      if (context.signal?.aborted) return { outcome: 'error', reason: '已停止' };
      const kind = context.task?.task_kind ?? inferTaskKind(context.doc ?? null);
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
      return { outcome: 'skipped_unsupported', reason: unsupportedReason(config, kind) };
    },
  };
}
