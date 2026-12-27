/**
 * 学习通 work/练习自动作答测试（chaoxingSolver）：
 * 题目解析（乱序 data 字母/判断题 true·false/cxsecret 缺字）、答案缓存抽取与
 * 应用、AI 分批、提交定制校验（断连/workPop 弹窗/暂时保存排除）、examGuard、
 * 三态分诊与 open-work 点击链。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resetGmMemoryForTest } from '../src/core/gm';
import { chaoxingPlatform } from '../src/platforms/chaoxing';
import {
  CHAOXING_SECRET_MAP,
  decodeChaoxingSecretText,
  isChaoxingSecretCodepoint,
} from '../src/platforms/chaoxingSecretMap';
import {
  CHAOXING_ANSWERS_KEY,
  applyChaoxingCachedAnswer,
  findChaoxingSubmitButton,
  harvestChaoxingAnswerCache,
  loadChaoxingAnswerCache,
  openChaoxingWork,
  parseChaoxingQuestions,
  readChaoxingSecretCodepoints,
  saveChaoxingAnswers,
  solveChaoxingWork,
} from '../src/platforms/chaoxingSolver';

function createWindow(html: string, url: string) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

/** 三层 iframe（top → cards → jobid 壳 → frame_content work 页）里放 work 文档。 */
function createWorkWindow(html: string, url = 'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew?workId=1') {
  const { win, doc } = createWindow('<iframe id="outer"></iframe>', url);
  const outer = doc.querySelector('iframe') as HTMLIFrameElement;
  outer.contentDocument!.body.innerHTML = '<iframe id="inner"></iframe>';
  const inner = outer.contentDocument!.querySelector('iframe') as HTMLIFrameElement;
  inner.contentDocument!.body.innerHTML = '<iframe id="frame_content"></iframe>';
  const content = inner.contentDocument!.querySelector('iframe') as HTMLIFrameElement;
  const contentDoc = content.contentDocument!;
  contentDoc.body.innerHTML = html;
  return { win, doc, workDoc: contentDoc as unknown as Document };
}

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() } as any;
}

// ---------------------------------------------------------------------------
// fixture 构造
// ---------------------------------------------------------------------------

interface OptSpec {
  data: string;
  text: string;
}
interface QSpec {
  kind: 'single' | 'multiple' | 'tf';
  qid: string;
  title: string;
  options: OptSpec[];
  secret?: boolean;
}

const KIND_META = {
  single: { label: '单选题', qtype: '0', role: 'radio', onclick: 'addChoice(this);', multi: false },
  multiple: { label: '多选题', qtype: '1', role: 'checkbox', onclick: 'addMultipleChoice(this);', multi: true },
  tf: { label: '判断题', qtype: '3', role: 'radio', onclick: 'addChoice(this);', multi: false },
} as const;

function questionHtml(q: QSpec, index: number): string {
  const meta = KIND_META[q.kind];
  const cls = q.secret ? 'font-cxsecret ' : '';
  const spanCls = meta.multi ? 'num_option_dx' : 'num_option';
  const nameAttr = `answer${meta.multi ? 'check' : ''}${q.qid}`;
  const opts = q.options
    .map((o, i) => {
      const letter = String.fromCharCode(65 + i);
      return `<li class="${cls}before-after" onclick="${meta.onclick}" qid="${q.qid}" qtype="${meta.qtype}" role="${meta.role}" aria-label="${letter} ${o.text}">
        <label class="fl before"><span class="${spanCls} choice${q.qid}" name="${nameAttr}" data="${o.data}">${letter}</span></label>
        <a class="fl after">${o.text}</a>
      </li>`;
    })
    .join('');
  return `<div class="TiMu newTiMu" data="${index}">
    <div class="Zy_TItle clearfix">
      <i class="fl">${index + 1}</i>
      <div class="clearfix ${cls}fontLabel"><span class="newZy_TItle">【${meta.label}】</span>${q.title}</div>
    </div>
    <ul class="Zy_ulTop w-top fl">${opts}</ul>
  </div>`;
}

function workPage(questions: QSpec[], extra = ''): string {
  return `<div class="CeYan">
    <h3 class="newTestType">一. 单选题（共${questions.length}题）</h3>
    <div>题量: ${questions.length}</div>
    ${questions.map((q, i) => questionHtml(q, i)).join('')}
    <a class="btnSave workBtnIndex" href="javascript:void(0);" role="button" onclick="noSubmit();"><span>暂时保存</span></a>
    <a class="btnSubmit workBtnIndex" href="javascript:void(0);" role="button" onclick="btnBlueSubmit();"><span>提交</span></a>
    ${extra}
  </div>`;
}

/** 假 addChoice/addMultipleChoice：aria-checked + check_answer + hidden #answer<qid>。 */
function wireWork(doc: Document): void {
  for (const li of [...doc.querySelectorAll('li[onclick]')]) {
    const multi = (li.getAttribute('onclick') ?? '').includes('addMultipleChoice');
    li.addEventListener('click', () => {
      const span = li.querySelector('span.num_option, span.num_option_dx');
      const data = (span?.getAttribute('data') ?? '').toUpperCase();
      const qid = li.getAttribute('qid') ?? '';
      if (multi) {
        const on = li.getAttribute('aria-checked') === 'true';
        li.setAttribute('aria-checked', on ? 'false' : 'true');
        span?.classList.toggle('check_answer_dx', !on);
        const id = `answercheck${qid}`;
        let input = doc.getElementById(id) as HTMLInputElement | null;
        if (!input) {
          input = doc.createElement('input');
          input.type = 'hidden';
          input.id = id;
          input.name = id;
          doc.body.appendChild(input);
        }
        const cur = input.value ? input.value.split(',') : [];
        const at = cur.indexOf(data);
        if (at >= 0) cur.splice(at, 1);
        else cur.push(data);
        input.value = cur.sort().join(',');
      } else {
        for (const sib of [...doc.querySelectorAll(`li[qid="${qid}"]`)]) {
          sib.setAttribute('aria-checked', 'false');
          sib.querySelector('span.num_option, span.num_option_dx')?.classList.remove('check_answer');
        }
        li.setAttribute('aria-checked', 'true');
        li.setAttribute('aria-pressed', 'true');
        span?.classList.add('check_answer');
        const id = `answer${qid}`;
        let input = doc.getElementById(id) as HTMLInputElement | null;
        if (!input) {
          input = doc.createElement('input');
          input.type = 'hidden';
          input.id = id;
          input.name = id;
          doc.body.appendChild(input);
        }
        input.value = data;
      }
    });
  }
}

function successOnSubmit(workDoc: Document, submit: Element): void {
  submit.addEventListener('click', () => {
    const tip = workDoc.createElement('div');
    tip.textContent = '提交成功';
    workDoc.body.appendChild(tip);
  });
}

function answersJson(answers: Record<string, unknown>): string {
  return JSON.stringify(Object.entries(answers).map(([id, answer]) => ({ id, answer })));
}

beforeEach(() => {
  resetGmMemoryForTest();
});

// ---------------------------------------------------------------------------
// cxsecret 映射表与解码
// ---------------------------------------------------------------------------

describe('chaoxing secret map', () => {
  it('restores mapped codepoints and reports missing ones', () => {
    const map = { '5fe0': '甲', '5fe1': '乙' };
    const hit = decodeChaoxingSecretText('劳\u5fe0\u5fe1动', map);
    expect(hit.text).toBe('劳甲乙动');
    expect(hit.missing).toEqual([]);
    const miss = decodeChaoxingSecretText('\u5fe0字', {});
    expect(miss.text).toBe('\u5fe0字');
    expect(miss.missing).toEqual([0x5fe0]);
  });

  it('detects obfuscation range membership', () => {
    expect(isChaoxingSecretCodepoint(0x5baa)).toBe(true);
    expect(isChaoxingSecretCodepoint(0x849d)).toBe(true);
    expect(isChaoxingSecretCodepoint(0x5ba9)).toBe(false);
    expect(isChaoxingSecretCodepoint(0x849e)).toBe(false);
    expect(isChaoxingSecretCodepoint(0x4e2d)).toBe(false);
  });

  it('restores real obfuscated question text with the shipped map', () => {
    // 真机劳动教育 4.8 第 1 题题干（2026-12-27 CDP 提取）；缺字判定以映射表
    // 码位集合为准（= 页面字体 cmap），干净字符（是/界/的）不计缺字
    const cmapCodepoints = new Set(
      Object.keys(CHAOXING_SECRET_MAP).map((hex) => Number.parseInt(hex, 16)),
    );
    const decoded = decodeChaoxingSecretText(
      '马克惾愂为，劳动惿愅生命愃动愄人愀说是( )的生愃',
      CHAOXING_SECRET_MAP,
      cmapCodepoints,
    );
    expect(decoded.text).toBe('马克思认为，劳动这种生命活动对人来说是( )的生活');
    expect(decoded.missing).toEqual([]);
  });

  it('reads cmap codepoints from the inline cxsecret font', () => {
    const { doc } = createWindow('', 'https://mooc1.chaoxing.com/work/x');
    const style = doc.createElement('style');
    style.textContent =
      '@font-face { font-family: "font-cxsecret"; src: url("data:application/font-ttf;charset=utf-8;base64,AAEAAAABAAAAAAAAY21hcAAAAAAAAAAcAAAALAAAAAEAAwABAAAADAAEACAAAAAEAAgAAAADW6r//wAAW6r//wAKAAEAAAAA") format("truetype"); }';
    doc.head.appendChild(style);
    const codepoints = readChaoxingSecretCodepoints(doc);
    expect(codepoints?.has(0x5baa)).toBe(true);
    expect(codepoints?.has(0x5ba9)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 题目解析
// ---------------------------------------------------------------------------

describe('parseChaoxingQuestions', () => {
  it('parses shuffled options, true/false data, qid, titles and undecoded marks', () => {
    const questions: QSpec[] = [
      {
        kind: 'single',
        qid: '111',
        title: '单选题干一',
        options: [
          { data: 'D', text: '甲' },
          { data: 'B', text: '乙' },
          { data: 'A', text: '丙' },
          { data: 'C', text: '丁' },
        ],
      },
      {
        kind: 'multiple',
        qid: '222',
        title: '多选题干',
        options: [
          { data: 'E', text: '选项一' },
          { data: 'A', text: '选项二' },
          { data: 'B', text: '选项三' },
          { data: 'C', text: '选项四' },
        ],
      },
      {
        kind: 'tf',
        qid: '333',
        title: '判断干',
        options: [
          { data: 'true', text: '对' },
          { data: 'false', text: '错' },
        ],
      },
      {
        kind: 'single',
        qid: '444',
        title: '\u5fe0\u5fe1之说',
        secret: true,
        options: [
          { data: 'A', text: '\u5fc4\u5fc5' },
          { data: 'B', text: '子丑' },
        ],
      },
      {
        kind: 'single',
        qid: '555',
        title: '\u5fc6之说',
        secret: true,
        options: [
          { data: 'A', text: '干净选项' },
          { data: 'B', text: '另一项' },
        ],
      },
    ];
    const { workDoc } = createWorkWindow(workPage(questions));
    const parsed = parseChaoxingQuestions(workDoc, null, {
      secretMap: { '5fe0': '甲', '5fe1': '乙', '5fc4': '子', '5fc5': '丑' },
    });
    expect(parsed).toHaveLength(5);
    // 单选：乱序 data 与展示字母解耦
    expect(parsed[0].type).toBe('single_choice');
    expect(parsed[0].qid).toBe('111');
    expect(parsed[0].dataLetters).toEqual(['D', 'B', 'A', 'C']);
    expect(parsed[0].options.map((o) => o.letter)).toEqual(['A', 'B', 'C', 'D']);
    expect(parsed[0].options.map((o) => o.text)).toEqual(['甲', '乙', '丙', '丁']);
    expect(parsed[0].options[0].clickTarget.tagName).toBe('LI');
    expect(parsed[0].title).toBe('单选题干一');
    // 多选
    expect(parsed[1].type).toBe('multiple_choice');
    expect(parsed[1].qid).toBe('222');
    expect(parsed[1].dataLetters).toEqual(['E', 'A', 'B', 'C']);
    // 判断：data=true/false
    expect(parsed[2].type).toBe('true_false');
    expect(parsed[2].dataLetters).toEqual(['true', 'false']);
    // cxsecret 命中映射表 → 还原、可答
    expect(parsed[3].undecoded).toBe(false);
    expect(parsed[3].title).toBe('甲乙之说');
    expect(parsed[3].options[0].text).toBe('子丑');
    // 缺字码位（0x5fc6 在区段内、表里没有）→ 不可答
    expect(parsed[4].undecoded).toBe(true);
  });

  it('reads the reviewed view (qtContent + static options)', () => {
    const { workDoc } = createWorkWindow(`
      <div class="TiMu newTiMu ans-cc singleQuesId" id="question406286053" data="406286053">
        <div class="Zy_TItle clearfix">
          <div class="qtContent"><span class="newZy_TItle">【单选题】</span>已批阅题干</div>
        </div>
        <ul class="Zy_ulTop"><li><i class="fl">A、</i><a class="fl">选项甲</a></li></ul>
        <div class="newAnswerBx"><div class="myAnswerBx"><div class="answerCon">B</div></div></div>
      </div>`);
    const parsed = parseChaoxingQuestions(workDoc, null);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].type).toBe('single_choice');
    expect(parsed[0].qid).toBe('406286053');
    expect(parsed[0].title).toBe('已批阅题干');
    expect(parsed[0].options).toHaveLength(0);
    expect(parsed[0].undecoded).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 答案缓存抽取 / 存储 / 应用
// ---------------------------------------------------------------------------

describe('chaoxing answer cache', () => {
  it('harvests correct answers and ✓-marked my answers only', () => {
    const { workDoc } = createWorkWindow(`
      <div class="TiMu newTiMu ans-cc singleQuesId" data="406286053">
        <div class="Zy_TItle"><div class="qtContent"><span class="newZy_TItle">【单选题】</span>一</div></div>
        <div class="newAnswerBx">
          <div class="myAnswerBx"><div class="myAnswer"><div class="answerCon">B</div></div></div>
          <div class="answerScore"><div class="CorrectOrNot"><span class="marking_dui">✓</span></div></div>
        </div>
      </div>
      <div class="TiMu newTiMu ans-cc singleQuesId" data="406286054">
        <div class="Zy_TItle"><div class="qtContent"><span class="newZy_TItle">【单选题】</span>二</div></div>
        <div class="newAnswerBx">
          <div class="myAnswerBx"><div class="myAnswer"><div class="answerCon">C</div></div></div>
          <div class="answerScore"><div class="CorrectOrNot"><span class="marking_cuoo">✗</span></div></div>
        </div>
      </div>
      <div class="TiMu newTiMu ans-cc singleQuesId" data="406286055">
        <div class="Zy_TItle"><div class="qtContent"><span class="newZy_TItle">【单选题】</span>三</div></div>
        <div class="newAnswerBx">
          <div class="myAnswerBx"><div class="myAnswer"><div class="answerCon">C</div></div></div>
          <div class="correctAnswerBx"><div class="correctAnswer"><div class="answerCon">D</div></div></div>
        </div>
      </div>`);
    const harvested = harvestChaoxingAnswerCache(workDoc, null);
    expect(harvested.get('406286053')).toBe('B');
    expect(harvested.has('406286054')).toBe(false);
    expect(harvested.get('406286055')).toBe('D');
  });

  it('merges into the GM store under unipus.chaoxing.answers.v1', () => {
    saveChaoxingAnswers({ '1': 'A' });
    saveChaoxingAnswers({ '2': 'B' });
    const store = loadChaoxingAnswerCache();
    expect(store['1']).toBe('A');
    expect(store['2']).toBe('B');
    expect(CHAOXING_ANSWERS_KEY).toBe('unipus.chaoxing.answers.v1');
  });

  it('applies a cached real letter by data= match (shuffled display)', async () => {
    const { workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '题干',
          options: [
            { data: 'C', text: '甲' },
            { data: 'A', text: '乙' },
            { data: 'B', text: '丙' },
            { data: 'D', text: '丁' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const parsed = parseChaoxingQuestions(workDoc, null);
    // 缓存「B」是真实字母 → 应点展示序第 3 个（data=B）的 li
    const ok = await applyChaoxingCachedAnswer(parsed[0], 'B', null);
    expect(ok).toBe(true);
    const checked = workDoc.querySelector('li[aria-checked="true"]');
    expect(checked?.querySelector('span')?.getAttribute('data')).toBe('B');
    expect((workDoc.getElementById('answer111') as HTMLInputElement)?.value).toBe('B');
  });

  it('applies cached true/false and multiple letters', async () => {
    const { workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'tf',
          qid: '333',
          title: '判断干',
          options: [
            { data: 'true', text: '对' },
            { data: 'false', text: '错' },
          ],
        },
        {
          kind: 'multiple',
          qid: '222',
          title: '多选干',
          options: [
            { data: 'E', text: '一' },
            { data: 'A', text: '二' },
            { data: 'B', text: '三' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const parsed = parseChaoxingQuestions(workDoc, null);
    expect(await applyChaoxingCachedAnswer(parsed[0], '错', null)).toBe(true);
    expect(
      workDoc.querySelector('li[aria-checked="true"] span')?.getAttribute('data'),
    ).toBe('false');
    expect(await applyChaoxingCachedAnswer(parsed[1], 'AB', null)).toBe(true);
    expect((workDoc.getElementById('answercheck222') as HTMLInputElement)?.value).toBe('A,B');
  });
});

// ---------------------------------------------------------------------------
// 作答流（solveChaoxingWork）
// ---------------------------------------------------------------------------

describe('solveChaoxingWork', () => {
  it('answers single/multiple/true-false by display letters and submits', async () => {
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '单选题干',
          options: [
            { data: 'D', text: '甲' },
            { data: 'B', text: '乙' },
            { data: 'A', text: '丙' },
            { data: 'C', text: '丁' },
          ],
        },
        {
          kind: 'multiple',
          qid: '222',
          title: '多选题干',
          options: [
            { data: 'E', text: '一' },
            { data: 'A', text: '二' },
            { data: 'B', text: '三' },
            { data: 'C', text: '四' },
          ],
        },
        {
          kind: 'tf',
          qid: '333',
          title: '判断干',
          options: [
            { data: 'true', text: '对' },
            { data: 'false', text: '错' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const submit = workDoc.querySelector('a.btnSubmit')!;
    successOnSubmit(workDoc, submit);
    const askAi = vi.fn(async () =>
      answersJson({ q1: 'C', q2: ['A', 'C'], q3: '对' }),
    );
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi,
      submitVerifyMs: 200,
    });
    expect(result.outcome).toBe('done');
    expect(result.answered).toBe(3);
    expect(askAi).toHaveBeenCalledTimes(1);
    // 展示字母 → data 真实字母解耦：q1 展示 C = data A；q2 展示 A/C = data E/B；q3 对 = data true
    const checkedData = [...workDoc.querySelectorAll('li[aria-checked="true"] span')].map((el) =>
      (el as HTMLElement).getAttribute('data'),
    );
    expect(checkedData).toContain('A');
    expect(checkedData).toContain('E');
    expect(checkedData).toContain('B');
    expect(checkedData).toContain('true');
    expect((workDoc.getElementById('answer111') as HTMLInputElement)?.value).toBe('A');
    expect((workDoc.getElementById('answercheck222') as HTMLInputElement)?.value).toBe('B,E');
    expect((workDoc.getElementById('answer333') as HTMLInputElement)?.value).toBe('TRUE');
  });

  it('splits 65 questions into exactly two AI batches of ≤60', async () => {
    const questions: QSpec[] = Array.from({ length: 65 }, (_, i) => ({
      kind: 'single' as const,
      qid: String(1000 + i),
      title: `题干${i + 1}`,
      options: [
        { data: 'A', text: '甲' },
        { data: 'B', text: '乙' },
        { data: 'C', text: '丙' },
        { data: 'D', text: '丁' },
      ],
    }));
    const { win, workDoc } = createWorkWindow(workPage(questions));
    wireWork(workDoc);
    const submit = workDoc.querySelector('a.btnSubmit')!;
    successOnSubmit(workDoc, submit);
    const prompts: string[] = [];
    const askAi = vi.fn(async (prompt: string) => {
      prompts.push(prompt);
      const ids = [...prompt.matchAll(/"id":"(q\d+)"/g)].map((m) => m[1]);
      return answersJson(Object.fromEntries(ids.map((id) => [id, 'A'])));
    });
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi,
      submitVerifyMs: 200,
    });
    expect(result.outcome).toBe('done');
    expect(result.answered).toBe(65);
    expect(prompts).toHaveLength(2);
    const sizes = prompts.map((p) => {
      const payload = JSON.parse(p.slice(p.indexOf('题目列表：') + '题目列表：'.length));
      return payload.length;
    });
    expect(sizes).toEqual([60, 5]);
  });

  it('marks undecoded cxsecret questions as failed without AI (no fake done)', async () => {
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '干净题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
        {
          kind: 'single',
          qid: '222',
          title: '\u5fc6\u5fc7之说',
          secret: true,
          options: [
            { data: 'A', text: '\u5fc8\u5fc9' },
            { data: 'B', text: '另一项' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const submit = workDoc.querySelector('a.btnSubmit')!;
    successOnSubmit(workDoc, submit);
    const askAi = vi.fn(async () => answersJson({ q1: 'A' }));
    // secretMap 空 → 0x5fc6.. 全部计缺字 → q2 不可答（无缓存）
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi,
      secretMap: {},
      submitVerifyMs: 100,
    });
    expect(result.outcome).toBe('error');
    expect(result.reason).toContain('cxsecret');
    expect(result.answered).toBe(1);
    // 只有干净题进 prompt；缺字题不猜、不提交
    expect(askAi).toHaveBeenCalledTimes(1);
    const prompt = (askAi.mock.calls[0] as unknown[])[0] as string;
    expect(prompt).toContain('干净题干');
    expect(prompt).not.toContain('\u5fc6');
    expect(workDoc.querySelector('a.btnSubmit')!.isConnected).toBe(true);
  });

  it('prefers cached answers over AI and skips AI entirely on full cache hits', async () => {
    saveChaoxingAnswers({ '406286053': 'B' });
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '406286053',
          title: '缓存题干',
          options: [
            { data: 'C', text: '甲' },
            { data: 'A', text: '乙' },
            { data: 'B', text: '丙' },
            { data: 'D', text: '丁' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const submit = workDoc.querySelector('a.btnSubmit')!;
    successOnSubmit(workDoc, submit);
    const askAi = vi.fn(async () => answersJson({ q1: 'A' }));
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi,
      submitVerifyMs: 100,
    });
    expect(result.outcome).toBe('done');
    expect(result.answered).toBe(1);
    expect(askAi).not.toHaveBeenCalled();
    expect(workDoc.querySelector('li[aria-checked="true"] span')?.getAttribute('data')).toBe('B');
  });

  it('returns skipped_no_ai when AI is missing and nothing is cached', async () => {
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const result = await solveChaoxingWork({ doc: workDoc, win, submitVerifyMs: 50 });
    expect(result.outcome).toBe('skipped_no_ai');
    expect(workDoc.querySelector('li[aria-checked="true"]')).toBeNull();
  });

  it('skips the whole page when an unsupported type is present', async () => {
    const { win, workDoc } = createWorkWindow(`
      <div class="CeYan">
        <div class="TiMu newTiMu" data="0">
          <div class="Zy_TItle"><div class="fontLabel"><span class="newZy_TItle">【填空题】</span>填空干</div></div>
          <textarea></textarea>
        </div>
        <a class="btnSubmit" role="button">提交</a>
      </div>`);
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi: async () => '[]',
      submitVerifyMs: 50,
    });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('未适配题型');
  });
});

// ---------------------------------------------------------------------------
// 提交定制校验
// ---------------------------------------------------------------------------

describe('chaoxing submit verification', () => {
  it('finds .btnSubmit and never .btnSave（暂时保存）', () => {
    const { workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]),
    );
    const submit = findChaoxingSubmitButton(workDoc, null);
    expect(submit?.classList.contains('btnSubmit')).toBe(true);
    expect(submit?.textContent).toContain('提交');
    // 只有暂时保存 → 不命中
    const { workDoc: onlySaveDoc } = createWorkWindow(
      `<div><a class="btnSave" role="button"><span>暂时保存</span></a></div>`,
    );
    expect(findChaoxingSubmitButton(onlySaveDoc, null)).toBeNull();
  });

  it('done when the submit button disconnects (navigation/reload)', async () => {
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const submit = workDoc.querySelector('a.btnSubmit')!;
    submit.addEventListener('click', () => submit.remove());
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi: async () => answersJson({ q1: 'A' }),
      submitVerifyMs: 300,
    });
    expect(result.outcome).toBe('done');
  });

  it('clicks the workPop confirm button (stuStatus==5) and reports done', async () => {
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const submit = workDoc.querySelector('a.btnSubmit')!;
    let confirmed = 0;
    let cancelled = 0;
    submit.addEventListener('click', () => {
      const modal = workDoc.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.className = 'layer';
      modal.innerHTML =
        '<div class="taskTips">本次测验已答完，确定提交吗？</div>' +
        '<button class="cancel">取消</button><button class="ok">确定</button>';
      modal.querySelector('.cancel')!.addEventListener('click', () => {
        cancelled += 1;
      });
      modal.querySelector('.ok')!.addEventListener('click', () => {
        confirmed += 1;
        modal.remove();
        const tip = workDoc.createElement('div');
        tip.textContent = '提交成功';
        workDoc.body.appendChild(tip);
      });
      workDoc.body.appendChild(modal);
    });
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi: async () => answersJson({ q1: 'A' }),
      submitVerifyMs: 400,
    });
    expect(result.outcome).toBe('done');
    expect(confirmed).toBe(1);
    expect(cancelled).toBe(0);
  });

  it('reports error (not done) when a popup neither closes nor disconnects', async () => {
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    const submit = workDoc.querySelector('a.btnSubmit')!;
    let confirmed = 0;
    submit.addEventListener('click', () => {
      const modal = workDoc.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.className = 'layer';
      modal.innerHTML = '<div>是否提交？</div><button class="cancel">取消</button><button class="ok">确定</button>';
      modal.querySelector('.ok')!.addEventListener('click', () => {
        confirmed += 1;
      });
      workDoc.body.appendChild(modal);
    });
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi: async () => answersJson({ q1: 'A' }),
      submitVerifyMs: 150,
    });
    expect(result.outcome).toBe('error');
    expect(result.reason).toContain('未检测到提交成功');
    // 弹窗不消失时确定只点一次（WeakSet 防重入）
    expect(confirmed).toBe(1);
    expect(submit.isConnected).toBe(true);
  });

  it('does not click 暂时保存 when submitting', async () => {
    const { win, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]),
    );
    wireWork(workDoc);
    let saveClicks = 0;
    workDoc.querySelector('a.btnSave')!.addEventListener('click', () => {
      saveClicks += 1;
    });
    successOnSubmit(workDoc, workDoc.querySelector('a.btnSubmit')!);
    const result = await solveChaoxingWork({
      doc: workDoc,
      win,
      askAi: async () => answersJson({ q1: 'A' }),
      submitVerifyMs: 150,
    });
    expect(result.outcome).toBe('done');
    expect(saveClicks).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// examGuard + 三态分诊（solveCurrentPage 集成）
// ---------------------------------------------------------------------------

describe('chaoxing solveCurrentPage triage', () => {
  it('hard-blocks an exam URL before answering', async () => {
    const { win, doc, workDoc } = createWorkWindow(
      workPage([
        {
          kind: 'single',
          qid: '111',
          title: '考试题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]),
      'https://mooc1.chaoxing.com/mooc-ans/work/doexamination?workId=1&examId=9',
    );
    wireWork(workDoc);
    const askAi = vi.fn(async () => answersJson({ q1: 'A' }));
    const result = await chaoxingPlatform.solveCurrentPage!({
      doc,
      win,
      askAi,
      submitVerifyMs: 100,
    } as any);
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('考试页');
    expect(askAi).not.toHaveBeenCalled();
    expect(workDoc.querySelector('li[aria-checked="true"]')).toBeNull();
  });

  it('returns already_done for a reviewed paper without calling AI or clicking', async () => {
    const { win, doc, workDoc } = createWorkWindow(`
      <div class="CeYan">
        <h3>章节测验</h3><div>题量: 1</div><div>查看已批阅作业</div>
        <div class="TiMu newTiMu ans-cc singleQuesId" data="406286053">
          <div class="Zy_TItle"><div class="qtContent"><span class="newZy_TItle">【单选题】</span>题干</div></div>
          <div class="newAnswerBx">
            <div class="myAnswerBx"><div class="myAnswer"><div class="answerCon">B</div></div></div>
            <div class="answerScore"><div class="CorrectOrNot"><span class="marking_dui">✓</span></div></div>
          </div>
        </div>
      </div>`);
    wireWork(workDoc);
    const askAi = vi.fn(async () => answersJson({ q1: 'A' }));
    const result = await chaoxingPlatform.solveCurrentPage!({
      doc,
      win,
      askAi,
      submitVerifyMs: 100,
    } as any);
    expect(result.outcome).toBe('already_done');
    expect(askAi).not.toHaveBeenCalled();
    expect(workDoc.querySelector('li[aria-checked="true"]')).toBeNull();
    // 已批阅视图顺带缓存答案
    expect(loadChaoxingAnswerCache()['406286053']).toBe('B');
  });

  it('skips a practice-assignment shell without .TiMu', async () => {
    const { win, doc, workDoc } = createWorkWindow(`
      <div class="taskDetailStuAndAnsDetail_new">
        <h3>实践作业</h3><div>activetype=35 文档提交活动</div>
        <div class="annexList">附件上传</div>
      </div>`);
    const result = await chaoxingPlatform.solveCurrentPage!({
      doc,
      win,
      logger: makeLogger(),
    } as any);
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('未识别到题目');
    void workDoc;
  });

  it('opens the work module through the studentstudy click chain', async () => {
    const { win, doc } = createWindow(
      '<prev_ul><li onclick="changeDisplayContent(2,2,1096988061);">章节测验</li></prev_ul><iframe id="frame_content"></iframe>',
      'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1096988061&courseId=259780800',
    );
    const li = doc.querySelector('prev_ul li')!;
    li.addEventListener('click', () => {
      const cards = doc.querySelector('iframe')!.contentDocument!;
      cards.body.innerHTML = '<iframe jobid="work-x" data-workid="1"></iframe>';
      const shell = cards.querySelector('iframe')!;
      shell.contentDocument!.body.innerHTML = '<iframe id="frame_content"></iframe>';
      const fc = shell.contentDocument!.querySelector('iframe')!;
      fc.contentDocument!.body.innerHTML = workPage([
        {
          kind: 'single',
          qid: '111',
          title: '链条题干',
          options: [
            { data: 'A', text: '甲' },
            { data: 'B', text: '乙' },
          ],
        },
      ]);
      wireWork(fc.contentDocument as unknown as Document);
      const submit = fc.contentDocument!.querySelector('a.btnSubmit')!;
      successOnSubmit(fc.contentDocument as unknown as Document, submit);
    });
    const result = await chaoxingPlatform.solveCurrentPage!({
      doc,
      win,
      askAi: async () => answersJson({ q1: 'A' }),
      submitVerifyMs: 200,
    } as any);
    expect(result.outcome).toBe('done');
    expect((result as { answered?: number }).answered).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// openChaoxingWork 点击链
// ---------------------------------------------------------------------------

describe('openChaoxingWork', () => {
  function studentstudyWithChain() {
    const { win, doc } = createWindow(
      '<prev_ul><li onclick="changeDisplayContent(2,2,1);">章节测验</li></prev_ul><iframe id="frame_content"></iframe>',
      'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1',
    );
    const li = doc.querySelector('prev_ul li')!;
    let clicked = 0;
    li.addEventListener('click', () => {
      clicked += 1;
      const cards = doc.querySelector('iframe')!.contentDocument!;
      cards.body.innerHTML = '<iframe jobid="work-x"></iframe>';
      const shell = cards.querySelector('iframe')!;
      shell.contentDocument!.body.innerHTML = '<iframe id="frame_content"></iframe>';
      const fc = shell.contentDocument!.querySelector('iframe')!;
      fc.contentDocument!.body.innerHTML = '<div class="TiMu">题</div><a class="btnSubmit">提交</a>';
    });
    return { win, doc, li, clicks: () => clicked };
  }

  it('clicks the chapter-test menu item and waits for the work doc', async () => {
    const { doc, clicks } = studentstudyWithChain();
    const result = await openChaoxingWork(doc, { title: '章节测验', pollMs: 20, timeoutMs: 1000 });
    expect(result).toBe('opened');
    expect(clicks()).toBe(1);
  });

  it('returns not_ready when nothing mounts', async () => {
    const { win, doc } = createWindow(
      '<prev_ul><li onclick="changeDisplayContent(2,2,1);">章节测验</li></prev_ul>',
      'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1',
    );
    const result = await openChaoxingWork(doc, { title: '章节测验', pollMs: 20, timeoutMs: 80 });
    expect(result).toBe('not_ready');
    void win;
  });

  it('aborts on signal', async () => {
    const { doc } = studentstudyWithChain();
    const controller = new AbortController();
    controller.abort();
    const result = await openChaoxingWork(doc, { signal: controller.signal });
    expect(result).toBe('aborted');
  });
});