/**
 * media 播放保障链回归测试（rc.9，借鉴自动连播插件 v0.6.4 踩坑史）：
 * 起播看门狗升级链（play 被拒 → 播放按钮合成点击 → 静音代播）、
 * 防暂停自动恢复、用户主动暂停识别（isTrusted）、media error 自动重试。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

import { playMediaToEnd } from '../src/platforms/media';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function createWindow(html: string, url = 'https://www.yuketang.cn/web/video/1') {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

function setupVideo(html: string) {
  const { win, doc } = createWindow(html);
  const video = doc.querySelector('video') as HTMLVideoElement;
  const state = { paused: true, playCalls: 0, toggleClicks: 0 };
  Object.defineProperty(video, 'paused', { configurable: true, get: () => state.paused });
  video.play = vi.fn(() => {
    state.playCalls += 1;
    return Promise.resolve();
  });
  video.pause = vi.fn(() => {
    state.paused = true;
    video.dispatchEvent(new win.Event('pause'));
    return undefined;
  });
  return { win, doc, video, state };
}

/** play 成功后置为播放态并派发 play 事件（playedOnce 标记来源）。 */
function makePlayingPlay(video: HTMLVideoElement, win: any, state: { paused: boolean; playCalls: number }) {
  return () => {
    state.playCalls += 1;
    state.paused = false;
    video.dispatchEvent(new win.Event('play'));
    return Promise.resolve();
  };
}

describe('media playback guards', () => {
  it('escalates play rejection: play button click → muted fallback → watchdog re-checks', async () => {
    const { win, doc, video, state } = setupVideo(
      '<video src="https://cdn.example.com/a.mp4"></video>' +
        '<button class="vjs-play-control" aria-label="播放"></button>',
    );
    const toggle = doc.querySelector('button') as HTMLElement;
    video.play = vi.fn(() => {
      state.playCalls += 1;
      return Promise.reject(new Error('NotAllowedError'));
    });
    toggle.addEventListener('click', () => {
      state.toggleClicks += 1;
    });

    const done = playMediaToEnd(doc, { win, pollMs: 200 });
    // 看门狗 2.5s/轮：t≈2.5s 第 1 轮（点按钮）、5s 第 2 轮（静音）、7.5s 第 3 轮（再点按钮）
    setTimeout(() => video.dispatchEvent(new win.Event('ended')), 8200);
    const result = await done;

    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(3);
    expect(state.toggleClicks).toBe(2);
    expect(video.muted).toBe(true);
    expect(state.playCalls).toBe(4);
  }, 15_000);

  it('auto-resumes when the platform pauses an already-playing video', async () => {
    const { win, doc, video, state } = setupVideo('<video src="https://cdn.example.com/a.mp4"></video>');
    video.play = vi.fn(makePlayingPlay(video, win, state));

    const done = playMediaToEnd(doc, { win, pollMs: 200 });
    await sleep(60);
    expect(state.paused).toBe(false);

    video.pause(); // 平台失焦/移出暂停
    await sleep(800); // 500ms 恢复检查 + 节流
    expect(state.paused).toBe(false);
    expect(state.playCalls).toBe(2);

    video.dispatchEvent(new win.Event('ended'));
    const result = await done;
    expect(result.ok).toBe(true);
  }, 10_000);

  it('respects a user-initiated pause (isTrusted click inside the player area)', async () => {
    const { win, doc, video, state } = setupVideo('<video src="https://cdn.example.com/a.mp4"></video>');
    video.play = vi.fn(makePlayingPlay(video, win, state));

    // jsdom 派发时监听器拿到的是另一个 wrapper，派发对象的 impl 补丁传不过去；
    // 在 playMediaToEnd 注册监听之前先挂一个捕获监听，把监听器侧事件的 isTrusted 补上
    doc.addEventListener(
      'click',
      (event) => {
        const symbol = Object.getOwnPropertySymbols(event).find((s) => {
          const value = (event as never as Record<symbol, unknown>)[s];
          return value && typeof value === 'object';
        });
        if (symbol) {
          (event as never as Record<symbol, { isTrusted: boolean }>)[symbol].isTrusted = true;
        }
      },
      true,
    );

    const done = playMediaToEnd(doc, { win, pollMs: 200 });
    await sleep(60);

    const click = new win.Event('click', { bubbles: true });
    video.dispatchEvent(click);
    video.pause(); // 用户点暂停（点击快照发生在暂停前 → playing）

    await sleep(800); // 150ms 用户暂停标记 + 500ms pause 恢复检查都应放行
    expect(state.playCalls).toBe(1); // 不自动恢复

    video.dispatchEvent(new win.Event('ended'));
    const result = await done;
    expect(result.ok).toBe(true);
  }, 10_000);

  it('retries load() once on media error and only fails on the second error', async () => {
    const { win, doc, video } = setupVideo('<video src="https://cdn.example.com/a.mp4"></video>');
    const load = vi.fn();
    video.load = load as any;

    const done = playMediaToEnd(doc, { win, pollMs: 200 });
    setTimeout(() => video.dispatchEvent(new win.Event('error')), 100);
    setTimeout(() => video.dispatchEvent(new win.Event('error')), 1700);
    const result = await done;

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('媒体播放失败');
    expect(load).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('waits for lazily mounted media before giving up', async () => {
    // AI 课程资源面板懒加载：视频元素晚于处理时刻进 DOM，发现窗口内应等到它
    const { win, doc } = createWindow('<div id="slot"></div>', 'https://www.yuketang.cn/web/video/1');
    const done = playMediaToEnd(doc, { win, pollMs: 200, mediaFindTimeoutMs: 4000 });
    setTimeout(() => {
      const video = doc.createElement('video');
      video.setAttribute('src', 'https://cdn.example.com/late.mp4');
      doc.getElementById('slot')!.appendChild(video);
      setTimeout(() => video.dispatchEvent(new win.Event('ended')), 900);
    }, 1000);
    const result = await done;
    expect(result.ok).toBe(true);
  }, 10_000);
});