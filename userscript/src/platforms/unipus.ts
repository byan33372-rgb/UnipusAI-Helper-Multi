/**
 * U 校园适配器：只把既有实现挂到统一契约上，不改动 v2/v3 作答链路。
 */

import { openCatalogTask } from '../browser/navigator';
import { classifyPage, type PageKind } from '../browser/playerDetect';
import { scanTasks } from '../browser/courseCatalog';
import { readLiveToken } from '../api/token';
import { currentHref } from './url';
import type {
  PlatformAdapter,
  PlatformLoginState,
  PlatformOpenContext,
  PlatformOpenResult,
  PlatformPageKind,
  PlatformScanOptions,
} from './types';
import type { CatalogTask } from '../types/models';

function pageKindOf(kind: PageKind): PlatformPageKind {
  if (kind === 'sso') return 'login';
  if (kind === 'ucloud_directory') return 'catalog';
  if (
    kind === 'player_v2' ||
    kind === 'player_v3_shell' ||
    kind === 'player_v3_frame' ||
    kind === 'player_v3_quiz_frame'
  ) {
    return 'task';
  }
  return 'other';
}

export const unipusPlatform: PlatformAdapter = {
  id: 'unipus',
  displayName: 'U校园',
  hosts: ['unipus.cn'],
  capabilities: {
    scan: true,
    study: true,
    solve: true,
    loginState: true,
    supportedTaskKinds: ['video', 'document', 'quiz', 'homework', 'unknown'],
  },

  classifyPage(win, doc): PageKind {
    return classifyPage(currentHref(win), doc);
  },

  pageKind(win, doc): PlatformPageKind {
    return pageKindOf(classifyPage(currentHref(win), doc));
  },

  readLoginState(win): PlatformLoginState {
    const token = readLiveToken(win as (Window & typeof globalThis) | null);
    return {
      loggedIn: Boolean(token),
      accountLabel: token ? 'U校园账号' : '未登录',
      source: 'live',
      updatedAt: Date.now(),
    };
  },

  catalogUrl(win, doc): string {
    return classifyPage(currentHref(win), doc) === 'ucloud_directory' ? currentHref(win) : '';
  },

  async scanTasks(options: PlatformScanOptions): Promise<CatalogTask[]> {
    return scanTasks({
      currentUnitOnly: options.currentUnitOnly,
      doc: options.doc,
      win: options.win,
      signal: options.signal,
      logger: options.logger,
    });
  },

  async openTask(task, context: PlatformOpenContext): Promise<PlatformOpenResult> {
    return openCatalogTask(task, {
      doc: context.doc,
      win: context.win,
      signal: context.signal,
      logger: context.logger,
    });
  },
};
