/** 平台注册表：按域名后缀选择适配器。 */

import { hostOf } from './url';
import { chaoxingPlatform } from './chaoxing';
import { unipusPlatform } from './unipus';
import { yuketangPlatform } from './yuketang';
import { zhidaoPlatform } from './zhidao';
import type { PlatformAdapter, PlatformId } from './types';

export const PLATFORM_ADAPTERS: readonly PlatformAdapter[] = [
  unipusPlatform,
  yuketangPlatform,
  zhidaoPlatform,
  chaoxingPlatform,
];

export function getPlatform(platformId: PlatformId): PlatformAdapter | null {
  return PLATFORM_ADAPTERS.find((adapter) => adapter.id === platformId) ?? null;
}

/** 域名后缀匹配；未知域名返回 null。 */
export function detectPlatform(url?: string | null): PlatformAdapter | null {
  const host = hostOf(url);
  if (!host) return null;
  return (
    PLATFORM_ADAPTERS.find((adapter) =>
      adapter.hosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`)),
    ) ?? null
  );
}

export function detectPlatformFromWindow(win: Window | null | undefined): PlatformAdapter | null {
  try {
    return detectPlatform(win?.location?.href ?? '');
  } catch {
    return null;
  }
}
