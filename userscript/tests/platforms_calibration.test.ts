/**
 * 多平台 P0 校准与多账号登录态离线测试：
 * 雨课堂/知到目录真实结构、登录凭据名单、账号记录存储与切换边界。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { gmGetValue, gmSetValue, resetGmMemoryForTest, setGmAdapterForTest } from '../src/core/gm';
import { DEFAULT_CONFIG } from '../src/core/config';
import { AppRunner } from '../src/engine/runner';
import { yuketangPlatform } from '../src/platforms/yuketang';
import { zhidaoPlatform } from '../src/platforms/zhidao';
import {
  clearAllPlatformLogins,
  cyclePlatformAccount,
  derivePlatformAccountId,
  getActivePlatformAccount,
  listPlatformLogins,
  loadPlatformLogins,
  MAX_PLATFORM_ACCOUNTS,
  PLATFORM_LOGINS_KEY,
  readPlatformLogin,
  rememberPlatformLogin,
  removePlatformAccount,
  resolveDisplayLoginState,
  switchPlatformAccount,
} from '../src/platforms/loginStore';
import type { PlatformAdapter, PlatformLoginState } from '../src/platforms/types';

function createWindow(html: string, url: string) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

describe('多账号登录记录存储（v2）', () => {
  beforeEach(() => resetGmMemoryForTest());
  afterEach(() => resetGmMemoryForTest());

  it('stores multiple accounts per platform, newest first, and switches active account', () => {
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '张三',
      source: 'live',
      updatedAt: 100,
    });
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '李四',
      source: 'live',
      updatedAt: 200,
    });
    const list = listPlatformLogins('yuketang');
    expect(list.map((record) => record.accountLabel)).toEqual(['李四', '张三']);
    expect(getActivePlatformAccount('yuketang')?.accountLabel).toBe('李四');

    const zhangId = derivePlatformAccountId('yuketang', '张三');
    expect(switchPlatformAccount('yuketang', zhangId)).toBe(true);
    expect(getActivePlatformAccount('yuketang')?.accountLabel).toBe('张三');
    expect(readPlatformLogin('yuketang').accountLabel).toBe('张三');
    expect(readPlatformLogin('yuketang').source).toBe('cached');

    expect(switchPlatformAccount('yuketang', 'missing-id')).toBe(false);
    expect(getActivePlatformAccount('yuketang')?.accountLabel).toBe('张三');

    const cycled = cyclePlatformAccount('yuketang', 1);
    expect(cycled?.accountLabel).toBe('李四');
    expect(getActivePlatformAccount('yuketang')?.accountLabel).toBe('李四');
    expect(cyclePlatformAccount('yuketang', 1)?.accountLabel).toBe('张三');
  });

  it('does not rewrite v1 single-account data and migrates it safely', () => {
    gmSetValue(PLATFORM_LOGINS_KEY, {
      version: 1,
      platforms: {
        yuketang: {
          platformId: 'yuketang',
          loggedIn: true,
          accountLabel: '旧版账号',
          updatedAt: 123,
        },
      },
      active: { yuketang: 'legacy' },
    });
    const store = loadPlatformLogins();
    expect(store.platforms.yuketang).toHaveLength(1);
    expect(store.platforms.yuketang![0].accountLabel).toBe('旧版账号');
    expect(store.active.yuketang).toBe(store.platforms.yuketang![0].accountId);
    expect(readPlatformLogin('yuketang').loggedIn).toBe(true);
    expect(readPlatformLogin('yuketang').accountLabel).toBe('旧版账号');
  });

  it('falls back to an empty store on corrupted storage', () => {
    gmSetValue(PLATFORM_LOGINS_KEY, 'not-an-object');
    expect(loadPlatformLogins()).toEqual({ version: 2, platforms: {}, active: {} });
    gmSetValue(PLATFORM_LOGINS_KEY, { platforms: [1, 2], active: 'x' });
    expect(loadPlatformLogins()).toEqual({ version: 2, platforms: {}, active: {} });
  });

  it('caps each platform at MAX_PLATFORM_ACCOUNTS and keeps the newest ones', () => {
    for (let index = 0; index < MAX_PLATFORM_ACCOUNTS + 3; index += 1) {
      rememberPlatformLogin('zhidao', {
        loggedIn: true,
        accountLabel: `账号${index}`,
        source: 'live',
        updatedAt: 100 + index,
      });
    }
    const list = listPlatformLogins('zhidao');
    expect(list).toHaveLength(MAX_PLATFORM_ACCOUNTS);
    expect(list[0].accountLabel).toBe(`账号${MAX_PLATFORM_ACCOUNTS + 2}`);
    expect(list.some((record) => record.accountLabel === '账号0')).toBe(false);
  });

  it('ignores stale live writes and cached writes for the active account', () => {
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '新账号',
      source: 'live',
      updatedAt: 200,
    });
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '旧账号',
      source: 'live',
      updatedAt: 100,
    });
    expect(getActivePlatformAccount('yuketang')?.accountLabel).toBe('新账号');

    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '缓存账号',
      source: 'cached',
      updatedAt: 300,
    });
    // cached 写入不改变活动账号，即使更新时间最新
    expect(getActivePlatformAccount('yuketang')?.accountLabel).toBe('新账号');

    // 实时登录页（未登录）是最新 live 记录 → 活动账号随之回落
    rememberPlatformLogin('yuketang', {
      loggedIn: false,
      accountLabel: '未登录',
      source: 'live',
      updatedAt: 400,
    });
    expect(getActivePlatformAccount('yuketang')?.accountLabel).toBe('未登录');
    expect(getActivePlatformAccount('yuketang')?.loggedIn).toBe(false);
  });

  it('removes a single account and falls back to the next active record', () => {
    rememberPlatformLogin('zhidao', {
      loggedIn: true,
      accountLabel: '甲',
      source: 'live',
      updatedAt: 100,
    });
    rememberPlatformLogin('zhidao', {
      loggedIn: true,
      accountLabel: '乙',
      source: 'live',
      updatedAt: 200,
    });
    const liId = derivePlatformAccountId('zhidao', '乙');
    expect(removePlatformAccount('zhidao', liId)).toBe(true);
    expect(listPlatformLogins('zhidao').map((record) => record.accountLabel)).toEqual(['甲']);
    expect(getActivePlatformAccount('zhidao')?.accountLabel).toBe('甲');
    expect(removePlatformAccount('zhidao', liId)).toBe(false);
    clearAllPlatformLogins();
    expect(listPlatformLogins('zhidao')).toHaveLength(0);
  });

  it('merges live and cached account state for display', () => {
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '李四',
      source: 'live',
      updatedAt: 200,
    });
    const active = getActivePlatformAccount('yuketang')!;
    const liveZhang: PlatformLoginState = {
      loggedIn: true,
      accountLabel: '张三',
      source: 'live',
      updatedAt: 300,
    };
    // 活动账号（李四）≠ 页面实时账号（张三）→ 展示缓存记录
    const display = resolveDisplayLoginState('yuketang', liveZhang, active);
    expect(display.accountLabel).toBe('李四');
    expect(display.source).toBe('cached');

    // 活动账号 = 页面实时账号 → 展示实时状态
    switchPlatformAccount('yuketang', active.accountId);
    const liveLi: PlatformLoginState = {
      loggedIn: true,
      accountLabel: '李四',
      source: 'live',
      updatedAt: 300,
    };
    const matched = resolveDisplayLoginState('yuketang', liveLi, active);
    expect(matched.source).toBe('live');
    expect(matched.accountLabel).toBe('李四');
  });

  it('never persists raw token-like strings as account labels', () => {
    const token = 'Bearer ' + 'A'.repeat(60);
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: token,
      source: 'live',
      updatedAt: 100,
    });
    const raw = gmGetValue<unknown>(PLATFORM_LOGINS_KEY, null);
    expect(JSON.stringify(raw)).not.toContain('Bearer');
    expect(JSON.stringify(raw)).not.toContain('A'.repeat(60));
  });
});

describe('登录态探测校准', () => {
  it('yuketang only trusts sessionid; auxiliary cookies alone are logged out', () => {
    const { win, doc } = createWindow('', 'https://www.yuketang.cn/web/course-list');
    win.document.cookie = 'csrftoken=abc; university_id=42; user_id=7';
    expect(yuketangPlatform.readLoginState(win, doc).loggedIn).toBe(false);

    win.document.cookie = 'sessionid=real-session';
    const state = yuketangPlatform.readLoginState(win, doc);
    expect(state.loggedIn).toBe(true);
    expect(state.accountLabel).toBe('已登录');
  });

  it('yuketang detects login from user_profile/avatar when sessionid is HttpOnly', () => {
    const { win, doc } = createWindow(
      '<img alt="头像" src="https://cdn.example.com/avatar.png">',
      'https://www.yuketang.cn/ai-workspace/lms-graph/11111111/exercise/22222222',
    );
    // 真实页面 document.cookie 里没有 sessionid（HttpOnly）
    win.document.cookie = 'csrftoken=abc; university_id=42';
    win.localStorage.setItem(
      'user_profile',
      JSON.stringify({ name: '测试同学', nickname: '测试昵称' }),
    );
    win.localStorage.setItem('UserID', '123456');
    win.localStorage.setItem('Auth', 'x'.repeat(36));
    const state = yuketangPlatform.readLoginState(win, doc);
    expect(state.loggedIn).toBe(true);
    expect(state.accountLabel).toBe('测试同学');
  });

  it('never uses credential storage or generic nav text as account label', () => {
    const { win, doc } = createWindow(
      '<div class="userName">个人中心</div>',
      'https://www.yuketang.cn/web/course-list',
    );
    win.localStorage.setItem('Authorization', 'Bearer secret-token');
    win.localStorage.setItem(
      'YX_USER_INFO',
      JSON.stringify({ nickname: 'X'.repeat(64), userName: '张三' }),
    );
    const state = yuketangPlatform.readLoginState(win, doc);
    expect(state.loggedIn).toBe(true);
    // 导航词被过滤，跳过 token 样昵称，取到真实用户名
    expect(state.accountLabel).toBe('张三');

    win.localStorage.setItem(
      'YX_USER_INFO',
      JSON.stringify({ nickname: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature' }),
    );
    doc.querySelector('.userName')!.remove();
    expect(yuketangPlatform.readLoginState(win, doc).accountLabel).toBe('已登录');
  });

  it('zhidao excludes anonymous cookies and accepts CASLOGC/SESSION', () => {
    const { win, doc } = createWindow('', 'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1');
    win.document.cookie = 'uuid=anon; acw_tc=x';
    expect(zhidaoPlatform.readLoginState(win, doc).loggedIn).toBe(false);
    win.document.cookie = 'CASLOGC=abc123';
    expect(zhidaoPlatform.readLoginState(win, doc).loggedIn).toBe(true);
  });

  it('reads visible account name and rejects generic navigation labels', () => {
    const generic = createWindow(
      '<div class="nickname">个人中心</div>',
      'https://www.zhihuishu.com/stuExamWeb.html',
    );
    expect(zhidaoPlatform.readLoginState(generic.win, generic.doc).accountLabel).toBe('未登录');

    const named = createWindow(
      '<div class="nickname">小明同学</div>',
      'https://www.zhihuishu.com/stuExamWeb.html',
    );
    named.win.document.cookie = 'SESSION=real';
    expect(zhidaoPlatform.readLoginState(named.win, named.doc).accountLabel).toBe('小明同学');
  });
});

describe('页面类型校准', () => {
  it('classifies yuketang v2 catalog and task routes', () => {
    const catalog = createWindow(
      '<div class="logs-list"><div class="content-box"><section><h2>第一课</h2></section></div></div>',
      'https://www.yuketang.cn/v2/web/studentLog/123456',
    );
    expect(yuketangPlatform.pageKind(catalog.win, catalog.doc)).toBe('catalog');
    expect(yuketangPlatform.classifyPage(catalog.win, catalog.doc)).toBe('ucloud_directory');

    const workspace = createWindow(
      '<div class="nav-item-leaf-box"><span class="leaf-item">第一课</span></div>',
      'https://www.yuketang.cn/ai-workspace/lms-graph/a/b/c',
    );
    expect(yuketangPlatform.pageKind(workspace.win, workspace.doc)).toBe('catalog');

    const workspaceVideo = createWindow(
      '<div class="nav-item-leaf-box">导航</div><video src="https://cdn.example.com/a.mp4"></video>',
      'https://www.yuketang.cn/ai-workspace/lms-graph/a/b/c',
    );
    expect(yuketangPlatform.pageKind(workspaceVideo.win, workspaceVideo.doc)).toBe('task');

    const cards = createWindow(
      '<div class="courseware-list"></div>',
      'https://www.yuketang.cn/v2/web/studentCards/123',
    );
    expect(yuketangPlatform.pageKind(cards.win, cards.doc)).toBe('task');

    const proCatalog = createWindow(
      '<div class="leaf-detail">课件</div>',
      'https://pro.yuketang.cn/pro/lms/123/456/studycontent',
    );
    expect(yuketangPlatform.pageKind(proCatalog.win, proCatalog.doc)).toBe('catalog');
    const proTask = createWindow(
      '<div class="leaf-detail">播放器</div><video src="https://cdn.example.com/a.mp4"></video>',
      'https://pro.yuketang.cn/pro/lms/123/456/studycontent',
    );
    expect(yuketangPlatform.pageKind(proTask.win, proTask.doc)).toBe('task');
  });

  it('classifies the ai-workspace exercise iframe as a task page and reads the submitted quiz', async () => {
    const { win, doc } = createWindow(
      '<div class="nav-item-leaf-box">目录</div><iframe id="iframeExerciseId"></iframe>',
      'https://www.yuketang.cn/ai-workspace/lms-graph/11111111/exercise/22222222?is_chapter=1&node_id=33333333',
    );
    const frame = doc.querySelector('iframe') as HTMLIFrameElement;
    const frameDoc = frame.contentDocument!;
    frameDoc.body.innerHTML = `
      <div class="container-problem">
        <div class="item-type">单选题</div>
        <div class="problem-content">事件A与B相互独立的充分必要条件是( )。</div>
        <label class="el-radio problem-options__radio option-item">A. P(AB)=P(A)P(B)</label>
        <label class="el-radio problem-options__radio option-item">B. AB=∅</label>
        <div class="problem-footer"><button class="rain-text-btn">已提交</button></div>
      </div>`;
    expect(yuketangPlatform.pageKind(win, doc)).toBe('task');
    expect(yuketangPlatform.classifyPage(win, doc)).toBe('player_v2');
    const result = await yuketangPlatform.solveCurrentPage!({ doc, win, task: null });
    expect(result.outcome).toBe('already_done');
  });

  it('classifies zhidao catalog, homework and exam pages', () => {
    const catalog = createWindow(
      '<div class="child-info hasvideo"><span class="child-name">1.1 视频</span></div>',
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    expect(zhidaoPlatform.pageKind(catalog.win, catalog.doc)).toBe('catalog');

    const video = createWindow(
      '<video src="https://cdn.example.com/a.mp4"></video>',
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    expect(zhidaoPlatform.pageKind(video.win, video.doc)).toBe('task');

    const homework = createWindow(
      '<div class="subject_node"><div class="question-topic">题干</div></div>',
      'https://www.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework',
    );
    expect(zhidaoPlatform.pageKind(homework.win, homework.doc)).toBe('task');

    const hike = createWindow(
      '<div class="q_main"><div class="question-item"><div class="question-topic">题干</div></div></div>',
      'https://hike.zhihuishu.com/stu/answer-homework',
    );
    expect(zhidaoPlatform.pageKind(hike.win, hike.doc)).toBe('task');
  });
});

describe('目录扫描校准（真实结构 fixture）', () => {
  it('scans yuketang v2 logs-list entries by tag/status/title without anchors', async () => {
    const { win, doc } = createWindow(
      `<div class="logs-list">
         <div class="content-box"><section><h2>第一章 线性代数</h2><div class="type">章节</div></section></div>
         <div class="content-box"><section>
           <h2>1.0 课堂签到</h2>
           <div class="tag"><svg><use xlink:href="#icon-ketang"></use></svg></div>
           <div class="statistics-box"><span class="aside">已签到</span></div>
         </section></div>
         <div class="content-box"><section>
           <h2>1.1 视频：三次握手</h2>
           <div class="tag"><svg><use xlink:href="#icon-shipin"></use></svg><span>视频</span></div>
           <div class="statistics-box"><span class="aside">已完成</span></div>
         </section></div>
         <div class="content-box"><section>
           <h2>1.2 视频：滑动窗口</h2>
           <div class="tag"><svg><use xlink:href="#icon-shipin"></use></svg><span>视频</span></div>
           <div class="statistics-box"><span class="aside">3/5</span></div>
         </section></div>
         <div class="content-box"><section>
           <h2>1.3 课件：TCP 讲义</h2>
           <div class="tag"><svg><use xlink:href="#icon-kejian"></use></svg><span>课件</span></div>
           <div class="statistics-box"><span class="aside">未开始</span></div>
         </section></div>
         <div class="content-box"><section>
           <h2>1.4 作业：第一章练习</h2>
           <div class="tag"><svg><use xlink:href="#icon-zuoye"></use></svg><span>作业</span></div>
           <div class="statistics-box"><span class="aside">0/2</span></div>
         </section></div>
         <div class="content-box"><section>
           <h2>1.5 期末考试</h2>
           <div class="tag"><svg><use xlink:href="#icon-kaoshi"></use></svg><span>考试</span></div>
           <div class="statistics-box"><span class="aside">未开始</span></div>
         </section></div>
         <div class="content-box"><section>
           <h2>1.6 讨论：你问我答</h2>
           <div class="tag"><svg><use xlink:href="#icon-taolun"></use></svg><span>讨论</span></div>
           <div class="statistics-box"><span class="aside">未发言</span></div>
         </section></div>
       </div>`,
      'https://www.yuketang.cn/v2/web/studentLog/123456',
    );
    const tasks = await yuketangPlatform.scanTasks({ doc, win });
    expect(tasks).toHaveLength(6);
    expect(tasks.map((task) => task.l1_title)).toEqual([
      '1.1 视频：三次握手',
      '1.2 视频：滑动窗口',
      '1.3 课件：TCP 讲义',
      '1.4 作业：第一章练习',
      '1.5 期末考试',
      '1.6 讨论：你问我答',
    ]);
    expect(tasks[0]).toMatchObject({ status: 'done', task_kind: 'video', platform: 'yuketang' });
    expect(tasks[1]).toMatchObject({ status: 'doing', task_kind: 'video', status_text: '3/5' });
    expect(tasks[2]).toMatchObject({ status: 'todo', task_kind: 'document' });
    expect(tasks[3]).toMatchObject({ status: 'todo', task_kind: 'quiz' });
    // 考试和讨论不被当成可自动完成的任务
    expect(tasks[4].task_kind).toBe('unknown');
    expect(tasks[5].task_kind).toBe('unknown');
    // 无 href 的目录项也生成稳定 id / _element，url 为空
    for (const task of tasks) {
      expect(task.url).toBe('');
      expect(task.id).toMatch(/^yuketang-/);
      expect(task._element).toBeInstanceOf(win.Element);
    }
    expect(new Set(tasks.map((task) => task.id)).size).toBe(6);
  });

  it('dedupes nested click-only containers and keeps innermost activity items', async () => {
    const { win, doc } = createWindow(
      `<div class="logs-list">
         <div class="content-box"><section>
           <h2>批量作业区</h2>
           <div class="tag"><svg><use xlink:href="#icon-piliang"></use></svg></div>
           <div class="leaf_list__wrap">
             <div class="activity__wrap">
               <h2>子项A 视频</h2>
               <div class="statistics-box"><span class="aside">未开始</span></div>
             </div>
             <div class="activity__wrap">
               <h2>子项B 视频</h2>
               <div class="statistics-box"><span class="aside">已完成</span></div>
             </div>
           </div>
         </section></div>
       </div>`,
      'https://www.yuketang.cn/v2/web/studentLog/123456',
    );
    const tasks = await yuketangPlatform.scanTasks({ doc, win });
    expect(tasks.map((task) => task.l1_title)).toEqual(['子项A 视频', '子项B 视频']);
    expect(tasks[0].status).toBe('todo');
    expect(tasks[1].status).toBe('done');
  });

  it('opens click-only yuketang task through its stored element', async () => {
    const { win, doc } = createWindow(
      `<div class="logs-list"><div class="content-box"><section>
         <h2>1.1 视频</h2>
         <div class="tag"><svg><use xlink:href="#icon-shipin"></use></svg></div>
         <div class="statistics-box"><span class="aside">未开始</span></div>
       </section></div></div>`,
      'https://www.yuketang.cn/v2/web/studentLog/123456',
    );
    const tasks = await yuketangPlatform.scanTasks({ doc, win });
    let clicked = false;
    (tasks[0]._element as Element).addEventListener('click', () => {
      clicked = true;
    });
    const opened = await yuketangPlatform.openTask(tasks[0], {
      win,
      doc,
      navigate: () => {},
    });
    expect(opened).toBe('opened');
    expect(clicked).toBe(true);
  });

  it('re-locates a click-only task after the persisted element is lost', async () => {
    const html = `<div class="logs-list"><div class="content-box"><section>
         <h2>1.1 视频</h2>
         <div class="tag"><svg><use xlink:href="#icon-shipin"></use></svg></div>
         <div class="statistics-box"><span class="aside">未开始</span></div>
       </section></div></div>`;
    const url = 'https://www.yuketang.cn/v2/web/studentLog/123456';
    const first = createWindow(html, url);
    const tasks = await yuketangPlatform.scanTasks({ doc: first.doc, win: first.win });
    // 模拟跨页/刷新后会话里的 _element 丢失
    const persisted = { ...tasks[0], _element: null };

    const second = createWindow(html, url);
    let clicked = false;
    second.doc.querySelectorAll('section, .content-box').forEach((node) => {
      node.addEventListener('click', () => {
        clicked = true;
      });
    });
    const opened = await yuketangPlatform.openTask(persisted, {
      win: second.win,
      doc: second.doc,
      navigate: () => {},
    });
    expect(opened).toBe('opened');
    expect(clicked).toBe(true);
  });

  it('scans zhidao wisdom, hike, legacy and card layouts', async () => {
    const wisdom = createWindow(
      `<div class="child-info hasvideo">
         <span class="child-name">1.1 智慧树视频</span>
         <span class="child-check"></span>
       </div>
       <div class="child-info hasvideo">
         <span class="child-name">1.2 智慧树视频</span>
         <div role="progressbar" aria-valuenow="60"></div>
       </div>
       <div class="child-info hasvideo">
         <span class="child-name">1.3 智慧树视频</span>
         <div role="progressbar" aria-valuenow="0"></div>
       </div>`,
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    const wisdomTasks = await zhidaoPlatform.scanTasks({ win: wisdom.win, doc: wisdom.doc });
    expect(wisdomTasks.map((task) => task.l1_title)).toEqual([
      '1.1 智慧树视频',
      '1.2 智慧树视频',
      '1.3 智慧树视频',
    ]);
    expect(wisdomTasks[0]).toMatchObject({ status: 'done', task_kind: 'video' });
    expect(wisdomTasks[1]).toMatchObject({ status: 'doing', task_kind: 'video' });
    expect(wisdomTasks[2]).toMatchObject({ status: 'todo', task_kind: 'video' });

    const hike = createWindow(
      `<div class="file-item">
         <span title="2.1 翻转课视频">2.1 翻转课视频</span>
         <i class="icon-finish"></i>
         <span class="rate">100%</span>
       </div>
       <div class="file-item">
         <span title="2.2 翻转课视频">2.2 翻转课视频</span>
         <span class="rate">40%</span>
       </div>`,
      'https://hike.zhihuishu.com/aidedteaching/lessonList',
    );
    const hikeTasks = await zhidaoPlatform.scanTasks({ win: hike.win, doc: hike.doc });
    expect(hikeTasks.map((task) => task.l1_title)).toEqual(['2.1 翻转课视频', '2.2 翻转课视频']);
    expect(hikeTasks[0].status).toBe('done');
    expect(hikeTasks[1].status).toBe('doing');

    const legacy = createWindow(
      `<div class="clearfix video">
         <span id="lessonOrder">3.1 旧版视频</span>
         <i class="time_icofinish"></i>
         <span class="progress-num">100%</span>
       </div>
       <div class="clearfix video">
         <span id="lessonOrder">3.2 旧版视频</span>
         <span class="progress-num">20%</span>
       </div>`,
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    const legacyTasks = await zhidaoPlatform.scanTasks({ win: legacy.win, doc: legacy.doc });
    expect(legacyTasks.map((task) => task.l1_title)).toEqual(['3.1 旧版视频', '3.2 旧版视频']);
    expect(legacyTasks[0].status).toBe('done');
    expect(legacyTasks[1].status).toBe('doing');

    const cards = createWindow(
      `<div class="card-container">
         <div class="video-title">4.1 卡片视频</div>
         <span class="finished-icon"></span>
       </div>
       <div class="card-container">
         <div class="video-title">4.2 卡片课件</div>
       </div>`,
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    const cardTasks = await zhidaoPlatform.scanTasks({ win: cards.win, doc: cards.doc });
    expect(cardTasks.map((task) => task.l1_title)).toEqual(['4.1 卡片视频', '4.2 卡片课件']);
    expect(cardTasks[0].status).toBe('done');
  });

  it('keeps navigation/settings links out of the scan', async () => {
    const html = `
      <div class="lesson-item"><a href="/course/1">第一课 视频</a></div>
      <div class="lesson-item"><a href="/settings">个人中心</a></div>
      <a href="/help">帮助</a>
      <div class="lesson-item"><a href="https://example.com/video/1">站外视频</a></div>
    `;
    const ykt = createWindow(html, 'https://www.yuketang.cn/web/course-list');
    const yktTasks = await yuketangPlatform.scanTasks({ doc: ykt.doc, win: ykt.win });
    expect(yktTasks.map((task) => task.l1_title)).toEqual(['第一课 视频']);

    const zd = createWindow(html, 'https://hike.zhihuishu.com/aidedteaching/lessonList');
    const zdTasks = await zhidaoPlatform.scanTasks({ doc: zd.doc, win: zd.win });
    expect(zdTasks.map((task) => task.l1_title)).toEqual(['第一课 视频']);
  });
});

function fakePlatform(login: PlatformLoginState): PlatformAdapter {
  return {
    id: 'yuketang',
    displayName: '雨课堂',
    hosts: ['yuketang.cn'],
    capabilities: {
      scan: true,
      study: true,
      solve: true,
      loginState: true,
      supportedTaskKinds: ['video', 'quiz'],
    },
    classifyPage: () => 'player_v2',
    pageKind: () => 'catalog',
    readLoginState: () => login,
    scanTasks: async () => [],
    openTask: async () => 'opened',
    solveCurrentPage: async () => ({ outcome: 'done' }),
  };
}

describe('AppRunner 多账号快照与切换', () => {
  beforeEach(() => {
    resetGmMemoryForTest();
    setGmAdapterForTest(null);
  });
  afterEach(() => {
    setGmAdapterForTest(null);
    resetGmMemoryForTest();
  });

  it('exposes cached accounts and switches active account without touching cookies', () => {
    const { win, doc } = createWindow('', 'https://www.yuketang.cn/web/course-list');
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '张三',
      source: 'live',
      updatedAt: 100,
    });
    rememberPlatformLogin('yuketang', {
      loggedIn: true,
      accountLabel: '李四',
      source: 'live',
      updatedAt: 200,
    });
    const live: PlatformLoginState = {
      loggedIn: true,
      accountLabel: '张三',
      source: 'live',
      updatedAt: 300,
    };
    const runner = new AppRunner({
      win,
      doc,
      config: { ...DEFAULT_CONFIG },
      platform: fakePlatform(live),
    });
    const first = runner.snapshot();
    expect(first.platformAccounts?.map((record) => record.accountLabel)).toEqual(['李四', '张三']);
    expect(first.activePlatformAccountId).toBe(derivePlatformAccountId('yuketang', '李四'));
    expect(first.platformLogin?.accountLabel).toBe('李四');
    expect(first.platformLogin?.source).toBe('cached');

    const zhangId = derivePlatformAccountId('yuketang', '张三');
    expect(runner.switchPlatformAccount(zhangId).ok).toBe(true);
    const second = runner.snapshot();
    expect(second.activePlatformAccountId).toBe(zhangId);
    expect(second.platformLogin?.accountLabel).toBe('张三');
    expect(second.platformLogin?.source).toBe('live');

    // 不传 id 时循环到下一个账号
    expect(runner.switchPlatformAccount().ok).toBe(true);
    expect(runner.snapshot().platformLogin?.accountLabel).toBe('李四');

    expect(runner.switchPlatformAccount('missing').ok).toBe(false);
    runner.dispose();
  });

  it('reports clear errors when there are no switchable accounts or no platform', () => {
    const { win, doc } = createWindow('', 'https://www.yuketang.cn/web/course-list');
    const runner = new AppRunner({
      win,
      doc,
      config: { ...DEFAULT_CONFIG },
      platform: fakePlatform({
        loggedIn: true,
        accountLabel: '张三',
        source: 'live',
        updatedAt: 300,
      }),
    });
    const result = runner.switchPlatformAccount();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('暂无可切换');
    runner.dispose();

    const plain = new AppRunner({ win, doc, config: { ...DEFAULT_CONFIG } });
    expect(plain.switchPlatformAccount().ok).toBe(false);
    expect(plain.switchPlatformAccount().error).toContain('不是多平台');
    plain.dispose();
  });
});

describe('知到 AI 智慧课程（新形态课程）学习页', () => {
  const AI_COURSE_URL =
    'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/11111111/22222222/271723?mapUid=3333333333333333';

  function createAiCourseWindow(catalog: string) {
    return createWindow(
      `<video src="https://wsvideo.example.com/a.mp4"></video>${catalog}`,
      AI_COURSE_URL,
    );
  }

  const leaf = (title: string, inner: string) => `
    <div class="section-item-collapse-info">
      <div class="section-item-collapse-title"><div class="title-text">${title}</div></div>
      ${inner}
    </div>`;

  it('hybrid page: the catalog tree beats the co-located video player', () => {
    const { win, doc } = createAiCourseWindow(leaf('Language Points', ''));
    expect(zhidaoPlatform.pageKind(win, doc)).toBe('catalog');
    expect(zhidaoPlatform.classifyPage(win, doc)).toBe('ucloud_directory');
  });

  it('scans leaves across collapsed units with clean titles, unit labels and statuses', async () => {
    const { win, doc } = createAiCourseWindow(`
      <div class="el-collapse">
        <div class="el-collapse-item">
          <button class="el-collapse-item__header"><div class="item-content"><div class="theme-name">知识模块Unit 1 Stepping Out</div></div></button>
          <div class="el-collapse-item__wrap"><div class="el-collapse-item__content">
            <div class="el-collapse-item collapse-item-sub">
              <button class="el-collapse-item__header"><div class="item-content"><div class="sub-theme-name">知识单元：Warming up</div></div></button>
              <div class="el-collapse-item__wrap"><div class="el-collapse-item__content">
                ${leaf('Language Points', '<div class="collapse-info-progress"><div class="progress-text">必学 <span>2</span>/4</div></div>')}
                ${leaf('Blind Dates', '')}
              </div></div>
            </div>
            <div class="el-collapse-item collapse-item-sub" style="display: none">
              <button class="el-collapse-item__header"><div class="item-content"><div class="sub-theme-name">知识单元：Critical Thinking</div></div></button>
              <div class="el-collapse-item__wrap"><div class="el-collapse-item__content">
                ${leaf('Language Points', '<div class="collapse-info-progress"><div class="checked-img"><img src="https://cdn.example.com/check.png"></div></div>')}
              </div></div>
            </div>
          </div></div>
        </div>
      </div>`);
    const tasks = await zhidaoPlatform.scanTasks({ doc, win });
    expect(tasks).toHaveLength(3);

    // 同名叶子分布在不同单元：按「标题@单元」去重，两条都保留
    const warming = tasks.find(
      (task) => task.l1_title === 'Language Points' && String(task.unit_label).includes('Warming up'),
    )!;
    expect(warming.status).toBe('doing');
    expect(warming.status_text).toContain('2/4');

    // 无任何进度标记的裸叶子（真实页面上是 `<!---->` 占位）不被「单元标题容器」过滤掉
    const blind = tasks.find((task) => task.l1_title === 'Blind Dates')!;
    expect(String(blind.unit_label)).toContain('Warming up');
    expect(blind.status).toBe('unknown');

    // 折叠单元里的叶子：标题/单元归属干净（不粘连进度文本），隐藏完成勾仍算已完成
    const critical = tasks.find((task) => String(task.unit_label).includes('Critical Thinking'))!;
    expect(critical.l1_title).toBe('Language Points');
    expect(critical.status).toBe('done');
    expect(critical.status_text).toBe('已完成');
  });

  it('expands collapsed units before scanning so lazy-mounted leaves become reachable', async () => {
    const { win, doc } = createAiCourseWindow(`
      <div class="el-collapse">
        <div class="el-collapse-item is-active">
          <button class="el-collapse-item__header is-active"><div class="item-content"><div class="sub-theme-name">知识单元：Warming up</div></div></button>
          <div class="el-collapse-item__wrap"><div class="el-collapse-item__content">
            ${leaf('Language Points', '<div class="collapse-info-progress"><div class="progress-text">必学 <span>1</span>/1</div></div>')}
          </div></div>
        </div>
        <div class="el-collapse-item">
          <button class="el-collapse-item__header"><div class="item-content"><div class="sub-theme-name">知识单元：Critical Thinking</div></div></button>
          <div class="el-collapse-item__wrap" style="display: none"><div class="el-collapse-item__content">
            ${leaf('Love Poems', '<div class="collapse-info-progress"><div class="progress-text">必学 <span>0</span>/2</div></div>')}
          </div></div>
        </div>
      </div>`);
    // jsdom 没有 Vue：展开点击不会真的挂载内容，用折叠头上的点击计数证明展开逻辑执行
    const collapsedHeader = doc.querySelectorAll('.el-collapse-item__header')[1] as HTMLElement;
    let collapsedClicks = 0;
    collapsedHeader.addEventListener('click', () => {
      collapsedClicks += 1;
    });
    const tasks = await zhidaoPlatform.scanTasks({ doc, win });
    expect(collapsedClicks).toBeGreaterThan(0);
    expect(tasks.map((task) => task.l1_title)).toEqual(['Language Points', 'Love Poems']);
  });
});
