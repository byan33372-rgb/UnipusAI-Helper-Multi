/**
 * 多平台适配契约。
 *
 * 目标：在不改动 U 校园既有 v2/v3 作答链路的前提下，为雨课堂 / 知到等平台
 * 提供「页面识别 + 登录态 + 目录扫描 + 任务打开 + 当前页执行」的统一入口。
 *
 * 约定：
 * - `classifyPage` 把平台页面映射到现有 `PageKind`，复用 AppRunner 的会话、
 *   学习时长、批量接力逻辑；平台自己的细分页面类型放在 `pageKind` 里。
 * - `CatalogTask` 复用现有任务模型，只额外携带 `url` / `task_kind` / `platform`。
 * - 登录态只持久化非敏感元数据（是否登录、展示名、更新时间），不存 token/cookie。
 */

import type { PageKind } from '../browser/playerDetect';
import type { Logger } from '../core/logger';
import type { CatalogTask, TaskOutcome, UserConfig } from '../types/models';

export type PlatformId = 'unipus' | 'yuketang' | 'zhidao' | 'chaoxing';

/** 平台内部页面类型；`classifyPage` 会把它折叠成现有 `PageKind`。 */
export type PlatformPageKind = 'login' | 'catalog' | 'task' | 'other';

export type PlatformTaskKind = 'video' | 'document' | 'quiz' | 'homework' | 'unknown';

export interface PlatformLoginState {
  loggedIn: boolean;
  /** 非敏感展示名，例如「已登录」「张三」；不得包含 token。 */
  accountLabel: string;
  /** `live` = 刚从页面读到；`cached` = 来自持久化记录；`none` = 未检测到。 */
  source: 'live' | 'cached' | 'none';
  updatedAt: number;
}

export interface PlatformLoginRecord {
  platformId: PlatformId;
  /** 稳定账号 id（由平台 + 展示名派生，不含任何 token/cookie）。 */
  accountId: string;
  loggedIn: boolean;
  accountLabel: string;
  updatedAt: number;
}

/** 写入登录态记录时的输入：`accountId` 缺省时由存储层按展示名派生。 */
export type PlatformLoginInput = Omit<PlatformLoginRecord, 'accountId'> & { accountId?: string };

export interface PlatformCapabilities {
  scan: boolean;
  study: boolean;
  solve: boolean;
  loginState: boolean;
  /** 当前适配层真正支持自动执行的任务类型。 */
  supportedTaskKinds: readonly PlatformTaskKind[];
}

export interface PlatformScanOptions {
  currentUnitOnly?: boolean;
  doc?: Document | null;
  win?: Window | null;
  signal?: AbortSignal;
  logger?: Logger;
}

export interface PlatformOpenContext {
  doc?: Document | null;
  win?: Window | null;
  signal?: AbortSignal;
  logger?: Logger;
  config?: UserConfig;
  navigate: (url: string) => void;
}

export type PlatformOpenResult =
  | 'opened'
  | 'skipped'
  | 'not_ready'
  | 'not_opened'
  | 'locked';

export interface PlatformSolveContext {
  doc?: Document | null;
  win?: Window | null;
  task?: CatalogTask | null;
  signal?: AbortSignal;
  logger?: Logger;
  config?: UserConfig;
  /** 可选：由调用方注入的大模型问答函数（测试可注入假实现；不传时按 config 自建客户端）。 */
  askAi?: (prompt: string) => Promise<string | null>;
}

export interface PlatformSolveResult {
  outcome: TaskOutcome;
  score?: number | null;
  reason?: string;
  question_types?: string[];
}

export interface PlatformAdapter {
  readonly id: PlatformId;
  readonly displayName: string;
  /** 域名后缀；`detectPlatform` 用 `host === h || host.endsWith('.' + h)` 匹配。 */
  readonly hosts: readonly string[];
  readonly capabilities: PlatformCapabilities;

  /** 映射到 AppRunner 现有页面类型，复用会话 / 学习时长 / 批量接力。 */
  classifyPage(win: Window | null, doc: Document | null): PageKind;
  /** 平台内部页面类型，供 UI 与日志展示。 */
  pageKind(win: Window | null, doc: Document | null): PlatformPageKind;

  /** 只读页面登录态；实现方不得把 token/cookie 写入返回值。 */
  readLoginState(win: Window | null, doc: Document | null): PlatformLoginState;

  /** 可选：从当前任务页推导课程目录地址，供「从任务页扫描」自动返回目录。 */
  catalogUrl?(win: Window | null, doc: Document | null): string;

  scanTasks(options: PlatformScanOptions): Promise<CatalogTask[]>;
  openTask(task: CatalogTask, context: PlatformOpenContext): Promise<PlatformOpenResult>;

  /** 可选：非 U 校园平台在当前任务页的执行入口；未实现时由调用方明确报不支持。 */
  solveCurrentPage?(context: PlatformSolveContext): Promise<PlatformSolveResult>;
}
