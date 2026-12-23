/** 跨窗口安全读取 URL 的小工具。 */

export function currentHref(win: Window | null | undefined): string {
  try {
    return String(win?.location?.href ?? '');
  } catch {
    return '';
  }
}

export function hostOf(url: string | null | undefined): string {
  try {
    return new URL(String(url ?? '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function pathOf(url: string | null | undefined): string {
  try {
    return new URL(String(url ?? '')).pathname;
  } catch {
    return '';
  }
}

/** 路径 + 查询 + hash 路由（知到/雨课堂大量使用 hash 路由区分目录与任务页）。 */
export function routeOf(url: string | null | undefined): string {
  try {
    const parsed = new URL(String(url ?? ''));
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '';
  }
}

export function sameHost(a: string, b: string): boolean {
  const hostA = hostOf(a);
  const hostB = hostOf(b);
  return Boolean(hostA && hostB && hostA === hostB);
}
