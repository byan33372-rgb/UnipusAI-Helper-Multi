/**
 * 多平台登录态持久化（v2：多账号）。
 *
 * 存储键沿用 `unipus.platform-logins.v1`（旧版单账号数据读取时自动迁移）。
 * 每个平台保存若干条账号记录（只含非敏感元数据：平台、账号 id、展示名、
 * 是否登录、更新时间），以及当前活动账号 id。token / cookie 值永远不会进入这里。
 *
 * 多账号的边界：切换活动账号只改变本工具记录的「当前账号」，不会修改平台
 * cookie，也不能替用户切换平台真实登录态；页面实时登录态始终由适配器探测。
 */

import { gmGetValue, gmSetValue } from '../core/gm';
import type {
  PlatformId,
  PlatformLoginInput,
  PlatformLoginRecord,
  PlatformLoginState,
} from './types';

export const PLATFORM_LOGINS_KEY = 'unipus.platform-logins.v1';
export const PLATFORM_LOGIN_STORE_VERSION = 2;
/** 每个平台最多保留的账号记录数（超出按更新时间淘汰最旧）。 */
export const MAX_PLATFORM_ACCOUNTS = 8;

export interface StoredPlatformLogins {
  version: number;
  platforms: Partial<Record<PlatformId, PlatformLoginRecord[]>>;
  /** 每个平台当前选中的活动账号 id。 */
  active: Partial<Record<PlatformId, string>>;
}

const PLATFORM_IDS: readonly PlatformId[] = ['unipus', 'yuketang', 'zhidao', 'chaoxing'];
const MAX_LABEL_LENGTH = 80;
const MAX_ACCOUNT_ID_LENGTH = 64;
/** 通用占位文案：不携带可区分身份，统一落到每平台一个默认账号 id。 */
const GENERIC_ACCOUNT_LABELS = new Set(['', '已登录', '未登录', '未记录', '登录态未知']);
/** 长随机串 / JWT / Bearer 前缀一律视为凭据，禁止落盘或作为展示名。 */
const CREDENTIAL_LABEL_RE = /^(?:Bearer\s+)?(?:[A-Za-z0-9._~+/=-]{40,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

function emptyStore(): StoredPlatformLogins {
  return { version: PLATFORM_LOGIN_STORE_VERSION, platforms: {}, active: {} };
}

function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === 'string' && (PLATFORM_IDS as readonly string[]).includes(value);
}

function normalizeLabel(value: unknown): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (CREDENTIAL_LABEL_RE.test(text)) return '';
  return text.slice(0, MAX_LABEL_LENGTH);
}

/** 由平台 + 展示名派生稳定账号 id（FNV-1a），不涉及任何登录凭据。 */
export function derivePlatformAccountId(platformId: PlatformId, accountLabel: unknown): string {
  const label = normalizeLabel(accountLabel);
  if (GENERIC_ACCOUNT_LABELS.has(label)) return `${platformId}-default`;
  let hash = 2166136261;
  const source = `${platformId}|${label}`;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${platformId}-${(hash >>> 0).toString(36)}`;
}

function normalizeAccountId(value: unknown, platformId: PlatformId, label: string): string {
  const raw = String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, MAX_ACCOUNT_ID_LENGTH);
  return raw || derivePlatformAccountId(platformId, label);
}

function normalizeRecord(raw: unknown, platformIdHint?: PlatformId): PlatformLoginRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const platformId = isPlatformId(record.platformId) ? record.platformId : platformIdHint;
  if (!platformId) return null;
  const loggedIn = record.loggedIn === true;
  const accountLabel = normalizeLabel(record.accountLabel) || (loggedIn ? '已登录' : '未登录');
  const updatedAt = Number(record.updatedAt);
  return {
    platformId,
    accountId: normalizeAccountId(record.accountId, platformId, accountLabel),
    loggedIn,
    accountLabel,
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.trunc(updatedAt) : 0,
  };
}

function cloneRecord(record: PlatformLoginRecord): PlatformLoginRecord {
  return { ...record };
}

/**
 * 读取整表；兼容 v1 单账号结构（`platforms[id]` 为对象），损坏/非法数据安全回退为空表。
 * 每个平台列表按 `updatedAt` 降序，活动账号必须存在于列表中，否则回落到最新一条。
 */
export function loadPlatformLogins(): StoredPlatformLogins {
  const raw = gmGetValue<unknown>(PLATFORM_LOGINS_KEY, null);
  const store = emptyStore();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return store;
  const source = raw as Record<string, unknown>;
  const platformsRaw =
    source.platforms && typeof source.platforms === 'object' && !Array.isArray(source.platforms)
      ? (source.platforms as Record<string, unknown>)
      : {};
  const activeRaw =
    source.active && typeof source.active === 'object' && !Array.isArray(source.active)
      ? (source.active as Record<string, unknown>)
      : {};

  for (const [id, value] of Object.entries(platformsRaw)) {
    if (!isPlatformId(id)) continue;
    const rawList = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
    const byAccount = new Map<string, PlatformLoginRecord>();
    for (const item of rawList) {
      const record = normalizeRecord(item, id);
      if (!record) continue;
      const previous = byAccount.get(record.accountId);
      if (!previous || record.updatedAt >= previous.updatedAt) {
        byAccount.set(record.accountId, record);
      }
    }
    const list = [...byAccount.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_PLATFORM_ACCOUNTS);
    if (!list.length) continue;
    store.platforms[id] = list;
    const wanted = typeof activeRaw[id] === 'string' ? String(activeRaw[id]) : '';
    const active = list.find((record) => record.accountId === wanted) ?? list[0];
    store.active[id] = active.accountId;
  }
  return store;
}

function writeStore(store: StoredPlatformLogins): void {
  gmSetValue(PLATFORM_LOGINS_KEY, store);
}

function setActiveAccount(store: StoredPlatformLogins, platformId: PlatformId, accountId: string): boolean {
  const list = store.platforms[platformId] ?? [];
  if (!list.some((record) => record.accountId === accountId)) return false;
  store.active[platformId] = accountId;
  return true;
}

/**
 * 写入一条账号记录（按 `platformId + accountId` 去重；同账号旧 `updatedAt` 不覆盖新记录）。
 * 活动账号只在「该平台还没有有效活动账号」时自动指向新记录；
 * 实时登录态的切换由 `rememberPlatformLogin` / `switchPlatformAccount` 负责。
 */
export function savePlatformLogin(input: PlatformLoginInput): PlatformLoginRecord {
  const normalized = normalizeRecord(input);
  if (!normalized) throw new Error('无效的平台登录态记录');
  const store = loadPlatformLogins();
  const list = store.platforms[normalized.platformId]
    ? [...store.platforms[normalized.platformId]!]
    : [];
  const index = list.findIndex((record) => record.accountId === normalized.accountId);
  if (index >= 0) {
    if (list[index].updatedAt > normalized.updatedAt) {
      return cloneRecord(list[index]);
    }
    list[index] = normalized;
  } else {
    list.push(normalized);
  }
  list.sort((a, b) => b.updatedAt - a.updatedAt);
  const kept = list.slice(0, MAX_PLATFORM_ACCOUNTS);
  store.platforms[normalized.platformId] = kept;
  const currentActive = store.active[normalized.platformId] ?? '';
  if (!currentActive || !kept.some((record) => record.accountId === currentActive)) {
    store.active[normalized.platformId] = kept[0].accountId;
  }
  store.version = PLATFORM_LOGIN_STORE_VERSION;
  writeStore(store);
  return kept.find((record) => record.accountId === normalized.accountId) ?? normalized;
}

/**
 * 把适配器读到的页面登录态写入存储；不保存 `source`。
 *
 * - `source === 'live'` 且该记录是平台最新记录时，把它设为活动账号（登录页/退出后的
 *   「未登录」记录同样是最新记录，因此徽标会如实回落为未登录）；
 * - `source === 'cached'` 或早于最新记录的迟到写入不改变活动账号，避免旧数据回滚。
 */
export function rememberPlatformLogin(
  platformId: PlatformId,
  state: PlatformLoginState,
  now = Date.now(),
): PlatformLoginRecord {
  const saved = savePlatformLogin({
    platformId,
    loggedIn: state.loggedIn,
    accountLabel: normalizeLabel(state.accountLabel || (state.loggedIn ? '已登录' : '未登录')),
    updatedAt: Number.isFinite(state.updatedAt) && state.updatedAt > 0 ? state.updatedAt : now,
  });
  if (state.source === 'live') {
    const store = loadPlatformLogins();
    const list = store.platforms[platformId] ?? [];
    const newest = list[0];
    const target = list.find((record) => record.accountId === saved.accountId);
    if (target && newest && target.updatedAt >= newest.updatedAt) {
      if (setActiveAccount(store, platformId, target.accountId)) writeStore(store);
    }
  }
  return cloneRecord(saved);
}

/** 读取指定平台缓存的全部账号记录（按更新时间降序）。 */
export function listPlatformLogins(platformId: PlatformId): PlatformLoginRecord[] {
  return (loadPlatformLogins().platforms[platformId] ?? []).map(cloneRecord);
}

/** 读取指定平台当前活动账号记录。 */
export function getActivePlatformAccount(platformId: PlatformId): PlatformLoginRecord | null {
  const store = loadPlatformLogins();
  const activeId = store.active[platformId] ?? '';
  const list = store.platforms[platformId] ?? [];
  const hit = list.find((record) => record.accountId === activeId) ?? list[0] ?? null;
  return hit ? cloneRecord(hit) : null;
}

export function getActivePlatformAccountId(platformId: PlatformId): string {
  return getActivePlatformAccount(platformId)?.accountId ?? '';
}

/** 切换指定平台的活动账号；账号不存在时返回 false 且不写入。 */
export function switchPlatformAccount(platformId: PlatformId, accountId: string): boolean {
  const store = loadPlatformLogins();
  if (!setActiveAccount(store, platformId, String(accountId ?? '').trim())) return false;
  store.version = PLATFORM_LOGIN_STORE_VERSION;
  writeStore(store);
  return true;
}

/** 按当前列表顺序循环切换活动账号（delta=+1 下一个，-1 上一个）；无变化时返回 null。 */
export function cyclePlatformAccount(platformId: PlatformId, delta = 1): PlatformLoginRecord | null {
  const store = loadPlatformLogins();
  const list = store.platforms[platformId] ?? [];
  if (list.length <= 1) return null;
  const currentId = store.active[platformId] ?? list[0].accountId;
  const currentIndex = Math.max(0, list.findIndex((record) => record.accountId === currentId));
  const step = Math.trunc(delta) || 1;
  const next = list[(((currentIndex + step) % list.length) + list.length) % list.length];
  if (!next || next.accountId === currentId) return null;
  store.active[platformId] = next.accountId;
  store.version = PLATFORM_LOGIN_STORE_VERSION;
  writeStore(store);
  return cloneRecord(next);
}

function stateFromRecord(
  record: PlatformLoginRecord | null | undefined,
  source: PlatformLoginState['source'],
): PlatformLoginState {
  if (!record) {
    return { loggedIn: false, accountLabel: '未记录', source: 'none', updatedAt: 0 };
  }
  return {
    loggedIn: record.loggedIn,
    accountLabel: record.accountLabel || (record.loggedIn ? '已登录' : '未登录'),
    source,
    updatedAt: record.updatedAt,
  };
}

/** 读取指定平台当前活动账号的缓存登录态。 */
export function readPlatformLogin(platformId: PlatformId): PlatformLoginState {
  return stateFromRecord(getActivePlatformAccount(platformId), 'cached');
}

/** 删除单个账号记录；若删除的是活动账号，活动账号回落到剩余最新一条。 */
export function removePlatformAccount(platformId: PlatformId, accountId: string): boolean {
  const store = loadPlatformLogins();
  const list = store.platforms[platformId] ?? [];
  const next = list.filter((record) => record.accountId !== accountId);
  if (next.length === list.length) return false;
  if (next.length) {
    store.platforms[platformId] = next;
    if (!store.active[platformId] || !next.some((record) => record.accountId === store.active[platformId])) {
      store.active[platformId] = next[0].accountId;
    }
  } else {
    delete store.platforms[platformId];
    delete store.active[platformId];
  }
  store.version = PLATFORM_LOGIN_STORE_VERSION;
  writeStore(store);
  return true;
}

/** 清空指定平台的全部账号记录与活动账号。 */
export function clearPlatformLogin(platformId: PlatformId): void {
  const store = loadPlatformLogins();
  if (!store.platforms[platformId] && !store.active[platformId]) return;
  delete store.platforms[platformId];
  delete store.active[platformId];
  store.version = PLATFORM_LOGIN_STORE_VERSION;
  writeStore(store);
}

export function clearAllPlatformLogins(): void {
  writeStore(emptyStore());
}

/**
 * 合并页面实时登录态与活动账号缓存，得到工作台展示用的登录态。
 *
 * 实时账号就是活动账号（或还没有任何活动账号）时直接展示实时状态；
 * 用户手动切到另一个缓存账号时展示该账号的缓存状态（`source: 'cached'`）。
 */
export function resolveDisplayLoginState(
  platformId: PlatformId,
  live: PlatformLoginState,
  active: PlatformLoginRecord | null,
): PlatformLoginState {
  if (!active) return live;
  const liveLabel =
    normalizeLabel(live.accountLabel) || (live.loggedIn ? '已登录' : '未登录');
  const liveAccountId = derivePlatformAccountId(platformId, liveLabel);
  if (active.accountId === liveAccountId) {
    return { ...live, updatedAt: live.updatedAt || active.updatedAt };
  }
  return stateFromRecord(active, 'cached');
}
