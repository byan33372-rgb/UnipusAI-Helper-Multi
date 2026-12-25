/**
 * 多平台登录态探测。
 *
 * 只判断「是否登录」与「展示名」，不读取/不回传 token 或 cookie 值本身。
 * 持久化由 `loginStore.ts` 负责，写入的也只是 loggedIn / accountLabel / updatedAt。
 */

import { isReallyVisible } from '../browser/domUtils';
import type { PlatformLoginState } from './types';

export interface LoginProbeOptions {
  /** 任一 cookie 存在即视为有登录态（只检查名字，不读值）。 */
  cookieNames?: readonly string[];
  /** 任一 localStorage key 有非空值即视为有登录态。 */
  storageKeys?: readonly string[];
  /** 可见用户菜单/头像/昵称选择器；读到文本时作为展示名。 */
  userSelectors?: readonly string[];
  /** 任一可见元素存在即视为已登录（头像/用户菜单等无文本信号）。 */
  loggedInSelectors?: readonly string[];
  /** 显式登录页路径；命中时直接判未登录。 */
  loginPathRe?: RegExp;
}

const DEFAULT_LOGIN_PATH_RE = /\/(?:login|signin|sign-in|passport|sso|auth)(?:\/|$)/i;
const ACCOUNT_FIELDS = [
  'userName',
  'username',
  'name',
  'realName',
  'account',
  'mobile',
  'displayName',
  'nickname',
];
/** 这些 storage key 只用于判断「有登录态」，绝不解析成展示名（值本身是凭据）。 */
const CREDENTIAL_STORAGE_KEYS = new Set([
  'Authorization',
  'authorization',
  'token',
  'access_token',
  'accessToken',
  'refresh_token',
  'refreshToken',
  'id_token',
]);
/** 看起来像凭据的字符串一律不当作展示名：长随机串 / JWT（带点）/ Bearer 前缀。 */
const TOKEN_LIKE_RE = /^(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{40,}$/i;
const JWT_LIKE_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** 导航/通用菜单文案：不能当成账号展示名。 */
const GENERIC_ACCOUNT_TEXT_RE =
  /^(?:登录|注册|退出登录|退出|首页|设置|个人中心|我的|帮助|客服|下载|APP|返回|上一页|下一页|更多|全部课程|消息|通知)$/i;

function looksLikeCredential(value: string): boolean {
  const text = value.trim();
  return !text || TOKEN_LIKE_RE.test(text) || JWT_LIKE_RE.test(text);
}

function usableAccountLabel(value: unknown): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 1 || text.length > 40) return '';
  if (looksLikeCredential(text) || GENERIC_ACCOUNT_TEXT_RE.test(text)) return '';
  return text;
}

function cookieNames(win: Window | null): string[] {
  try {
    return String(win?.document?.cookie ?? '')
      .split(';')
      .map((part) => part.split('=')[0]?.trim() ?? '')
      .filter(Boolean);
  } catch {
    return [];
  }
}

function storageValue(win: Window | null, key: string): string {
  try {
    return String(win?.localStorage?.getItem(key) ?? '');
  } catch {
    return '';
  }
}

function readAccountFromStorage(win: Window | null, keys: readonly string[]): string {
  for (const key of keys) {
    if (CREDENTIAL_STORAGE_KEYS.has(key)) continue;
    const raw = storageValue(win, key);
    if (!raw || raw.length > 20_000) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        const nested =
          record.userInfo && typeof record.userInfo === 'object'
            ? (record.userInfo as Record<string, unknown>)
            : record;
        for (const field of ACCOUNT_FIELDS) {
          const value = nested[field];
          const label = usableAccountLabel(typeof value === 'string' ? value : '');
          if (label) return label;
        }
      }
    } catch {
      // 非 JSON 的 storage 只用于判断存在性
    }
  }
  return '';
}

function readVisibleAccount(doc: Document | null, selectors: readonly string[], win: Window | null): string {
  if (!doc) return '';
  for (const selector of selectors) {
    let elements: Element[];
    try {
      elements = [...doc.querySelectorAll(selector)];
    } catch {
      continue;
    }
    for (const element of elements) {
      if (!isReallyVisible(element, win)) continue;
      const label = usableAccountLabel((element as HTMLElement).innerText ?? element.textContent ?? '');
      if (label) return label;
    }
  }
  return '';
}

export function hasVisiblePasswordForm(doc: Document | null, win: Window | null): boolean {
  if (!doc) return false;
  for (const input of doc.querySelectorAll('input[type="password"]')) {
    if (isReallyVisible(input, win)) return true;
  }
  return false;
}

export function readPageLoginState(
  win: Window | null,
  doc: Document | null,
  options: LoginProbeOptions = {},
): PlatformLoginState {
  const now = Date.now();
  const loginPathRe = options.loginPathRe ?? DEFAULT_LOGIN_PATH_RE;
  let path = '';
  try {
    path = String(win?.location?.pathname ?? '');
  } catch {
    path = '';
  }

  if (loginPathRe.test(path) || hasVisiblePasswordForm(doc, win)) {
    return { loggedIn: false, accountLabel: '未登录', source: 'live', updatedAt: now };
  }

  const presentCookies = new Set(cookieNames(win));
  const cookieHit = (options.cookieNames ?? []).some((name) => presentCookies.has(name));
  const storageKeys = options.storageKeys ?? [];
  const storageHit = storageKeys.some((key) => storageValue(win, key).length > 0);
  const visibleAccount = readVisibleAccount(doc, options.userSelectors ?? [], win);
  const storedAccount = readAccountFromStorage(win, storageKeys);
  const loginSelectorHit = (options.loggedInSelectors ?? []).some((selector) => {
    if (!doc) return false;
    try {
      return [...doc.querySelectorAll(selector)].some((element) => isReallyVisible(element, win));
    } catch {
      return false;
    }
  });
  const loggedIn = cookieHit || storageHit || Boolean(visibleAccount) || loginSelectorHit;
  const accountLabel =
    visibleAccount || storedAccount || (loggedIn ? '已登录' : '未登录');
  return {
    loggedIn,
    accountLabel,
    source: 'live',
    updatedAt: now,
  };
}

/** 只读 cookie 名（供适配器判断登录态，不暴露值）。 */
export function readCookieNames(win: Window | null): string[] {
  return [...new Set(cookieNames(win))];
}
