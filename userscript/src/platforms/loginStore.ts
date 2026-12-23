/**
 * 多平台登录态持久化。
 *
 * 存储键与 U 校园配置/会话分开：`unipus.platform-logins.v1`。
 * 只存非敏感元数据；token / cookie 值永远不会进入这里。
 */

import { gmGetValue, gmSetValue } from '../core/gm';
import type { PlatformId, PlatformLoginRecord, PlatformLoginState } from './types';

export const PLATFORM_LOGINS_KEY = 'unipus.platform-logins.v1';
export const PLATFORM_LOGIN_STORE_VERSION = 1;

export interface StoredPlatformLogins {
  version: number;
  platforms: Partial<Record<PlatformId, PlatformLoginRecord>>;
}

const PLATFORM_IDS: readonly PlatformId[] = ['unipus', 'yuketang', 'zhidao'];
const MAX_LABEL_LENGTH = 80;

function emptyStore(): StoredPlatformLogins {
  return { version: PLATFORM_LOGIN_STORE_VERSION, platforms: {} };
}

function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === 'string' && (PLATFORM_IDS as readonly string[]).includes(value);
}

function normalizeLabel(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LABEL_LENGTH);
}

function normalizeRecord(raw: unknown): PlatformLoginRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!isPlatformId(record.platformId)) return null;
  const updatedAt = Number(record.updatedAt);
  return {
    platformId: record.platformId,
    loggedIn: record.loggedIn === true,
    accountLabel: normalizeLabel(record.accountLabel),
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
  };
}

/** 读取整表；损坏/旧版本数据一律安全回退为空表。 */
export function loadPlatformLogins(): StoredPlatformLogins {
  const raw = gmGetValue<unknown>(PLATFORM_LOGINS_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyStore();
  const source = raw as Record<string, unknown>;
  const platformsRaw =
    source.platforms && typeof source.platforms === 'object' && !Array.isArray(source.platforms)
      ? (source.platforms as Record<string, unknown>)
      : {};
  const platforms: Partial<Record<PlatformId, PlatformLoginRecord>> = {};
  for (const [id, value] of Object.entries(platformsRaw)) {
    if (!isPlatformId(id)) continue;
    const record = normalizeRecord({ ...(value as Record<string, unknown>), platformId: id });
    if (record) platforms[id] = record;
  }
  return { version: PLATFORM_LOGIN_STORE_VERSION, platforms };
}

function writeStore(store: StoredPlatformLogins): void {
  gmSetValue(PLATFORM_LOGINS_KEY, store);
}

/** 写入一条登录态；同一平台只保留 `updatedAt` 更新的一条。 */
export function savePlatformLogin(record: PlatformLoginRecord): PlatformLoginRecord {
  const normalized = normalizeRecord(record);
  if (!normalized) throw new Error('无效的平台登录态记录');
  const store = loadPlatformLogins();
  const previous = store.platforms[normalized.platformId];
  if (previous && previous.updatedAt > normalized.updatedAt) return previous;
  store.platforms[normalized.platformId] = normalized;
  store.version = PLATFORM_LOGIN_STORE_VERSION;
  writeStore(store);
  return normalized;
}

/** 把适配器读到的页面登录态写入存储；不保存 `source`。 */
export function rememberPlatformLogin(
  platformId: PlatformId,
  state: PlatformLoginState,
  now = Date.now(),
): PlatformLoginRecord {
  return savePlatformLogin({
    platformId,
    loggedIn: state.loggedIn,
    accountLabel: normalizeLabel(state.accountLabel || (state.loggedIn ? '已登录' : '未登录')),
    updatedAt: Number.isFinite(state.updatedAt) && state.updatedAt > 0 ? state.updatedAt : now,
  });
}

/** 读取指定平台的缓存登录态。 */
export function readPlatformLogin(platformId: PlatformId): PlatformLoginState {
  const record = loadPlatformLogins().platforms[platformId];
  if (!record) {
    return { loggedIn: false, accountLabel: '未记录', source: 'none', updatedAt: 0 };
  }
  return {
    loggedIn: record.loggedIn,
    accountLabel: record.accountLabel || (record.loggedIn ? '已登录' : '未登录'),
    source: 'cached',
    updatedAt: record.updatedAt,
  };
}

export function clearPlatformLogin(platformId: PlatformId): void {
  const store = loadPlatformLogins();
  if (!store.platforms[platformId]) return;
  delete store.platforms[platformId];
  writeStore(store);
}

export function clearAllPlatformLogins(): void {
  writeStore(emptyStore());
}
