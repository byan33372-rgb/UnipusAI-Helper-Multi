/**
 * 学习通（chaoxing）只读适配层测试：页面识别、登录态、iframe 章节扫描、练习读取。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

import { detectPlatform } from '../src/platforms/registry';
import { chaoxingPlatform } from '../src/platforms/chaoxing';

function createWindow(html: string, url: string) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

function createExerciseWindow(html: string, url = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1') {
  const { win, doc } = createWindow('<iframe id="outer"></iframe>', url);
  const outer = doc.querySelector('iframe') as HTMLIFrameElement;
  const outerDoc = outer.contentDocument!;
  outerDoc.body.innerHTML = '<iframe id="inner"></iframe>';
  const inner = outerDoc.querySelector('iframe') as HTMLIFrameElement;
  const innerDoc = inner.contentDocument!;
  innerDoc.body.innerHTML = '<iframe id="frame_content"></iframe>';
  const content = innerDoc.querySelector('iframe') as HTMLIFrameElement;
  const contentDoc = content.contentDocument!;
  contentDoc.body.innerHTML = html;
  return { win, doc, contentDoc };
}

describe('chaoxing registry', () => {
  it('detects chaoxing hosts', () => {
    expect(detectPlatform('https://mooc1.chaoxing.com/mycourse/studentstudy')?.id).toBe('chaoxing');
    expect(detectPlatform('https://i.mooc.chaoxing.com/space/index')?.id).toBe('chaoxing');
    expect(detectPlatform('https://passport2.chaoxing.com/login')?.id).toBe('chaoxing');
  });
});

describe('chaoxing page mapping', () => {
  it('maps login / catalog / task pages', () => {
    const login = createWindow(
      '<form><input id="username"><input type="password"></form>',
      'https://passport2.chaoxing.com/login?newversion=true',
    );
    expect(chaoxingPlatform.pageKind(login.win, login.doc)).toBe('login');
    expect(chaoxingPlatform.classifyPage(login.win, login.doc)).toBe('sso');

    const catalog = createWindow('', 'https://i.mooc.chaoxing.com/space/index?t=1');
    expect(chaoxingPlatform.pageKind(catalog.win, catalog.doc)).toBe('catalog');
    expect(chaoxingPlatform.classifyPage(catalog.win, catalog.doc)).toBe('ucloud_directory');

    const course = createWindow('', 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=1');
    expect(chaoxingPlatform.pageKind(course.win, course.doc)).toBe('catalog');

    const task = createWindow('', 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1');
    expect(chaoxingPlatform.pageKind(task.win, task.doc)).toBe('task');
    expect(chaoxingPlatform.classifyPage(task.win, task.doc)).toBe('player_v2');

    const work = createWindow('', 'https://mooc1.chaoxing.com/mooc-ans/work/selectWorkQuestionYiPiYue?workId=1');
    expect(chaoxingPlatform.pageKind(work.win, work.doc)).toBe('task');
  });
});

describe('chaoxing login state', () => {
  it('uses chaoxing cookies and visible user name', () => {
    const { win, doc } = createWindow(
      '<div class="userinfo">测试同学</div>',
      'https://i.mooc.chaoxing.com/space/index?t=1',
    );
    win.document.cookie = '_uid=123; UID=abc; fid=1; uf=2; cx_p_token=x; xxtenc=y';
    const state = chaoxingPlatform.readLoginState(win, doc);
    expect(state.loggedIn).toBe(true);
    expect(state.accountLabel).toBe('测试同学');
  });
});

describe('chaoxing catalog scan', () => {
  it('reads chapter items inside the course iframe', async () => {
    const { win, doc } = createWindow(
      '<iframe id="frame_content-zj"></iframe>',
      'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=1',
    );
    const frame = doc.querySelector('iframe') as HTMLIFrameElement;
    const frameDoc = frame.contentDocument!;
    frameDoc.body.innerHTML = `
      <div class="chapter_item">
        <div class="catalog_title" role="link">
          <div class="catalog_name"><a class="clicktitle"><span class="catalog_sbar">1.4</span> 导论练习</a></div>
          <div class="catalog_state icon_yiwanc">已完成</div>
        </div>
      </div>
      <div class="chapter_item">
        <div class="catalog_title" role="link">
          <div class="catalog_name"><a class="clicktitle"><span class="catalog_sbar">1.1</span> 习近平七年知青岁月</a></div>
          <div class="catalog_state">未完成</div>
        </div>
      </div>
      <div class="chapter_item">
        <div class="catalog_title" role="link">
          <div class="catalog_name"><a class="clicktitle"><span class="catalog_sbar">1</span> 导论</a></div>
        </div>
      </div>`;
    expect(chaoxingPlatform.pageKind(win, doc)).toBe('catalog');
    const tasks = await chaoxingPlatform.scanTasks({ doc, win });
    expect(tasks).toHaveLength(2);
    const exercise = tasks.find((task) => task.l1_title === '导论练习')!;
    expect(exercise.status).toBe('done');
    expect(exercise.task_kind).toBe('quiz');
    const video = tasks.find((task) => task.l1_title === '习近平七年知青岁月')!;
    expect(video.status).toBe('todo');
  });

  it('opens a click-only chapter item by clicking its title', async () => {
    const { win, doc } = createWindow(
      '<iframe id="frame_content-zj"></iframe>',
      'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=1',
    );
    const frame = doc.querySelector('iframe') as HTMLIFrameElement;
    const frameDoc = frame.contentDocument!;
    frameDoc.body.innerHTML = `
      <div class="chapter_item">
        <div class="catalog_title" role="link">
          <div class="catalog_name"><a class="clicktitle"><span class="catalog_sbar">1.4</span> 导论练习</a></div>
          <div class="catalog_state">已完成</div>
        </div>
      </div>`;
    const tasks = await chaoxingPlatform.scanTasks({ doc, win });
    let clicked = false;
    frameDoc.querySelector('a.clicktitle')!.addEventListener('click', () => {
      clicked = true;
    });
    const opened = await chaoxingPlatform.openTask({ ...tasks[0], _element: null }, {
      win,
      doc,
      navigate: () => {},
    });
    expect(opened).toBe('opened');
    expect(clicked).toBe(true);
  });
});

describe('chaoxing exercise read', () => {
  it('reads question counts/types and marks a submitted paper as already_done', async () => {
    const { win, doc } = createExerciseWindow(`
      <div class="CeYan">
        <h3>导论练习</h3>
        <div>题量: 2</div>
        <div>本次成绩100分</div>
        <div class="TiMu newTiMu ans-cc singleQuesId" id="question1">
          <div class="Zy_TItle clearfix">
            <i class="fl">1</i>
            <div class="qtContent"><span class="newZy_TItle">【单选题】</span>题干一</div>
          </div>
          <ul class="Zy_ulTop qtDetail">
            <li>A、选项A</li>
            <li>B、选项B</li>
          </ul>
          <div class="newAnswerBx">
            <div class="myAnswerBx"><div class="myAnswer"><span>我的答案：</span><div class="answerCon">A</div></div></div>
            <div class="correctAnswerBx"><div class="correctAnswer"><span>正确答案：</span><div class="answerCon">A</div></div></div>
          </div>
        </div>
        <div class="TiMu newTiMu ans-cc singleQuesId" id="question2">
          <div class="Zy_TItle clearfix"><div class="qtContent"><span class="newZy_TItle">【多选题】</span>题干二</div></div>
          <div class="newAnswerBx">
            <div class="myAnswerBx"><div class="myAnswer"><span>我的答案：</span><div class="answerCon">AB</div></div></div>
            <div class="correctAnswerBx"><div class="correctAnswer"><span>正确答案：</span><div class="answerCon">AB</div></div></div>
          </div>
        </div>
      </div>`);
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() };
    const result = await chaoxingPlatform.solveCurrentPage!({
      doc,
      win,
      logger: logger as any,
    });
    expect(result.outcome).toBe('already_done');
    expect(result.reason).toContain('已读取 2 题');
    expect(result.reason).toContain('单选 1 / 多选 1');
    expect(result.question_types).toEqual(['single_choice', 'multiple_choice']);
    expect(logger.info).toHaveBeenCalled();
  });

  it('returns skipped_unsupported for an unsubmitted exercise and does not click', async () => {
    const { win, doc } = createExerciseWindow(`
      <div class="CeYan">
        <h3>导论练习</h3>
        <div>题量: 1</div>
        <div class="TiMu" id="question1">
          <div class="Zy_TItle"><div class="qtContent"><span class="newZy_TItle">【单选题】</span>题干</div></div>
          <ul class="Zy_ulTop qtDetail"><li>A、甲</li><li>B、乙</li></ul>
        </div>
      </div>`);
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() };
    const result = await chaoxingPlatform.solveCurrentPage!({
      doc,
      win,
      logger: logger as any,
    });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('只读');
    expect(result.reason).toContain('已读取 1 题');
  });
});
