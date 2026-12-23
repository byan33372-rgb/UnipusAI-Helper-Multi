/**
 * 标准 HTML5 媒体「播放到结束」helper。
 *
 * 雨课堂 / 知到等平台的课程视频多数仍是页面里的 `<video>` / `<audio>`；
 * 这里只处理标准媒体元素，遇到自定义播放器或跨域 iframe 会明确失败，
 * 由适配器转成 `skipped_unsupported`，不伪装成功。
 */

export interface PlayMediaOptions {
  win?: Window | null;
  signal?: AbortSignal;
  muted?: boolean;
  playbackRate?: number;
  /** 最长等待时间；实际会按视频剩余时长再放宽。 */
  maxWaitMs?: number;
  pollMs?: number;
}

export interface PlayMediaResult {
  ok: boolean;
  reason?: string;
  /** 实际找到的媒体元素（测试/日志用）。 */
  media?: HTMLMediaElement | null;
}

function visibleMedia(doc: Document | null, win: Window | null): HTMLMediaElement | null {
  if (!doc) return null;
  const candidates = [...doc.querySelectorAll('video, audio')] as HTMLMediaElement[];
  for (const media of candidates) {
    const src = media.currentSrc || media.src || media.querySelector('source[src]')?.getAttribute('src');
    if (!src) continue;
    try {
      const style = win?.getComputedStyle?.(media);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
    } catch {
      // ignore
    }
    return media;
  }
  return null;
}

function waitForEnded(
  media: HTMLMediaElement,
  win: Window | null,
  options: PlayMediaOptions,
): Promise<PlayMediaResult> {
  const pollMs = Math.max(100, Math.trunc(options.pollMs ?? 500));
  const maxWaitMs = Math.max(5_000, Math.trunc(options.maxWaitMs ?? 30 * 60_000));
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let timer: number | null = null;
    let abortHandler: (() => void) | null = null;

    const cleanup = (): void => {
      if (timer !== null) {
        try {
          (win ?? globalThis).clearInterval(timer);
        } catch {
          clearInterval(timer);
        }
        timer = null;
      }
      media.removeEventListener('ended', onEnded);
      media.removeEventListener('error', onError);
      if (abortHandler) options.signal?.removeEventListener('abort', abortHandler);
    };
    const finish = (result: PlayMediaResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ...result, media });
    };
    const onEnded = (): void => finish({ ok: true });
    const onError = (): void => finish({ ok: false, reason: '媒体播放失败' });

    media.addEventListener('ended', onEnded);
    media.addEventListener('error', onError);
    abortHandler = () => finish({ ok: false, reason: '已停止' });
    options.signal?.addEventListener('abort', abortHandler, { once: true });

    const check = (): void => {
      if (settled) return;
      if (options.signal?.aborted) {
        finish({ ok: false, reason: '已停止' });
        return;
      }
      if (media.ended) {
        finish({ ok: true });
        return;
      }
      const duration = Number(media.duration);
      if (Number.isFinite(duration) && duration > 0 && media.currentTime >= duration - 0.5) {
        finish({ ok: true });
        return;
      }
      if (Date.now() - startedAt >= maxWaitMs) {
        finish({ ok: false, reason: '等待视频播放结束超时' });
      }
    };

    try {
      timer = (win ?? globalThis).setInterval(check, pollMs) as unknown as number;
    } catch {
      timer = setInterval(check, pollMs) as unknown as number;
    }
    check();
  });
}

/** 播放当前页第一个可播放媒体直到结束；找不到/无法播放时返回明确原因。 */
export async function playMediaToEnd(
  doc: Document | null,
  options: PlayMediaOptions = {},
): Promise<PlayMediaResult> {
  const win = options.win ?? doc?.defaultView ?? null;
  const media = visibleMedia(doc, win);
  if (!media) return { ok: false, reason: '未找到可播放的视频/音频' };
  if (options.signal?.aborted) return { ok: false, reason: '已停止', media };

  try {
    media.muted = options.muted !== false;
  } catch {
    // ignore
  }
  if (Number.isFinite(options.playbackRate) && (options.playbackRate ?? 0) > 0) {
    try {
      media.playbackRate = Math.min(4, Math.max(0.25, Number(options.playbackRate)));
    } catch {
      // ignore
    }
  }

  try {
    const played = media.play();
    if (played && typeof (played as Promise<void>).catch === 'function') {
      await (played as Promise<void>).catch(() => undefined);
    }
  } catch {
    // jsdom / 自动播放策略会同步抛错；继续等 ended 事件或超时，不把「无法自动 play」
    // 直接判失败，因为有些平台在用户手势后仍会继续播放。
  }

  const duration = Number(media.duration);
  const remainingMs =
    Number.isFinite(duration) && duration > 0
      ? Math.max(30_000, ((duration - Math.max(0, media.currentTime)) * 1000) / Math.max(0.25, media.playbackRate || 1) + 30_000)
      : 30 * 60_000;
  const maxWaitMs = Math.max(options.maxWaitMs ?? 0, Math.min(4 * 60 * 60_000, remainingMs));

  return waitForEnded(media, win, { ...options, maxWaitMs });
}
