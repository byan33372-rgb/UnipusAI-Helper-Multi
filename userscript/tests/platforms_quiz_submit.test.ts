/**
 * 提交结果校验测试：只点击按钮但页面没有确认/成功状态时，不能返回 done。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

import { solveQuizPage } from '../src/platforms/quizSolver';

function createWindow(html: string, url = 'https://hike.zhihuishu.com/aidedteaching/homework') {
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
  <button id="submit">提交答案</button>
`;

function wireOptions(doc: Document): void {
  doc.querySelectorAll('.nodeLab').forEach((label) => {
    label.addEventListener('click', () => label.classList.add('active'));
  });
}

describe('submit result verification', () => {
  it('returns error (not done) when clicking submit produces no success state', async () => {
    const { win, doc } = createWindow(HOMEWORK_HTML);
    wireOptions(doc);
    const submit = doc.querySelector('#submit') as HTMLButtonElement;
    let clicks = 0;
    submit.addEventListener('click', () => {
      clicks += 1;
    });
    const askAi = vi.fn(async () => '[{"id":"q1","answer":"A"}]');
    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '未适配',
      askAi,
      submitVerifyMs: 80,
    });
    expect(result.outcome).toBe('error');
    expect(result.reason).toContain('未检测到提交成功');
    expect(clicks).toBe(1);
    expect(askAi).toHaveBeenCalledTimes(1);
  });

  it('clicks the confirm button in a submit confirmation dialog and waits for success', async () => {
    const { win, doc } = createWindow(HOMEWORK_HTML);
    wireOptions(doc);
    const submit = doc.querySelector('#submit') as HTMLButtonElement;
    let confirmed = 0;
    let cancelled = 0;
    submit.addEventListener('click', () => {
      const modal = doc.createElement('div');
      modal.className = 'el-message-box';
      modal.innerHTML =
        '<div class="msg">确认提交吗？提交后不可修改</div>' +
        '<button class="cancel">取消</button><button class="ok">确定</button>';
      modal.querySelector('.cancel')!.addEventListener('click', () => {
        cancelled += 1;
      });
      modal.querySelector('.ok')!.addEventListener('click', () => {
        confirmed += 1;
        modal.remove();
        const tip = doc.createElement('div');
        tip.textContent = '提交成功';
        doc.body.appendChild(tip);
        submit.textContent = '已提交';
        submit.disabled = true;
      });
      doc.body.appendChild(modal);
    });

    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '未适配',
      askAi: async () => '[{"id":"q1","answer":"A"}]',
      submitVerifyMs: 300,
    });
    expect(result.outcome).toBe('done');
    expect(confirmed).toBe(1);
    expect(cancelled).toBe(0);
  });

  it('does not claim done for a dialog submit that never closes or shows success', async () => {
    const { win, doc } = createWindow(
      `<div id="playTopic-dialog">
         <div class="topic-title">下列属于传输层协议的有（）</div>
         <div class="topic"><div class="checkbox"><ul>
           <li><label class="el-checkbox"><input type="checkbox" />TCP</label></li>
           <li><label class="el-checkbox"><input type="checkbox" />UDP</label></li>
         </ul></div></div>
         <button class="btn">提交</button>
       </div>`,
      'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1',
    );
    doc.querySelectorAll('.el-checkbox').forEach((label) => {
      label.addEventListener('click', () => {
        const input = label.querySelector('input') as HTMLInputElement;
        input.checked = !input.checked;
      });
    });
    let clicked = 0;
    doc.querySelector('.btn')!.addEventListener('click', () => {
      clicked += 1;
    });

    const result = await solveQuizPage({
      doc,
      win,
      platformId: 'zhidao',
      platformName: '知到',
      quizReason: '未适配',
      askAi: async () => '[{"id":"q1","answer":["A"]}]',
      submitVerifyMs: 80,
    });
    expect(result.outcome).toBe('error');
    expect(result.reason).toContain('未检测到提交成功');
    expect(clicked).toBe(1);
  });
});
