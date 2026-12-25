/**
 * 多平台自动答题 MVP 离线测试（选择 / 多选 / 判断 / 填空）：
 * 解析器、AI 返回归一、回填与提交、未适配题型与失败不伪造完成。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_CONFIG } from '../src/core/config';
import { resetGmMemoryForTest, setGmAdapterForTest } from '../src/core/gm';
import { AppRunner } from '../src/engine/runner';
import { yuketangPlatform } from '../src/platforms/yuketang';
import { zhidaoPlatform } from '../src/platforms/zhidao';
import {
  buildQuizPrompt,
  extractQuizJson,
  normalizeQuizAiPayload,
  solveQuizPage,
  type QuizSolverOptions,
} from '../src/platforms/quizSolver';
import {
  parseQuizPage,
  parseZhidaoDialog,
  resolveQuizDocument,
} from '../src/platforms/quizParser';

function createWindow(
  html: string,
  url = 'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

function makeDialogHtml(withPager = false): string {
  return `
    <div id="playTopic-dialog">
      <div class="topic-title">下列关于 TCP 三次握手的说法，正确的是（）</div>
      ${
        withPager
          ? `<div class="el-pager">
               <span class="number active">1</span>
               <span class="number">2</span>
             </div>`
          : ''
      }
      <div class="topic">
        <div class="radio">
          <ul>
            <li><span class="radio-dot"></span>三次握手可以防止已失效的连接请求突然传送到服务器</li>
            <li><span class="radio-dot"></span>三次握手的第二次握手由客户端发起</li>
            <li><span class="radio-dot"></span>三次握手的主要目的是加密传输数据</li>
            <li><span class="radio-dot"></span>三次握手完成后端口立即关闭</li>
          </ul>
        </div>
      </div>
      <div class="topic-actions">
        <button class="close-btn">关闭</button>
        <button class="btn">提交</button>
      </div>
    </div>
  `;
}

function wireDialogFixture(doc: Document, win: any): { submitted: () => boolean } {
  const dialog = doc.querySelector('#playTopic-dialog')!;
  let submitted = false;
  dialog.querySelectorAll('.topic .radio ul li').forEach((li) => {
    li.addEventListener('click', () => li.classList.add('picked'));
  });
  dialog.querySelector('.btn')?.addEventListener('click', () => {
    submitted = true;
    (dialog as HTMLElement).style.display = 'none';
  });
  // 分页：第 2 页替换标题和选项文本
  const page2 = {
    title: '以下关于 HTTP 与 HTTPS 的说法，错误的是（）',
    options: [
      'HTTPS 在 HTTP 基础上加入了 TLS/SSL 加密',
      'HTTPS 默认使用 443 端口',
      'HTTPS 的传输速度一定比 HTTP 慢一倍',
      'HTTPS 可以防止中间人篡改内容',
    ],
  };
  dialog.querySelectorAll('.el-pager .number').forEach((number, index) => {
    number.addEventListener('click', () => {
      dialog.querySelectorAll('.el-pager .number').forEach((n) => n.classList.remove('active'));
      number.classList.add('active');
      if (index === 1) {
        dialog.querySelector('.topic-title')!.textContent = page2.title;
        dialog.querySelectorAll('.topic .radio ul li').forEach((li, i) => {
          li.classList.remove('picked');
          const textNode = [...li.childNodes].find((node) => node.nodeType === 3);
          if (textNode) textNode.nodeValue = page2.options[i] ?? '';
        });
      }
    });
  });
  void win;
  return { submitted: () => submitted };
}

/** 模拟真实页面提交成功后的状态（按钮变「已提交」并禁用）。 */
function markSubmitSuccess(button: Element): void {
  const btn = button as HTMLButtonElement;
  btn.textContent = '已提交';
  btn.disabled = true;
}

describe('quiz parser · 知到课中弹题', () => {
  it('parses title, options, pager and single choice type', () => {
    const { win, doc } = createWindow(makeDialogHtml());
    const dialog = parseZhidaoDialog(doc, win);
    expect(dialog).not.toBeNull();
    expect(dialog!.title).toContain('TCP 三次握手');
    expect(dialog!.options.map((o) => o.letter)).toEqual(['A', 'B', 'C', 'D']);
    expect(dialog!.options[0].text).toContain('防止已失效的连接请求');
    expect(dialog!.type).toBe('single_choice');
    const paged = createWindow(makeDialogHtml(true));
    expect(paged.doc.querySelectorAll('.el-pager .number')).toHaveLength(2);
  });

  it('detects multiple choice via checkbox inputs and fill blank via textarea', () => {
    const multi = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">下列属于传输层协议的有（）</div>
         <div class="topic"><div class="checkbox"><ul>
           <li><label class="el-checkbox"><input type="checkbox" />TCP</label></li>
           <li><label class="el-checkbox"><input type="checkbox" />UDP</label></li>
           <li><label class="el-checkbox"><input type="checkbox" />HTTP</label></li>
         </ul></div></div>
         <button class="btn">提交</button>
       </div>`,
    );
    const multiQ = parseZhidaoDialog(multi.doc, multi.win)!;
    expect(multiQ.type).toBe('multiple_choice');
    expect(multiQ.options.map((o) => o.text)).toEqual(['TCP', 'UDP', 'HTTP']);

    const blank = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">TCP 建立连接需要____次握手</div>
         <div class="topic"><input type="text" placeholder="请输入答案" /></div>
         <button class="btn">提交</button>
       </div>`,
    );
    const blankQ = parseZhidaoDialog(blank.doc, blank.win)!;
    expect(blankQ.type).toBe('fill_blank');
    expect(blankQ.inputs).toHaveLength(1);
  });

  it('detects true/false from two opposing options and explicit subject_type', () => {
    const tf = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">三次握手一定需要四次</div>
         <div class="topic"><div class="radio"><ul>
           <li>对</li><li>错</li>
         </ul></div></div>
       </div>`,
    );
    expect(parseZhidaoDialog(tf.doc, tf.win)!.type).toBe('true_false');

    const qa = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">请简述 TCP 与 UDP 的区别</div>
         <div class="subject_type">简答题</div>
         <textarea></textarea>
       </div>`,
    );
    expect(parseZhidaoDialog(qa.doc, qa.win)!.type).toBe('unsupported');
  });
});

describe('quiz parser · 知到作业 / hike', () => {
  it('parses .subject_node homework with mixed question types', () => {
    const { win, doc } = createWindow(
      `<div class="subject_node">
         <div class="question-topic">1. 下列哪个是传输层协议？</div>
         <div class="subject_type">单选题</div>
         <label class="nodeLab">A. TCP</label>
         <label class="nodeLab">B. IP</label>
       </div>
       <div class="subject_node">
         <div class="question-topic">2. 下列属于应用层协议的有？</div>
         <div class="subject_type">多选题</div>
         <label class="label clearfix"><span class="nodeLab">A. HTTP</span></label>
         <label class="label clearfix"><span class="nodeLab">B. FTP</span></label>
         <label class="label clearfix"><span class="nodeLab">C. IP</span></label>
       </div>
       <div class="subject_node">
         <div class="question-topic">3. 题干</div>
         <div class="subject_type">填空题</div>
         <input type="text" />
       </div>`,
    );
    const parsed = parseQuizPage(doc, win);
    expect(parsed.scene).toBe('zhidao_homework');
    expect(parsed.questions).toHaveLength(3);
    expect(parsed.questions[0].type).toBe('single_choice');
    expect(parsed.questions[0].options.map((o) => o.text)).toEqual(['TCP', 'IP']);
    expect(parsed.questions[1].type).toBe('multiple_choice');
    expect(parsed.questions[1].options.map((o) => o.text)).toEqual(['HTTP', 'FTP', 'IP']);
    expect(parsed.questions[2].type).toBe('fill_blank');
    expect(parsed.questions[2].inputs).toHaveLength(1);
  });

  it('parses hike .q_main .question-item pages', () => {
    const { win, doc } = createWindow(
      `<div class="q_main">
         <div class="question-item">
           <div class="question-topic">判断：HTTP 是无状态协议</div>
           <label><input type="radio" name="q1" />对</label>
           <label><input type="radio" name="q1" />错</label>
         </div>
       </div>`,
      'https://hike.zhihuishu.com/stu/answer-homework',
    );
    const parsed = parseQuizPage(doc, win);
    expect(parsed.scene).toBe('zhidao_hike');
    expect(parsed.questions).toHaveLength(1);
    expect(parsed.questions[0].type).toBe('true_false');
    expect(parsed.questions[0].options.map((o) => o.text)).toEqual(['对', '错']);
  });
});

describe('quiz parser · 雨课堂作业（含 iframe）', () => {
  it('parses .container-problem with .item-type and .option-item', () => {
    const { win, doc } = createWindow(
      `<div class="problem-box">
         <div class="problems-aside"><div class="subject-item J_order">1</div></div>
         <div class="container-problem">
           <div class="item-type">单选题</div>
           <div class="question-content">下列哪个是 HTML 的根标签？</div>
           <ul class="list-unstyled-radio">
             <li class="option-item">html</li>
             <li class="option-item">body</li>
             <li class="option-item">head</li>
           </ul>
           <div class="problem-fixedbar"><button class="el-button">提交</button></div>
         </div>
       </div>`,
      'https://www.yuketang.cn/v2/web/iframe-exercise/1',
    );
    const parsed = parseQuizPage(doc, win);
    expect(parsed.scene).toBe('yuketang_exercise');
    expect(parsed.questions).toHaveLength(1);
    expect(parsed.questions[0].type).toBe('single_choice');
    expect(parsed.questions[0].title).toContain('HTML 的根标签');
    expect(parsed.questions[0].options.map((o) => o.text)).toEqual(['html', 'body', 'head']);
  });

  it('resolves questions inside a same-origin exercise iframe', () => {
    const { win, doc } = createWindow(
      `<iframe id="iframeExerciseId"></iframe>`,
      'https://www.yuketang.cn/v2/web/iframe-exercise/1',
    );
    const frame = doc.querySelector('iframe') as HTMLIFrameElement;
    const frameDoc = frame.contentDocument!;
    frameDoc.body.innerHTML = `
      <div class="container-problem">
        <div class="item-type">填空题</div>
        <div class="question-content">1 + 1 = ____</div>
        <input type="text" />
        <div class="problem-fixedbar"><button class="el-button">提交</button></div>
      </div>
    `;
    const resolved = resolveQuizDocument(doc, win);
    expect(resolved).toBe(frameDoc);
    const parsed = parseQuizPage(doc, win);
    expect(parsed.scene).toBe('yuketang_exercise');
    expect(parsed.questions).toHaveLength(1);
    expect(parsed.questions[0].type).toBe('fill_blank');
    expect(parsed.questions[0].inputs).toHaveLength(1);
  });

  it('parses multiple choice when .item-type says 多选题', () => {
    const { win, doc } = createWindow(
      `<div class="container-problem">
         <div class="item-type">多选题</div>
         <div class="question-content">选择所有偶数</div>
         <label class="el-checkbox"><input type="checkbox" />2</label>
         <label class="el-checkbox"><input type="checkbox" />3</label>
         <label class="el-checkbox"><input type="checkbox" />4</label>
         <div class="problem-fixedbar"><button class="el-button">提交</button></div>
       </div>`,
    );
    const parsed = parseQuizPage(doc, win);
    expect(parsed.questions[0].type).toBe('multiple_choice');
    expect(parsed.questions[0].options.map((o) => o.text)).toEqual(['2', '3', '4']);
  });
});

describe('quiz AI prompt & response normalization', () => {
  it('builds a JSON prompt containing question ids, types and letters', () => {
    const { win, doc } = createWindow(makeDialogHtml());
    const dialog = parseZhidaoDialog(doc, win)!;
    const prompt = buildQuizPrompt([dialog]);
    expect(prompt).toContain('single_choice');
    expect(prompt).toContain('"id":"q1"');
    expect(prompt).toContain('A. 三次握手可以防止');
    expect(prompt).toContain('JSON');
  });

  it('extracts JSON from code fences and surrounding prose', () => {
    expect(extractQuizJson('```json\n[{"id":"q1","answer":"A"}]\n```')).toEqual([
      { id: 'q1', answer: 'A' },
    ]);
    expect(extractQuizJson('答案如下：[{"id":"q1","answer":"B"}] 完毕')).toEqual([
      { id: 'q1', answer: 'B' },
    ]);
    expect(extractQuizJson('不是 JSON')).toBeUndefined();
  });

  it('normalizes object lists, positional arrays, maps and refuse replies', () => {
    const { win, doc } = createWindow(makeDialogHtml());
    const dialog = parseZhidaoDialog(doc, win)!;
    const q = [dialog];
    expect(normalizeQuizAiPayload([{ id: 'q1', answer: 'A' }], q).answers.get('q1')).toBe('A');
    expect(normalizeQuizAiPayload(['B'], q).answers.get('q1')).toBe('B');
    expect(normalizeQuizAiPayload({ q1: 'C' }, q).answers.get('q1')).toBe('C');
    expect(normalizeQuizAiPayload({ answers: [{ id: 'q1', answer: 'D' }] }, q).answers.get('q1')).toBe(
      'D',
    );
    expect(normalizeQuizAiPayload({ refuse: true }, q).refused).toBe(true);
    expect(normalizeQuizAiPayload({ type: 'refuse' }, q).refused).toBe(true);
    // 裸值数组长度与题目数不符时不按位置猜
    expect(normalizeQuizAiPayload(['A', 'B'], q).answers.size).toBe(0);
  });
});

describe('quiz solver · 知到弹题', () => {
  it('answers a single-choice dialog, clicks submit and returns done', async () => {
    const { win, doc } = createWindow(makeDialogHtml());
    const fixture = wireDialogFixture(doc, win);
    const askAi = vi.fn(async () => '[{"id":"q1","answer":"B"}]');
    const options: QuizSolverOptions = {
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '知到当前页面题型暂未适配',
      askAi,
    };
    const result = await solveQuizPage(options);
    expect(askAi).toHaveBeenCalledTimes(1);
    // 只有第 2 个选项被选中（单选不会把其它项也选中）
    const optionsEls = [...doc.querySelectorAll('.topic .radio ul li')];
    expect(optionsEls[1].classList.contains('picked')).toBe(true);
    expect(optionsEls[0].classList.contains('picked')).toBe(false);
    expect(fixture.submitted()).toBe(true);
    expect(result.outcome).toBe('done');
    expect(result.question_types).toEqual(['single_choice']);
  });

  it('handles multiple-choice checkbox selections and true/false negative answer', async () => {
    const multi = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">下列属于传输层协议的有（）</div>
         <div class="topic"><div class="checkbox"><ul>
           <li><label class="el-checkbox"><input type="checkbox" />TCP</label></li>
           <li><label class="el-checkbox"><input type="checkbox" />UDP</label></li>
           <li><label class="el-checkbox"><input type="checkbox" />HTTP</label></li>
         </ul></div></div>
         <button class="btn">提交</button>
       </div>`,
    );
    const checked: number[] = [];
    multi.doc.querySelectorAll('.el-checkbox input').forEach((input, index) => {
      input.addEventListener('click', () => {
        if ((input as HTMLInputElement).checked) checked.push(index);
      });
    });
    let multiSubmitted = false;
    const multiBtn = multi.doc.querySelector('.btn')!;
    multiBtn.addEventListener('click', () => {
      multiSubmitted = true;
      markSubmitSuccess(multiBtn);
    });
    const multiResult = await solveQuizPage({
      doc: multi.doc,
      win: multi.win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi: async () => '[{"id":"q1","answer":["A","C"]}]',
    });
    expect(checked).toEqual([0, 2]);
    expect(multiSubmitted).toBe(true);
    expect(multiResult.outcome).toBe('done');

    const tf = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">三次握手一定需要四次</div>
         <div class="topic"><div class="radio"><ul><li>对</li><li>错</li></ul></div></div>
         <button class="btn">提交</button>
       </div>`,
    );
    const picked: number[] = [];
    tf.doc.querySelectorAll('.topic .radio ul li').forEach((li, index) => {
      li.addEventListener('click', () => {
        li.classList.add('picked');
        picked.push(index);
      });
    });
    const tfBtn = tf.doc.querySelector('.btn')!;
    tfBtn.addEventListener('click', () => markSubmitSuccess(tfBtn));
    const tfResult = await solveQuizPage({
      doc: tf.doc,
      win: tf.win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi: async () => '[{"id":"q1","answer":"错"}]',
    });
    expect(picked).toEqual([1]);
    expect(tfResult.outcome).toBe('done');
  });

  it('fills a fill-blank dialog and respects maxlength', async () => {
    const { win, doc } = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">TCP 建立连接需要____次握手</div>
         <div class="topic"><input type="text" maxlength="2" /></div>
         <button class="btn">提交</button>
       </div>`,
    );
    let submitted = false;
    const fillBtn = doc.querySelector('.btn')!;
    fillBtn.addEventListener('click', () => {
      submitted = true;
      markSubmitSuccess(fillBtn);
    });
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi: async () => '[{"id":"q1","answer":["三次握手"]}]',
    });
    expect((doc.querySelector('input') as HTMLInputElement).value).toBe('三次');
    expect(submitted).toBe(true);
    expect(result.outcome).toBe('done');
  });

  it('answers all pages of a paginated dialog and submits once', async () => {
    const { win, doc } = createWindow(makeDialogHtml(true));
    const fixture = wireDialogFixture(doc, win);
    const prompts: string[] = [];
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi: async (prompt) => {
        prompts.push(prompt);
        return prompts.length === 1
          ? '[{"id":"q1","answer":"A"}]'
          : '[{"id":"q2","answer":"C"}]';
      },
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('HTTP 与 HTTPS');
    expect(doc.querySelectorAll('.el-pager .number')[1].classList.contains('active')).toBe(true);
    const optionsEls = [...doc.querySelectorAll('.topic .radio ul li')];
    expect(optionsEls[2].classList.contains('picked')).toBe(true);
    expect(fixture.submitted()).toBe(true);
    expect(result.outcome).toBe('done');
    expect(result.question_types).toEqual(['single_choice']);
  });

  it('does not claim completion without AI, on refuse, or invalid answers', async () => {
    const noAi = createWindow(makeDialogHtml());
    const noAiFixture = wireDialogFixture(noAi.doc, noAi.win);
    const skipped = await solveQuizPage({
      doc: noAi.doc,
      win: noAi.win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
    });
    expect(skipped.outcome).toBe('skipped_no_ai');
    expect(noAiFixture.submitted()).toBe(false);

    const refused = createWindow(makeDialogHtml());
    const refusedFixture = wireDialogFixture(refused.doc, refused.win);
    const refusedResult = await solveQuizPage({
      doc: refused.doc,
      win: refused.win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi: async () => '{"refuse":true}',
    });
    expect(refusedResult.outcome).toBe('error');
    expect(refusedResult.reason).toContain('拒答');
    expect(refusedFixture.submitted()).toBe(false);

    const bad = createWindow(makeDialogHtml());
    const badFixture = wireDialogFixture(bad.doc, bad.win);
    const badResult = await solveQuizPage({
      doc: bad.doc,
      win: bad.win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi: async () => '[{"id":"q1","answer":"Z"}]',
    });
    expect(badResult.outcome).toBe('error');
    expect(badResult.reason).toContain('未能填入');
    expect(badFixture.submitted()).toBe(false);
    expect(docPickedCount(bad.doc)).toBe(0);
  });

  it('returns skipped_unsupported when a dialog question is unsupported', async () => {
    const { win, doc } = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">请简述 TCP 与 UDP 的区别</div>
         <div class="subject_type">简答题</div>
         <textarea></textarea>
         <button class="btn">提交</button>
       </div>`,
    );
    let submitted = false;
    doc.querySelector('.btn')!.addEventListener('click', () => {
      submitted = true;
    });
    const askAi = vi.fn(async () => '[]');
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi,
    });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('未适配');
    expect(askAi).not.toHaveBeenCalled();
    expect(submitted).toBe(false);
  });
});

function docPickedCount(doc: Document): number {
  return doc.querySelectorAll('.picked, .is-checked, .selected').length;
}

describe('quiz solver · 知到作业与雨课堂练习', () => {
  it('answers zhidao homework questions and clicks submit', async () => {
    const { win, doc } = createWindow(
      `<div class="subject_node">
         <div class="question-topic">1. 下列哪个是传输层协议？</div>
         <div class="subject_type">单选题</div>
         <label class="nodeLab">A. TCP</label>
         <label class="nodeLab">B. IP</label>
       </div>
       <div class="subject_node">
         <div class="question-topic">2. 下列属于应用层协议的有？</div>
         <div class="subject_type">多选题</div>
         <label class="nodeLab">A. HTTP</label>
         <label class="nodeLab">B. FTP</label>
         <label class="nodeLab">C. IP</label>
       </div>
       <button id="submit">提交答案</button>`,
    );
    const clicked: string[] = [];
    doc.querySelectorAll('.nodeLab').forEach((label) => {
      label.addEventListener('click', () => {
        label.classList.add('active');
        clicked.push(label.textContent ?? '');
      });
    });
    let submitted = false;
    const hwSubmit = doc.querySelector('#submit')!;
    hwSubmit.addEventListener('click', () => {
      submitted = true;
      markSubmitSuccess(hwSubmit);
    });
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '暂未适配',
      askAi: async () =>
        JSON.stringify([
          { id: 'q1', answer: 'A' },
          { id: 'q2', answer: ['A', 'B'] },
        ]),
    });
    expect(result.outcome).toBe('done');
    expect(clicked).toEqual(['A. TCP', 'A. HTTP', 'B. FTP']);
    expect(submitted).toBe(true);
    expect(result.question_types).toEqual(['single_choice', 'multiple_choice']);
  });

  it('skips homework pages containing unsupported question types', async () => {
    const { win, doc } = createWindow(
      `<div class="subject_node">
         <div class="question-topic">1. 选择题</div>
         <div class="subject_type">单选题</div>
         <label class="nodeLab">A. 甲</label><label class="nodeLab">B. 乙</label>
       </div>
       <div class="subject_node">
         <div class="question-topic">2. 请论述 TCP 拥塞控制</div>
         <div class="subject_type">简答题</div>
         <textarea></textarea>
       </div>
       <button id="submit">提交</button>`,
    );
    let submitted = false;
    doc.querySelector('#submit')!.addEventListener('click', () => {
      submitted = true;
    });
    const askAi = vi.fn(async () => '[]');
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      quizReason: '暂未适配',
      askAi,
    });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(askAi).not.toHaveBeenCalled();
    expect(submitted).toBe(false);
    expect(docPickedCount(doc)).toBe(0);
  });

  it('answers yuketang exercise, submits once, and treats already-submitted pages as already_done', async () => {
    const html = (button: string) => `
      <div class="problem-box">
        <div class="container-problem">
          <div class="item-type">单选题</div>
          <div class="question-content">下列哪个是 HTML 的根标签？</div>
          <label class="el-radio homeworkElRadio"><input type="radio" name="op" />html</label>
          <label class="el-radio homeworkElRadio"><input type="radio" name="op" />body</label>
          <label class="el-radio homeworkElRadio"><input type="radio" name="op" />head</label>
          <div class="problem-fixedbar"><button class="el-button" ${button}>提交</button></div>
        </div>
      </div>`;
    const { win, doc } = createWindow(html(''), 'https://www.yuketang.cn/v2/web/iframe-exercise/1');
    const selected: string[] = [];
    doc.querySelectorAll('.el-radio').forEach((label) => {
      label.addEventListener('click', () => {
        if (label.classList.contains('is-checked')) return;
        label.classList.add('is-checked');
        selected.push(label.textContent ?? '');
      });
    });
    let submitted = 0;
    const exerciseSubmit = doc.querySelector('.problem-fixedbar button')!;
    exerciseSubmit.addEventListener('click', () => {
      submitted += 1;
      markSubmitSuccess(exerciseSubmit);
    });
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'yuketang',
      platformName: '雨课堂',
      quizReason: '暂未适配',
      askAi: async () => '[{"id":"q1","answer":"A"}]',
    });
    expect(result.outcome).toBe('done');
    expect(selected).toEqual(['html']);
    expect(submitted).toBe(1);

    const donePage = createWindow(
      html('disabled'),
      'https://www.yuketang.cn/v2/web/iframe-exercise/1',
    );
    donePage.doc.querySelector('.problem-fixedbar button')!.textContent = '已提交';
    const askAi = vi.fn(async () => '[{"id":"q1","answer":"A"}]');
    const already = await solveQuizPage({
      doc: donePage.doc,
      win: donePage.win,
      platformId: 'yuketang',
      quizReason: '暂未适配',
      askAi,
    });
    expect(already.outcome).toBe('already_done');
    expect(askAi).not.toHaveBeenCalled();
  });

  it('reports error without submitting when the submit button is missing or aborted', async () => {
    const noButton = createWindow(
      `<div class="container-problem">
         <div class="item-type">单选题</div>
         <div class="question-content">题干</div>
         <li class="option-item">A 选项</li>
         <li class="option-item">B 选项</li>
       </div>`,
      'https://www.yuketang.cn/v2/web/iframe-exercise/1',
    );
    noButton.doc.querySelectorAll('.option-item').forEach((li) => {
      li.addEventListener('click', () => li.classList.add('selected'));
    });
    const result = await solveQuizPage({
      doc: noButton.doc,
      win: noButton.win,
      platformId: 'yuketang',
      quizReason: '暂未适配',
      askAi: async () => '[{"id":"q1","answer":"A"}]',
    });
    expect(result.outcome).toBe('error');
    expect(result.reason).toContain('提交按钮');

    const controller = new AbortController();
    controller.abort();
    const aborted = await solveQuizPage({
      doc: noButton.doc,
      win: noButton.win,
      platformId: 'yuketang',
      quizReason: '暂未适配',
      signal: controller.signal,
      askAi: async () => '[{"id":"q1","answer":"A"}]',
    });
    expect(aborted.outcome).toBe('error');
    expect(aborted.reason).toBe('已停止');
  });
});

describe('linkPlatform quiz integration', () => {
  it('routes quiz/homework kind to quiz solver and exposes skipped_no_ai', async () => {
    const { win, doc } = createWindow(
      `<div class="container-problem">
         <div class="item-type">单选题</div>
         <div class="question-content">题干</div>
         <li class="option-item">甲</li>
         <li class="option-item">乙</li>
         <div class="problem-fixedbar"><button class="el-button">提交</button></div>
       </div>`,
      'https://www.yuketang.cn/v2/web/iframe-exercise/1',
    );
    const noAi = await yuketangPlatform.solveCurrentPage!({ doc, win, task: null });
    expect(noAi.outcome).toBe('skipped_no_ai');

    doc.querySelectorAll('.option-item').forEach((li) => {
      li.addEventListener('click', () => li.classList.add('selected'));
    });
    let submitted = false;
    const submitBtn = doc.querySelector('.problem-fixedbar button')!;
    submitBtn.addEventListener('click', () => {
      submitted = true;
      markSubmitSuccess(submitBtn);
    });
    const done = await yuketangPlatform.solveCurrentPage!({
      doc,
      win,
      task: null,
      askAi: async () => '[{"id":"q1","answer":"B"}]',
    });
    expect(done.outcome).toBe('done');
    expect(submitted).toBe(true);
    expect(doc.querySelectorAll('.option-item')[1].classList.contains('selected')).toBe(true);
  });

  it('passes the runner AI client into platform quiz solver through quickSolve', async () => {
    resetGmMemoryForTest();
    setGmAdapterForTest(null);
    const { win, doc } = createWindow(
      `<div class="container-problem">
         <div class="item-type">单选题</div>
         <div class="question-content">题干</div>
         <li class="option-item">甲</li>
         <li class="option-item">乙</li>
         <div class="problem-fixedbar"><button class="el-button">提交</button></div>
       </div>`,
      'https://www.yuketang.cn/v2/web/iframe-exercise/1',
    );
    doc.querySelectorAll('.option-item').forEach((li) => {
      li.addEventListener('click', () => li.classList.add('selected'));
    });
    let submitted = false;
    const submitBtn = doc.querySelector('.problem-fixedbar button')!;
    submitBtn.addEventListener('click', () => {
      submitted = true;
      markSubmitSuccess(submitBtn);
    });
    const ask = vi.fn(async () => '[{"id":"q1","answer":"A"}]');
    const runner = new AppRunner({
      win,
      doc,
      config: { ...DEFAULT_CONFIG },
      platform: yuketangPlatform,
      aiClient: {
        enabled: true,
        ask,
        testConnection: async () => ({
          ok: true,
          apiOk: true,
          apiFail: false,
          apiStatus: 'ok',
        }),
      },
    });
    const result = await runner.quickSolve();
    expect(result.ok).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(submitted).toBe(true);
    expect(doc.querySelectorAll('.option-item')[0].classList.contains('selected')).toBe(true);
    expect(runner.snapshot().platformId).toBe('yuketang');
    runner.dispose();
    resetGmMemoryForTest();
  });

  it('keeps skipped_unsupported for zhidao pages with no recognizable questions', async () => {
    const { win, doc } = createWindow(
      '<div class="question"><textarea></textarea></div>',
      'https://studyh5.zhihuishu.com/videoStudy.html',
    );
    const result = await zhidaoPlatform.solveCurrentPage!({ doc, win, task: null });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('暂未适配');
  });
});
