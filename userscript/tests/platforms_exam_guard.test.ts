/**
 * 考试页硬拦截测试（rc.4）：直接进入考试页时绝不按普通 quiz 自动作答/提交。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

import { isExamPage } from '../src/platforms/examGuard';
import { solveQuizPage } from '../src/platforms/quizSolver';
import { yuketangPlatform } from '../src/platforms/yuketang';
import { zhidaoPlatform } from '../src/platforms/zhidao';

function createWindow(html: string, url = 'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1') {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

const HOMEWORK_HTML = `
  <div class="subject_node">
    <div class="question-topic">1. 下列哪个是传输层协议？</div>
    <div class="subject_type">单选题</div>
    <label class="nodeLab">A. TCP</label>
    <label class="nodeLab">B. IP</label>
  </div>
`;

describe('isExamPage', () => {
  it('detects exam URLs for zhidao and yuketang', () => {
    expect(isExamPage(null, { location: { href: 'https://hike.zhihuishu.com/stu-exam/answer-exam?examId=1' } } as any)).toBe(true);
    expect(isExamPage(null, { location: { href: 'https://www.yuketang.cn/kaoshi/123' } } as any)).toBe(true);
    expect(isExamPage(null, { location: { href: 'https://www.yuketang.cn/web/exam/1' } } as any)).toBe(true);
    expect(isExamPage(null, { location: { href: 'https://www.yuketang.cn/web/quiz/1' } } as any)).toBe(false);
    // example 不能被误判为 exam
    expect(isExamPage(null, { location: { href: 'https://www.yuketang.cn/web/example/1' } } as any)).toBe(false);
  });

  it('detects exam-specific DOM markers but not example classes', () => {
    const exam = createWindow('<div class="exam-paper"><div class="subject_node"></div></div>');
    expect(isExamPage(exam.doc, exam.win)).toBe(true);

    const dataExam = createWindow('<div data-exam-id="42"><div class="subject_node"></div></div>');
    expect(isExamPage(dataExam.doc, dataExam.win)).toBe(true);

    const example = createWindow('<div class="example-box"><div class="subject_node"></div></div>');
    expect(isExamPage(example.doc, example.win)).toBe(false);
  });

  it('detects exam text signals (交卷 / 答题卡 + 考试/剩余时间)', () => {
    const handIn = createWindow(
      '<div class="subject_node">题目</div><div>考试</div><button>交卷</button>',
    );
    expect(isExamPage(handIn.doc, handIn.win)).toBe(true);

    // 普通练习也可能有「交卷」按钮：没有考试/剩余时间/答题卡上下文时不判考试页
    const handInOnly = createWindow('<div class="subject_node">题目</div><button>交卷</button>');
    expect(isExamPage(handInOnly.doc, handInOnly.win)).toBe(false);

    const card = createWindow(
      '<div class="subject_node">题目</div><div>答题卡</div><div>剩余时间 30:00</div><div>期末考试</div>',
    );
    expect(isExamPage(card.doc, card.win)).toBe(true);

    const normal = createWindow('<div class="subject_node">题目</div><button>提交</button>');
    expect(isExamPage(normal.doc, normal.win)).toBe(false);
  });
});

describe('solveQuizPage exam hard block', () => {
  it('does not block a normal quiz page that only has a 交卷 button', async () => {
    const { win, doc } = createWindow(`${HOMEWORK_HTML}<button>交卷</button>`);
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '未适配',
    });
    expect(result.outcome).toBe('skipped_no_ai');
  });

  it('skips an exam URL before parsing, without calling AI or clicking submit', async () => {
    const { win, doc } = createWindow(
      `${HOMEWORK_HTML}<button class="submit-btn">提交</button>`,
      'https://hike.zhihuishu.com/stu-exam/answer-exam?examId=1',
    );
    const askAi = vi.fn(async () => '{}');
    const submit = doc.querySelector('.submit-btn') as HTMLElement;
    const clicked = vi.fn();
    submit.addEventListener('click', clicked);

    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '未适配',
      askAi,
    });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('考试');
    expect(askAi).not.toHaveBeenCalled();
    expect(clicked).not.toHaveBeenCalled();
  });

  it('skips an exam DOM marker on a normal-looking URL', async () => {
    const { win, doc } = createWindow(
      `<div class="exam-paper">${HOMEWORK_HTML}</div><button>提交</button>`,
    );
    const askAi = vi.fn(async () => '{}');
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'yuketang',
      platformName: '雨课堂',
      quizReason: '未适配',
      askAi,
    });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('考试');
    expect(askAi).not.toHaveBeenCalled();
  });

  it('still routes a normal quiz page to the solver (no false exam block)', async () => {
    const { win, doc } = createWindow(`<div class="example-box">${HOMEWORK_HTML}</div>`);
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '未适配',
    });
    // 没有 askAi 时返回 skipped_no_ai；若被误判为考试则会返回 skipped_unsupported
    expect(result.outcome).toBe('skipped_no_ai');
  });
});

describe('platform adapter exam hard block', () => {
  it('yuketang adapter refuses exam pages', async () => {
    const { win, doc } = createWindow(
      `<div class="container-problem">${HOMEWORK_HTML}</div>`,
      'https://www.yuketang.cn/web/exam/1',
    );
    const result = await yuketangPlatform.solveCurrentPage!({ doc, win, task: null });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('考试');
  });

  it('zhidao adapter refuses exam pages', async () => {
    const { win, doc } = createWindow(
      HOMEWORK_HTML,
      'https://hike.zhihuishu.com/stu-exam/answer-exam?examId=1',
    );
    const result = await zhidaoPlatform.solveCurrentPage!({ doc, win, task: null });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('考试');
  });
});

describe('examloop guard upgrades', () => {
  it('detects .question-area-content as a strong exam DOM marker (neutral URL)', () => {
    const { win, doc } = createWindow(
      '<div class="question-area-content flex-1"><div class="mb-[32px]"><div><p>题目</p></div></div></div>',
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    expect(isExamPage(doc, win)).toBe(true);
  });

  it('detects answer-card tiles inside .grid.grid-cols-7', () => {
    const { win, doc } = createWindow(
      '<div class="grid grid-cols-7 gap-[24px]"><button class="size-[44px] bg-mainBg text-white">1</button></div>',
    );
    expect(isExamPage(doc, win)).toBe(true);
  });

  it('a bare size-[44px] button outside the grid does not trigger', () => {
    const { win, doc } = createWindow('<button class="size-[44px]">好的</button>');
    expect(isExamPage(doc, win)).toBe(false);
  });

  it('strips inline scripts before text signals (jsdom has no innerText)', () => {
    const { win, doc } = createWindow(
      `<div class="subject_node">题目</div>
       <script>var i18n = { submit: '提交试卷', handIn: '交卷', title: '期末考试', time: '剩余时间', card: '答题卡' };</script>`,
    );
    expect(isExamPage(doc, win)).toBe(false);
  });

  it('still detects visible 提交试卷 text alongside a script', () => {
    const { win, doc } = createWindow(
      `<button>提交试卷</button><script>var a = 1;</script>`,
    );
    expect(isExamPage(doc, win)).toBe(true);
  });
});
