/**
 * 多平台适配层离线测试：注册表、页面识别、登录态、卡片扫描、登录态存储、
 * 视频播放与 AppRunner 注入贯通。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与 bundle_smoke 一致）
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { resetGmMemoryForTest, setGmAdapterForTest } from '../src/core/gm';
import { DEFAULT_CONFIG } from '../src/core/config';
import { AppRunner } from '../src/engine/runner';
import { detectPlatform, getPlatform } from '../src/platforms/registry';
import { unipusPlatform } from '../src/platforms/unipus';
import { yuketangPlatform } from '../src/platforms/yuketang';
import { zhidaoPlatform } from '../src/platforms/zhidao';
import {
  clearPlatformLogin,
  loadPlatformLogins,
  PLATFORM_LOGINS_KEY,
  readPlatformLogin,
  rememberPlatformLogin,
} from '../src/platforms/loginStore';
import { playMediaToEnd } from '../src/platforms/media';
import { gmGetValue } from '../src/core/gm';
import type { PageKind } from '../src/browser/playerDetect';
import type { CatalogTask } from '../src/types/models';
import type { PlatformAdapter, PlatformPageKind } from '../src/platforms/types';

interface TestWindow {
  win: any;
  doc: Document;
}

function createWindow(
  html = '<!doctype html><html><body></body></html>',
  url = 'https://www.yuketang.cn/web/course-list',
): TestWindow {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

describe('platform registry', () => {
  it('detects platforms by host suffix', () => {
    expect(detectPlatform('https://ucloud.unipus.cn/home')?.id).toBe('unipus');
    expect(detectPlatform('https://ucontent.unipus.cn/pc.html')?.id).toBe('unipus');
    expect(detectPlatform('https://www.yuketang.cn/web/course-list')?.id).toBe('yuketang');
    expect(detectPlatform('https://pro.yuketang.cn/v2/web/')?.id).toBe('yuketang');
    expect(detectPlatform('https://studyh5.zhihuishu.com/videoStudy.html')?.id).toBe('zhidao');
    expect(detectPlatform('https://hike.zhihuishu.com/aidedteaching/')?.id).toBe('zhidao');
    expect(detectPlatform('https://example.com/')).toBeNull();
    expect(detectPlatform('')).toBeNull();
  });

  it('resolves adapters by id', () => {
    expect(getPlatform('unipus')?.displayName).toBe('U校园');
    expect(getPlatform('yuketang')?.displayName).toBe('雨课堂');
    expect(getPlatform('zhidao')?.displayName).toBe('知到');
  });
});

describe('U校园 adapter passthrough', () => {
  it('classifies a U Campus directory via the adapter', () => {
    const { win, doc } = createWindow(
      '<div class="unitTabScrollContainer"><div class="taskItemInnerLayout"></div></div>',
      'https://ucloud.unipus.cn/app/cmgt/resource-detail/20000980824',
    );
    expect(unipusPlatform.classifyPage(win, doc)).toBe('ucloud_directory');
    expect(unipusPlatform.pageKind(win, doc)).toBe('catalog');
  });

  it('reports logged out without a live token', () => {
    const { win, doc } = createWindow('', 'https://ucloud.unipus.cn/home');
    expect(unipusPlatform.readLoginState(win, doc).loggedIn).toBe(false);
  });
});

describe('yuketang page mapping', () => {
  it('maps login / catalog / task / other pages', () => {
    const login = createWindow(
      '<form><input id="username"><input type="password"></form>',
      'https://www.yuketang.cn/login',
    );
    expect(yuketangPlatform.pageKind(login.win, login.doc)).toBe('login');
    expect(yuketangPlatform.classifyPage(login.win, login.doc)).toBe('sso');

    const catalog = createWindow(
      '<div class="lesson-item"><a class="title" href="/web/video/1">第一课</a></div>',
      'https://www.yuketang.cn/web/course-list',
    );
    expect(yuketangPlatform.pageKind(catalog.win, catalog.doc)).toBe('catalog');
    expect(yuketangPlatform.classifyPage(catalog.win, catalog.doc)).toBe('ucloud_directory');

    const task = createWindow(
      '<video src="https://cdn.example.com/clip.mp4"></video>',
      'https://www.yuketang.cn/web/video/1',
    );
    expect(yuketangPlatform.pageKind(task.win, task.doc)).toBe('task');
    expect(yuketangPlatform.classifyPage(task.win, task.doc)).toBe('player_v2');

    const other = createWindow('', 'https://www.yuketang.cn/help');
    expect(yuketangPlatform.pageKind(other.win, other.doc)).toBe('other');
  });
});

describe('zhidao page mapping', () => {
  it('maps login / catalog / task pages', () => {
    const login = createWindow(
      '<form><input type="password"></form>',
      'https://www.zhihuishu.com/login',
    );
    expect(zhidaoPlatform.pageKind(login.win, login.doc)).toBe('login');

    const catalog = createWindow(
      '<div class="chapter-item"><a href="/course/1">第一章</a></div>',
      'https://hike.zhihuishu.com/aidedteaching/lessonList',
    );
    expect(zhidaoPlatform.pageKind(catalog.win, catalog.doc)).toBe('catalog');

    const task = createWindow(
      '<video src="https://cdn.example.com/clip.mp4"></video>',
      'https://studyh5.zhihuishu.com/videoStudy.html',
    );
    expect(zhidaoPlatform.pageKind(task.win, task.doc)).toBe('task');
    expect(zhidaoPlatform.classifyPage(task.win, task.doc)).toBe('player_v2');
  });
});

describe('platform login state', () => {
  it('treats yuketang session cookie as logged in', () => {
    const { win, doc } = createWindow('', 'https://www.yuketang.cn/web/course-list');
    win.document.cookie = 'sessionid=abc; university_id=42';
    const state = yuketangPlatform.readLoginState(win, doc);
    expect(state.loggedIn).toBe(true);
    expect(state.source).toBe('live');
  });

  it('does not treat anonymous zhidao cookies as logged in', () => {
    const { win, doc } = createWindow('', 'https://studyh5.zhihuishu.com/videoStudy.html');
    win.document.cookie = 'uuid=anon; acw_tc=x';
    expect(zhidaoPlatform.readLoginState(win, doc).loggedIn).toBe(false);
    win.document.cookie = 'SESSION=real-session';
    expect(zhidaoPlatform.readLoginState(win, doc).loggedIn).toBe(true);
  });

  it('forces logged-out on a visible login form', () => {
    const { win, doc } = createWindow(
      '<form><input type="password"></form>',
      'https://www.yuketang.cn/course-list',
    );
    win.document.cookie = 'sessionid=abc';
    expect(yuketangPlatform.readLoginState(win, doc).loggedIn).toBe(false);
  });

  it('reads an account label from storage without persisting tokens', () => {
    const { win, doc } = createWindow('', 'https://www.yuketang.cn/web/course-list');
    win.localStorage.setItem('YX_USER_INFO', JSON.stringify({ nickname: '张三' }));
    const state = yuketangPlatform.readLoginState(win, doc);
    expect(state.loggedIn).toBe(true);
    expect(state.accountLabel).toBe('张三');
  });
});

describe('catalog card scanning', () => {
  it('scans yuketang lesson cards with status and kind', async () => {
    const { win, doc } = createWindow(
      `
      <div class="lesson-item"><a class="title" href="/web/video/1">第1课 观看视频</a><span class="status">未完成</span></div>
      <div class="lesson-item"><a class="title" href="/web/video/2">第2课 单元测验</a><span class="status">已完成</span></div>
      <a href="/settings">设置</a>
      `,
      'https://www.yuketang.cn/web/course-list',
    );
    const tasks = await yuketangPlatform.scanTasks({ doc, win });
    expect(tasks).toHaveLength(2);
    expect(tasks[0].url).toContain('/web/video/1');
    expect(tasks[0].status).toBe('todo');
    expect(tasks[0].task_kind).toBe('video');
    expect(tasks[0].platform).toBe('yuketang');
    expect(tasks[1].status).toBe('done');
    expect(tasks[1].task_kind).toBe('quiz');
    expect(tasks.some((task) => (task.url ?? '').includes('/settings'))).toBe(false);
  });

  it('dedupes nested cards sharing the same link', async () => {
    const { win, doc } = createWindow(
      `
      <div class="chapter-item">
        <a href="/web/video/1">第一章 整章标题很长很长</a>
        <div class="lesson-item"><a href="/web/video/1">1.1 具体一课</a></div>
      </div>
      `,
      'https://www.yuketang.cn/web/course-list',
    );
    const tasks = await yuketangPlatform.scanTasks({ doc, win });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].l1_title).toBe('1.1 具体一课');
  });

  it('scans zhidao catalogue items', async () => {
    const { win, doc } = createWindow(
      '<ul class="catalogue"><li class="clearfix"><a href="/video/1">第一节 视频</a></li></ul>',
      'https://hike.zhihuishu.com/aidedteaching/lessonList',
    );
    const tasks = await zhidaoPlatform.scanTasks({ doc, win });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].task_kind).toBe('video');
    expect(tasks[0].platform).toBe('zhidao');
  });
});

describe('platform login store', () => {
  it('remembers and reads per-platform state without cross-contamination', () => {
    resetGmMemoryForTest();
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '张三',
      source: 'live',
      updatedAt: 100,
    });
    expect(readPlatformLogin('yuketang').loggedIn).toBe(true);
    expect(readPlatformLogin('yuketang').accountLabel).toBe('张三');
    expect(readPlatformLogin('yuketang').source).toBe('cached');
    expect(readPlatformLogin('zhidao').loggedIn).toBe(false);
    expect(readPlatformLogin('unipus').accountLabel).toBe('未记录');
  });

  it('keeps the newer record and never stores raw tokens', () => {
    resetGmMemoryForTest();
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '新记录',
      source: 'live',
      updatedAt: 200,
    });
    rememberPlatformLogin('yuketang', {
      loggedIn: false,
      accountLabel: '旧记录',
      source: 'live',
      updatedAt: 50,
    });
    const raw = gmGetValue<unknown>(PLATFORM_LOGINS_KEY, null);
    expect(JSON.stringify(raw)).not.toContain('token');
    expect(JSON.stringify(raw)).not.toContain('sessionid');
    expect(readPlatformLogin('yuketang').accountLabel).toBe('新记录');
    expect(readPlatformLogin('yuketang').loggedIn).toBe(true);
  });

  it('clears a single platform record', () => {
    resetGmMemoryForTest();
    rememberPlatformLogin('zhidao', {
      loggedIn: true,
      accountLabel: '知到用户',
      source: 'live',
      updatedAt: 300,
    });
    clearPlatformLogin('zhidao');
    expect(readPlatformLogin('zhidao').source).toBe('none');
    expect(Object.keys(loadPlatformLogins().platforms)).toHaveLength(0);
  });
});

describe('media playback helper', () => {
  it('resolves when the media ends', async () => {
    const { win, doc } = createWindow(
      '<video src="https://cdn.example.com/clip.mp4"><source src="https://cdn.example.com/clip.mp4"></video>',
      'https://www.yuketang.cn/web/video/1',
    );
    const media = doc.querySelector('video') as HTMLVideoElement;
    const done = playMediaToEnd(doc, { win });
    setTimeout(() => media.dispatchEvent(new win.Event('ended')), 0);
    const result = await done;
    expect(result.ok).toBe(true);
  });

  it('fails clearly when no playable media exists', async () => {
    const { win, doc } = createWindow('<div></div>', 'https://www.yuketang.cn/web/video/1');
    const result = await playMediaToEnd(doc, { win, mediaFindTimeoutMs: 300 });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('未找到');
  });
});

describe('platform solve fallbacks', () => {
  it('returns skipped_unsupported for quiz pages', async () => {
    const { win, doc } = createWindow(
      '<div class="question"><textarea></textarea></div>',
      'https://www.yuketang.cn/quiz/1',
    );
    const result = await yuketangPlatform.solveCurrentPage!({ doc, win, task: null });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('暂未适配');
  });
});

function fakePlatform(overrides: Partial<PlatformAdapter> = {}): PlatformAdapter {
  return {
    id: 'yuketang',
    displayName: '雨课堂',
    hosts: ['yuketang.cn'],
    capabilities: {
      scan: true,
      study: true,
      solve: true,
      loginState: true,
      supportedTaskKinds: ['video'],
    },
    classifyPage: () => 'ucloud_directory' as PageKind,
    pageKind: (): PlatformPageKind => 'catalog',
    readLoginState: () => ({
      loggedIn: true,
      accountLabel: '测试用户',
      source: 'live',
      updatedAt: 1,
    }),
    scanTasks: async () => [],
    openTask: async () => 'opened',
    solveCurrentPage: async () => ({ outcome: 'done' as const }),
    ...overrides,
  };
}

function yuketangTask(): CatalogTask {
  return {
    id: 'yuketang-abc',
    l1_idx: 0,
    l2_idx: 0,
    l1_title: '第一课 视频',
    l2_title: '',
    display: '第一课 视频',
    is_l2: false,
    is_compulsory: true,
    section: '',
    status: 'todo',
    platform: 'yuketang',
    task_kind: 'video',
    url: 'https://www.yuketang.cn/web/video/1',
  };
}

describe('AppRunner platform injection', () => {
  beforeEach(() => {
    resetGmMemoryForTest();
    setGmAdapterForTest(null);
  });

  afterEach(() => {
    setGmAdapterForTest(null);
    resetGmMemoryForTest();
  });

  it('scan delegates to the platform adapter and snapshot exposes platform fields', async () => {
    const { win, doc } = createWindow(
      '<div class="lesson-item"><a href="/web/video/1">第一课</a></div>',
      'https://www.yuketang.cn/web/course-list',
    );
    const platform = fakePlatform({ scanTasks: async () => [yuketangTask()] });
    const runner = new AppRunner({ win, doc, config: { ...DEFAULT_CONFIG }, platform });
    const result = await runner.scan(false);
    expect(result.ok).toBe(true);
    const snapshot = runner.snapshot();
    expect(snapshot.tasks).toHaveLength(1);
    expect(snapshot.platformId).toBe('yuketang');
    expect(snapshot.platformName).toBe('雨课堂');
    expect(snapshot.platformPageKind).toBe('catalog');
    expect(snapshot.platformLogin?.loggedIn).toBe(true);
    runner.dispose();
  });

  it('refuses scanning when the platform login page is open', async () => {
    const { win, doc } = createWindow('<form><input type="password"></form>', 'https://www.yuketang.cn/login');
    const platform = fakePlatform({
      classifyPage: () => 'sso' as PageKind,
      pageKind: () => 'login',
    });
    const runner = new AppRunner({ win, doc, config: { ...DEFAULT_CONFIG }, platform });
    expect(runner.snapshot().pageKind).toBe('sso');
    const result = await runner.scan(false);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('登录');
    runner.dispose();
  });

  it('quickSolve routes to the platform executor and tolerates unsupported tasks', async () => {
    const { win, doc } = createWindow(
      '<div class="question"><textarea></textarea></div>',
      'https://www.yuketang.cn/quiz/1',
    );
    const platform = fakePlatform({
      classifyPage: () => 'player_v2' as PageKind,
      pageKind: () => 'task',
      solveCurrentPage: async () => ({
        outcome: 'skipped_unsupported',
        reason: '雨课堂自动答题暂未适配',
      }),
    });
    const runner = new AppRunner({ win, doc, config: { ...DEFAULT_CONFIG }, platform });
    const result = await runner.quickSolve();
    expect(result.ok).toBe(true);
    expect(result.error).toContain('暂未适配');
    expect(runner.snapshot().status).toBe('就绪');
    runner.dispose();
  });
});