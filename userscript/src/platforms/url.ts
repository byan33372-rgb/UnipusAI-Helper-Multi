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

export function sameHost(a: string, b: string): boolean {
  const hostA = hostOf(a);
  const hostB = hostOf(b);
  return Boolean(hostA && hostB && hostA === hostB);
}
