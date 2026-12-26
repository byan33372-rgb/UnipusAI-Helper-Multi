/**
 * 标准 HTML5 媒体「播放到结束」helper（rc.9 加固版）。
 *
 * 雨课堂 / 知到等平台的课程视频多数仍是页面里的 `<video>` / `<audio>`；
 * 这里只处理标准媒体元素，遇到自定义播放器或跨域 iframe 会明确失败，
 * 由适配器转成 `skipped_unsupported`，不伪装成功。
 *
 * 播放保障链（借鉴自动连播插件 v0.6.4 的真机踩坑史）：
 * - `play()` 被拒 / 挂起 → 播放按钮合成点击 → 静音代播兜底（绕过自动播放策略，
 *   整页重载后没有用户手势时也能起播），每轮升级后 2.5s 看门狗复检；
 * - 防暂停：平台在失焦 / 鼠标移出时自动暂停，非用户主动暂停则自动恢复（2.5s 节流）；
 * - 用户暂停识别：播放器区域内 `isTrusted` 点击「在播→暂停」且不像播放控件时尊重暂停；
 * - `media error`：自动 `load()` 重试一次，二次错误才判失败；
 * - `ratechange`：播放器切集/切清晰度重置倍速时夺回；
 * - 视频元素重建（防挂机平台会整个换掉 `<video>`）：轮询发现断开即重新接管可见元素。
 */

import { safeClick } from '../browser/domUtils';

export interface PlayMediaOptions {
  win?: Window | null;
  signal?: AbortSignal;
  muted?: boolean;
  playbackRate?: number;
  /** 最长等待时间；实际会按视频剩余时长再放宽。 */
  maxWaitMs?: number;
  pollMs?: number;
  /** 起播看门狗 / 防暂停 / 用户暂停识别 / 错误重试总开关（默认开启）。 */
  guards?: boolean;
  /**
   * 媒体元素发现等待窗口（ms）：AI 课程等平台视频资源懒加载，
   * 处理时刻 `<video>` 可能尚未进 DOM。默认 10000；0 表示只发现一次。
   */
  mediaFindTimeoutMs?: number;
}

export interface PlayMediaResult {
  ok: boolean;
  reason?: string;
  /** 实际找到的媒体元素（测试/日志用）。 */
  media?: HTMLMediaElement | null;
  /** 起播保障链升级次数（第 1 轮点播放按钮、第 2 轮静音代播、第 3 轮再点按钮）。 */
  attempts?: number;
}

function mediaSource(media: HTMLMediaElement): string {
  return (
    media.currentSrc ||
    media.src ||
    media.querySelector('source[src]')?.getAttribute('src') ||
    ''
  );
}

function isMediaVisible(media: HTMLMediaElement, win: Window | null): boolean {
  try {
    const style = win?.getComputedStyle?.(media);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  } catch {
    // ignore
  }
  return true;
}

function visibleMediaList(doc: Document | null, win: Window | null): HTMLMediaElement[] {
  if (!doc) return [];
  const candidates = [...doc.querySelectorAll('video, audio')] as HTMLMediaElement[];
  return candidates.filter((media) => Boolean(mediaSource(media)) && isMediaVisible(media, win));
}

function visibleMedia(doc: Document | null, win: Window | null): HTMLMediaElement | null {
  return visibleMediaList(doc, win)[0] ?? null;
}

/** 页面是否存在可见可播放媒体（混合目录页「处理当前页 / 仅挂当前页」门禁用）。 */
export function hasPlayableMedia(doc: Document | null, win?: Window | null): boolean {
  return visibleMediaList(doc, win ?? doc?.defaultView ?? null).length > 0;
}

/** 播放按钮候选：类名/aria 带播放语义的可见控件；排除「暂停态」容器类名误命中。 */
const PLAY_TOGGLE_SELECTORS = [
  '.vjs-play-control',
  '[class*="play-control"]',
  '[class*="big-play"]',
  '[class*="play-btn"]',
  '[class*="playBtn"]',
  'button[class*="play"]',
  '[aria-label*="播放"]',
  '[title*="播放"]',
];
const PAUSE_STATE_RE = /(?:^|[\s_-])paus/i;

function findPlayToggle(doc: Document, win: Window | null): Element | null {
  for (const selector of PLAY_TOGGLE_SELECTORS) {
    let elements: Element[];
    try {
      elements = [...doc.querySelectorAll(selector)];
    } catch {
      continue;
    }
    for (const element of elements) {
      if (element.closest('video, audio') === element) continue;
      const style = win?.getComputedStyle?.(element as HTMLElement);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      const className = String((element as HTMLElement).className ?? '');
      // 容器带 vjs-paused / is-paused 之类「当前暂停态」类名时它其实是播放键；
      // 但纯 pause 语义按钮（没有 play 字样）不算。
      if (PAUSE_STATE_RE.test(className) && !/play/i.test(className)) continue;
      return element;
    }
  }
  return null;
}

function clampRate(value: unknown): number {
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate <= 0) return 1;
  return Math.min(4, Math.max(0.25, rate));
}

interface EndedHooks {
  /** 元素断开时尝试重新接管（返回 true 表示已切换）。 */
  reacquire?: () => boolean;
  /** error 事件处理：返回 true 表示已在别处处理（如首次错误重试 load）。 */
  onError?: () => boolean;
  /** 每轮轮询钩子（元素重建后的状态同步）。 */
  onPoll?: () => void;
}

function waitForEnded(
  getMedia: () => HTMLMediaElement | null,
  win: Window | null,
  options: PlayMediaOptions,
  hooks: EndedHooks = {},
): Promise<PlayMediaResult> {
  const pollMs = Math.max(100, Math.trunc(options.pollMs ?? 500));
  const maxWaitMs = Math.max(5_000, Math.trunc(options.maxWaitMs ?? 30 * 60_000));
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let timer: number | null = null;
    let abortHandler: (() => void) | null = null;
    let bound: HTMLMediaElement | null = null;

    const onEnded = (): void => finish({ ok: true });
    const onError = (): void => {
      if (hooks.onError?.()) return;
      finish({ ok: false, reason: '媒体播放失败' });
    };

    const bind = (media: HTMLMediaElement | null): void => {
      if (bound === media) return;
      if (bound) {
        bound.removeEventListener('ended', onEnded);
        bound.removeEventListener('error', onError);
      }
      bound = media;
      if (bound) {
        bound.addEventListener('ended', onEnded);
        bound.addEventListener('error', onError);
      }
    };

    const cleanup = (): void => {
      if (timer !== null) {
        try {
          (win ?? globalThis).clearInterval(timer);
        } catch {
          clearInterval(timer);
        }
        timer = null;
      }
      bind(null);
      if (abortHandler) options.signal?.removeEventListener('abort', abortHandler);
    };
    const finish = (result: PlayMediaResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ...result, media: getMedia() });
    };

    abortHandler = () => finish({ ok: false, reason: '已停止' });
    options.signal?.addEventListener('abort', abortHandler, { once: true });

    const check = (): void => {
      if (settled) return;
      if (options.signal?.aborted) {
        finish({ ok: false, reason: '已停止' });
        return;
      }
      let media = getMedia();
      // 视频元素重建（防挂机平台会换掉 <video>）：重新接管新元素
      if (!media || !media.isConnected) {
        if (hooks.reacquire?.()) media = getMedia();
      }
      if (media && media !== bound) bind(media);
      hooks.onPoll?.();
      if (!media) {
        if (Date.now() - startedAt >= maxWaitMs) {
          finish({ ok: false, reason: '媒体元素已消失且未找到替代' });
        }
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
  let media = visibleMedia(doc, win);
  if (!media) {
    // 懒加载媒体（AI 课程资源面板晚于页面就绪挂载）：在发现窗口内轮询等待
    const findTimeoutMs = Math.max(0, Math.trunc(options.mediaFindTimeoutMs ?? 10_000));
    const deadline = Date.now() + findTimeoutMs;
    while (!media && Date.now() < deadline) {
      if (options.signal?.aborted) return { ok: false, reason: '已停止' };
      await new Promise((resolve) => setTimeout(resolve, 500));
      media = visibleMedia(doc, win);
    }
  }
  if (!media) return { ok: false, reason: '未找到可播放的视频/音频' };
  if (options.signal?.aborted) return { ok: false, reason: '已停止', media };

  const guards = options.guards !== false;
  const pageState = {
    /** 页面生命周期内是否成功起播过（不依赖元素 dataset——平台会重建 video 元素）。 */
    playedOnce: false,
    errorRetried: false,
    lastAttemptAt: 0,
    lastResumeAt: 0,
    attempts: 0,
  };
  const userPaused = new WeakSet<HTMLMediaElement>();
  const attached = new WeakSet<HTMLMediaElement>();
  const watchdogs = new Set<ReturnType<typeof setTimeout>>();
  const getMedia = (): HTMLMediaElement | null => media;

  const applyPlaybackSettings = (target: HTMLMediaElement): void => {
    try {
      target.muted = options.muted !== false;
    } catch {
      // ignore
    }
    if (Number.isFinite(options.playbackRate) && (options.playbackRate ?? 0) > 0) {
      try {
        target.playbackRate = clampRate(options.playbackRate);
      } catch {
        // ignore
      }
    }
  };

  function attemptStart(target: HTMLMediaElement): void {
    const now = Date.now();
    if (now - pageState.lastAttemptAt < 400) return;
    pageState.lastAttemptAt = now;
    try {
      const played = target.play();
      if (played && typeof (played as Promise<void>).catch === 'function') {
        // 拒绝不直接判失败：由看门狗升级保障链（有的平台用户手势后仍会继续播放）
        (played as Promise<void>).catch(() => undefined);
      }
    } catch {
      // jsdom / 自动播放策略会同步抛错；继续等 ended 或看门狗
    }
  }

  function armWatchdog(target: HTMLMediaElement): void {
    if (!guards) return;
    const timer = setTimeout(() => {
      watchdogs.delete(timer);
      if (media !== target || !target.isConnected || target.ended) return;
      if (userPaused.has(target)) return;
      if (!target.paused) return; // 已在播放
      if (pageState.attempts >= 3) return;
      escalate(target);
    }, 2500);
    watchdogs.add(timer);
  }

  function escalate(target: HTMLMediaElement): void {
    // 第 1 轮：合成点击播放按钮；第 2 轮：静音代播；第 3 轮：再点一次按钮
    pageState.attempts += 1;
    if (pageState.attempts === 1 || pageState.attempts === 3) {
      const toggle = doc ? findPlayToggle(doc, win) : null;
      if (toggle) {
        try {
          safeClick(toggle, win);
        } catch {
          // ignore
        }
      }
    } else if (pageState.attempts === 2) {
      try {
        target.muted = true;
      } catch {
        // ignore
      }
    }
    attemptStart(target);
    armWatchdog(target);
  }

  function attachGuards(target: HTMLMediaElement): void {
    if (attached.has(target)) return;
    attached.add(target);
    target.addEventListener('play', () => {
      pageState.playedOnce = true;
    });
    if (!guards) return;
    target.addEventListener('ratechange', () => {
      if (media !== target) return;
      const rate = Number(options.playbackRate);
      if (!Number.isFinite(rate) || rate <= 0) return;
      if (Math.abs(target.playbackRate - clampRate(rate)) > 0.01) {
        try {
          target.playbackRate = clampRate(rate);
        } catch {
          // ignore
        }
      }
    });
    target.addEventListener('pause', () => {
      if (media !== target || !pageState.playedOnce || target.ended) return;
      if (userPaused.has(target)) return;
      setTimeout(() => {
        if (media !== target || !target.isConnected || target.ended || !target.paused) return;
        if (userPaused.has(target)) return;
        if (target.ownerDocument?.hidden) return;
        if (Date.now() - pageState.lastResumeAt < 2500) return;
        pageState.lastResumeAt = Date.now();
        attemptStart(target);
        armWatchdog(target);
      }, 500);
    });
  }

  /** 播放器区域内的真实点击：区分「用户主动暂停」与「平台/策略暂停」。 */
  const onDocClick = (event: Event): void => {
    if (!event.isTrusted) return;
    const target = event.target as Element | null;
    // 跨 realm 安全（jsdom/沙箱下 instanceof Element 可能不可靠）：鸭式判定
    if (!target || typeof target.closest !== 'function' || target.nodeType !== 1) return;
    const inPlayer = target.closest('video, audio, [class*="player"], [class*="prism"], [class*="vjs"]');
    if (!inPlayer) return;
    const playIntent = target.closest('[class*="play"], [aria-label*="播放"]');
    const wantsPlay = Boolean(playIntent && !PAUSE_STATE_RE.test(String((playIntent as HTMLElement).className ?? '')));
    const snapshot = visibleMediaList(doc, win).map((item) => ({
      media: item,
      playing: !item.paused && !item.ended,
    }));
    setTimeout(() => {
      for (const item of snapshot) {
        if (!item.media.isConnected || item.media.ended) continue;
        if (item.playing && item.media.paused && !wantsPlay) {
          userPaused.add(item.media);
        } else if (!item.playing && !item.media.paused) {
          userPaused.delete(item.media);
          if (guards && pageState.playedOnce) {
            attemptStart(item.media);
            armWatchdog(item.media);
          }
        }
      }
    }, 150);
  };

  const onVisibility = (): void => {
    if (!doc || doc.hidden || !guards) return;
    setTimeout(() => {
      if (!pageState.playedOnce) return;
      for (const item of visibleMediaList(doc, win)) {
        if (item.paused && !item.ended && !userPaused.has(item)) {
          attemptStart(item);
          armWatchdog(item);
        }
      }
    }, 800);
  };

  applyPlaybackSettings(media);
  attachGuards(media);
  if (doc) {
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('visibilitychange', onVisibility);
  }
  attemptStart(media);
  armWatchdog(media);

  const duration = Number(media.duration);
  const remainingMs =
    Number.isFinite(duration) && duration > 0
      ? Math.max(
          30_000,
          ((duration - Math.max(0, media.currentTime)) * 1000) /
            Math.max(0.25, media.playbackRate || 1) +
            30_000,
        )
      : 30 * 60_000;
  const maxWaitMs = Math.max(options.maxWaitMs ?? 0, Math.min(4 * 60 * 60_000, remainingMs));

  const cleanupAll = (): void => {
    for (const timer of watchdogs) clearTimeout(timer);
    watchdogs.clear();
    if (doc) {
      doc.removeEventListener('click', onDocClick, true);
      doc.removeEventListener('visibilitychange', onVisibility);
    }
  };

  const result = await waitForEnded(getMedia, win, { ...options, maxWaitMs }, {
    reacquire: () => {
      const next = visibleMedia(doc, win);
      if (!next || next === media) return false;
      media = next;
      applyPlaybackSettings(media);
      attachGuards(media);
      attemptStart(media);
      armWatchdog(media);
      return true;
    },
    onError: () => {
      // 首次 media error：自动 load() 重试一次；二次错误才判失败
      if (pageState.errorRetried) return false;
      const target = media;
      if (!target) return false;
      pageState.errorRetried = true;
      setTimeout(() => {
        if (!target.isConnected) return;
        try {
          target.load();
        } catch {
          // ignore
        }
        attemptStart(target);
        armWatchdog(target);
      }, 1200);
      return true;
    },
  });

  cleanupAll();
  return { ...result, attempts: pageState.attempts };
}