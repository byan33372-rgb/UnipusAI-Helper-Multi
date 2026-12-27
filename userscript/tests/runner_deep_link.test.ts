/**
 * 深链任务页批量续跑与工作台宿主守护回归测试（rc.9）：
 * - 智慧树 AI 课程这类平台点击叶子后整页重载、页面仍被判为目录，
 *   URL 偏离目录 URL 且有活动任务时应按任务页续跑（_runActiveBatchTask），
 *   而不是回目录重挑任务（_resumeFromDirectory）；
 * - 工作台宿主被页面重渲摘掉后由守护自动重挂。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetGmMemoryForTest, setGmAdapterForTest } from '../src/core/gm';
import { DEFAULT_CONFIG } from '../src/core/config';
import { AppRunner } from '../src/engine/runner';
import { WorkbenchUI } from '../src/ui/workbench';
import { zhidaoPlatform } from '../src/platforms/zhidao';
import type { PageKind } from '../src/browser/playerDetect';
import type { CatalogTask } from '../src/types/models';
import type { PlatformAdapter, PlatformPageKind } from '../src/platforms/types';

const AI_COURSE_DIR =
  'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/11111111/22222222/271723';
const AI_COURSE_DEEP =
  'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/11111111/33333333/271723?mapUid=4444444444444444';

function createWindow(html = '', url = AI_COURSE_DIR) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

function aiCourseTask(id = 'leaf-1'): CatalogTask {
  return {
    id,
    l1_idx: 0,
    l2_idx: 0,
    l1_title: 'Blind Dates',
    l2_title: '',
    display: 'Blind Dates',
    is_l2: false,
    is_compulsory: true,
    section: '知识单元：Warming up',
    unit_label: '知识单元：Warming up',
    unit_name: '知识单元：Warming up',
    status: 'todo',
    status_text: '必学 0/1',
    is_scored: null,
    url: '',
    task_kind: 'video',
    platform: 'zhidao',
  } as CatalogTask;
}

function zhidaoCatalogPlatform(): PlatformAdapter {
  return {
    id: 'zhidao',
    displayName: '知到',
    hosts: ['zhihuishu.com'],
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
      accountLabel: '测试同学',
      source: 'live',
      updatedAt: 1,
    }),
    scanTasks: async () => [],
    openTask: async () => 'opened',
    solveCurrentPage: async () => ({ outcome: 'done' as const }),
  };
}

function setupRunner(url: string) {
  const { win, doc } = createWindow('', url);
  const runner = new AppRunner({
    win,
    doc,
    config: { ...DEFAULT_CONFIG },
    platform: zhidaoCatalogPlatform(),
  });
  return { win, doc, runner };
}

function seedBatch(runner: AppRunner, directoryUrl: string) {
  const task = aiCourseTask();
  const taskId = String(task.id);
  runner.session.setTasks([task]);
  runner.session.setSelection([taskId], true);
  runner.session.startBatch(directoryUrl);
  runner.session.setActiveTask(taskId, 0, '');
  return task;
}

describe('深链任务页批量续跑', () => {
  beforeEach(() => {
    resetGmMemoryForTest();
    setGmAdapterForTest(null);
  });
  afterEach(() => {
    setGmAdapterForTest(null);
  });

  it('continues the active task when the deep-linked URL drifted from the directory', async () => {
    const { runner } = setupRunner(AI_COURSE_DEEP);
    seedBatch(runner, AI_COURSE_DIR);
    const active = vi.spyOn(runner as never, '_runActiveBatchTask' as never).mockResolvedValue(undefined);
    const resume = vi.spyOn(runner as never, '_resumeFromDirectory' as never).mockResolvedValue(undefined);

    await runner.onPageReady();

    expect(active).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();
    runner.dispose();
  });

  it('resumes from the directory when the page is still on the directory URL', async () => {
    const { runner } = setupRunner(AI_COURSE_DIR);
    seedBatch(runner, AI_COURSE_DIR);
    const active = vi.spyOn(runner as never, '_runActiveBatchTask' as never).mockResolvedValue(undefined);
    const resume = vi.spyOn(runner as never, '_resumeFromDirectory' as never).mockResolvedValue(undefined);

    await runner.onPageReady();

    expect(resume).toHaveBeenCalledTimes(1);
    expect(active).not.toHaveBeenCalled();
    runner.dispose();
  });

  it('continues the active task on a same-URL hybrid media page instead of re-clicking from the directory', async () => {
    // 同 URL 重载 + 屏内有视频（AI 课程活动叶子点击不换位）：按任务页续跑，不回目录重挑
    const { win, doc } = createWindow(
      '<video src="https://wsvideo.example.com/a.mp4"></video>',
      AI_COURSE_DIR,
    );
    const runner = new AppRunner({
      win,
      doc,
      config: { ...DEFAULT_CONFIG },
      platform: zhidaoCatalogPlatform(),
    });
    seedBatch(runner, AI_COURSE_DIR);
    const active = vi.spyOn(runner as never, '_runActiveBatchTask' as never).mockResolvedValue(undefined);
    const resume = vi.spyOn(runner as never, '_resumeFromDirectory' as never).mockResolvedValue(undefined);

    await runner.onPageReady();

    expect(active).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();
    runner.dispose();
  });
});

describe('工作台宿主断开守护', () => {
  beforeEach(() => {
    resetGmMemoryForTest();
    setGmAdapterForTest(null);
  });
  afterEach(() => {
    setGmAdapterForTest(null);
  });

  it('re-attaches the host after the page re-render detached it', () => {
    const { win, doc, runner } = setupRunner('https://www.yuketang.cn/web/course-list');
    const ui = new WorkbenchUI({ runner, win, doc });
    expect(ui.mounted).toBe(true);
    const host = ui.host;
    expect(host && host.isConnected).toBe(true);

    // 模拟页面 SPA 重渲把宿主从 document 摘掉
    host!.remove();
    expect(host!.isConnected).toBe(false);

    (ui as never as { _guardHost(): void })._guardHost();
    expect(host!.isConnected).toBe(true);

    ui.destroy();
    runner.dispose();
  });

  it('pulls the host back to documentElement when the page reparents it', () => {
    // AI 课程页 Vue 把游离节点搬进带 transform/filter 的容器：宿主跟随陷入
    // 低层叠上下文被页面内容压住；守护每拍拉回根层。
    const { win, doc, runner } = setupRunner('https://www.yuketang.cn/web/course-list');
    const ui = new WorkbenchUI({ runner, win, doc });
    const host = ui.host!;
    const wrapper = doc.createElement('div');
    doc.body.appendChild(wrapper);
    wrapper.appendChild(host);
    expect(host.parentElement).toBe(wrapper);

    (ui as never as { _guardHost(): void })._guardHost();
    expect(host.parentElement).toBe(doc.documentElement);

    ui.destroy();
    runner.dispose();
  });
});

describe('混合目录页「处理当前页」门禁', () => {
  beforeEach(() => {
    resetGmMemoryForTest();
    setGmAdapterForTest(null);
  });
  afterEach(() => {
    setGmAdapterForTest(null);
  });

  it('allows quickSolve on a hybrid catalog page with visible media', async () => {
    const { win, doc } = createWindow(
      '<video src="https://wsvideo.example.com/a.mp4"></video>',
      AI_COURSE_DIR,
    );
    const runner = new AppRunner({
      win,
      doc,
      config: { ...DEFAULT_CONFIG },
      platform: {
        ...zhidaoCatalogPlatform(),
        solveCurrentPage: async () => ({ outcome: 'done' as const }),
      },
    });
    const result = await runner.quickSolve();
    expect(result.ok).toBe(true);
    runner.dispose();
  });

  it('allows quickSolve on a learnPage doc-leaf page without media', async () => {
    // 文档叶页：无可见媒体但 docTriage 适用（learnPage 三段 15+ 位 ID）→ 门禁放行
    const { win, doc } = createWindow(
      '',
      'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/2096891214711042048/2026842557996208128/271723?mapUid=2003347311261462528',
    );
    const runner = new AppRunner({
      win,
      doc,
      config: { ...DEFAULT_CONFIG },
      platform: {
        ...zhidaoCatalogPlatform(),
        solveCurrentPage: async () => ({ outcome: 'done' as const }),
      },
    });
    const result = await runner.quickSolve();
    expect(result.ok).toBe(true);
    runner.dispose();
  });

  it('still rejects quickSolve on a catalog page without media or doc-leaf ids', async () => {
    const { win, doc } = createWindow(
      '',
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    const runner = new AppRunner({
      win,
      doc,
      config: { ...DEFAULT_CONFIG },
      platform: zhidaoCatalogPlatform(),
    });
    const result = await runner.quickSolve();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('处理当前页');
    runner.dispose();
  });
});

describe('懒加载媒体题型重推', () => {
  it('waits for a late-mounted video and plays it instead of skipping', async () => {
    // AI 课程资源面板懒加载：<video> 晚于处理时刻进 DOM，应等待重推为 video 并播放
    const { win, doc } = createWindow('<div id="slot"></div>', AI_COURSE_DIR);
    const video = doc.createElement('video');
    video.setAttribute('src', 'https://wsvideo.example.com/a.mp4');
    setTimeout(() => {
      doc.getElementById('slot')!.appendChild(video);
      setTimeout(() => video.dispatchEvent(new win.Event('ended')), 900);
    }, 1000);
    const logger = { info: () => {}, warn: () => {}, error: () => {}, log: () => {}, debug: () => {} };
    const result = await (zhidaoPlatform.solveCurrentPage as any)({
      doc,
      win,
      task: null,
      logger,
    });
    expect(result.outcome).toBe('done');
  }, 15_000);
});