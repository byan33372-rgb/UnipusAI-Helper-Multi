/**
 * examloop 考试页自动作答测试（API 主路线 + DOM 回退）。
 *
 * 覆盖：URL 段式解析与双条件识别、AES-128-CBC+PKCS7 加密核（node:crypto 回环）、
 * GET/POST 两种请求形、19 位 ID 字符串化、全流程（sheet→openExam→心跳→题目→
 * AI→saveAnswer→submit）、already_done 探活、questions-paper 判定、DOM 回退
 * （选中态探测 / tile 循环 / 提交确认弹窗 / API 失败自动降级）、中止不再保存。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { resetGmMemoryForTest, setGmAdapterForTest, type GmAdapter } from '../src/core/gm';
import {
  ZHS_AI_SECRET_KEY,
  ZHS_EXAM_SECRET_KEY,
  zhsSecretDecrypt,
  zhsSecretEncrypt,
  zhsTimestamp,
} from '../src/platforms/zhihuishuSecret';
import {
  answerableSheetEntries,
  ExamloopApiClient,
  flattenSheetParts,
  knowledgeExamDecision,
  parseExamloopUrl,
  queryKnowledgeExamPaper,
} from '../src/platforms/examloopApi';
import {
  examloopOptionSelected,
  examloopTileState,
  isExamloopExamPage,
  solveExamloopPage,
  stripExamHtml,
  type ExamloopSolveResult,
} from '../src/platforms/examloop';
import { zhidaoPlatform } from '../src/platforms/zhidao';

// --------------------------------------------------------------------------- //
// 工装
// --------------------------------------------------------------------------- //

const EXAMLOOP_URL =
  'https://examloop.zhihuishu.com/exam/4742270/2096891214711042048/1/5130465?examPaperId=543156525';
const EXAMLOOP_URL_ATTEMPT2 = EXAMLOOP_URL.replace('/1/5130465', '/2/5130465');

function createWindow(html: string, url = EXAMLOOP_URL) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

// --------------------------------------------------------------------------- //
// 假 GM_xmlhttpRequest（按端点路由 + 解密 secretStr 供断言）
// --------------------------------------------------------------------------- //

interface FakeCall {
  endpoint: string;
  method: string;
  url: string;
  payload: Record<string, unknown> | null;
  headers?: Record<string, string>;
  rawData?: string;
}

interface ExamApiState {
  sheetCode?: number;
  sheet?: unknown;
  questions?: Record<
    string,
    {
      questionType?: number;
      content?: string;
      optionVos?: Array<{ id: number; content?: string }>;
    }
  >;
  questionCode?: number;
  submitCode?: number;
  paperCode?: number;
  paperData?: unknown;
}

function endpointOf(url: string): string {
  const match = /zhihuishu\.com\/(?:run\/)?gateway\/t(?:\/v1)?\/([^?#]+)/.exec(url);
  return match ? match[1] : url;
}

function respondFor(call: FakeCall, state: ExamApiState): unknown {
  const payload = call.payload ?? {};
  switch (call.endpoint) {
    case 'exam/user/getExamSheetInfo':
      return { code: state.sheetCode ?? 0, message: '', data: state.sheet ?? { partSheetVos: [] } };
    case 'exam/user/openExam':
    case 'exam/user/updateUserUsedTime':
    case 'answer/saveAnswer':
      return { code: 0, message: '', data: null };
    case 'question/getExamQuestionInfo': {
      if (state.questionCode !== undefined && state.questionCode !== 0) {
        return { code: state.questionCode, message: 'err', data: null };
      }
      const qid = String(payload.questionId ?? '');
      const question = state.questions?.[qid];
      if (!question) return { code: 500, message: 'not found', data: null };
      return { code: 0, message: '', data: question };
    }
    case 'exam/user/submit':
      return { code: state.submitCode ?? 0, message: '', data: null };
    case 'stu/exam/questions-paper':
      return { code: state.paperCode ?? 200, message: '', data: state.paperData ?? null };
    case 'tch/task/task-detail-by-testId':
      return { code: 200, message: '', data: { task: { classId: 271726 } } };
    default:
      return { code: 0, message: '', data: null };
  }
}

function makeExamAdapter(state: ExamApiState = {}): { adapter: GmAdapter; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const adapter: GmAdapter = {
    getValue<T>(_key: string, fallback: T): T {
      return fallback;
    },
    setValue(): void {},
    deleteValue(): void {},
    listValues(): string[] {
      return [];
    },
    registerMenuCommand(): unknown {
      return 1;
    },
    request(details) {
      const call: FakeCall = {
        endpoint: endpointOf(details.url),
        method: (details.method ?? 'GET').toUpperCase(),
        url: details.url,
        payload: null,
        headers: details.headers,
        rawData: typeof details.data === 'string' ? details.data : undefined,
      };
      calls.push(call);
      void (async () => {
        try {
          const key = details.url.includes('kg-ai-run') ? ZHS_AI_SECRET_KEY : ZHS_EXAM_SECRET_KEY;
          if (call.method === 'POST' && call.rawData) {
            const body = JSON.parse(call.rawData) as { secretStr?: string };
            call.payload =
              ((await zhsSecretDecrypt(String(body.secretStr ?? ''), key)) as Record<
                string,
                unknown
              >) ?? null;
          } else {
            const match = /[?&]secretStr=([^&]+)/.exec(details.url);
            if (match) {
              call.payload =
                ((await zhsSecretDecrypt(decodeURIComponent(match[1]), key)) as Record<
                  string,
                  unknown
                >) ?? null;
            }
          }
        } catch {
          call.payload = null;
        }
        details.onload?.({
          status: 200,
          statusText: 'OK',
          readyState: 4,
          responseText: JSON.stringify(respondFor(call, state)),
          finalUrl: details.url,
        });
      })();
      return { abort: (): void => undefined };
    },
    pageWindow(): null {
      return null;
    },
  };
  return { adapter, calls };
}

function callsOf(calls: FakeCall[], endpoint: string): FakeCall[] {
  return calls.filter((call) => call.endpoint === endpoint);
}

// --------------------------------------------------------------------------- //
// 试卷/题目夹具（真机侦察形状：4 大题，阅读父题 + 2 子题）
// --------------------------------------------------------------------------- //

const SHEET = {
  partSheetVos: [
    {
      name: '一、单选题',
      questionSheetVos: [
        { questionId: 101, version: 1, questionType: 1, parentId: null, sort: '1', answerState: 0 },
        { questionId: 102, version: 1, questionType: 1, parentId: null, sort: '2', answerState: 0 },
      ],
    },
    {
      name: '二、多选题',
      questionSheetVos: [
        { questionId: 103, version: 1, questionType: 2, parentId: null, sort: '3', answerState: 0 },
        { questionId: 104, version: 1, questionType: 2, parentId: null, sort: '4', answerState: 0 },
      ],
    },
    {
      name: '三、判断题',
      questionSheetVos: [
        { questionId: 105, version: 1, questionType: 14, parentId: null, sort: '5', answerState: 0 },
      ],
    },
    {
      name: '四、阅读理解',
      questionSheetVos: [
        // 阅读父题：只带语篇，被 201/202 引用为 parentId → 不进答题列表
        { questionId: 200, version: 1, questionType: 1, parentId: null, sort: '14', answerState: 2 },
        { questionId: 201, version: null, questionType: 1, parentId: 200, sort: '14.01', answerState: 0 },
        { questionId: 202, version: null, questionType: 2, parentId: 200, sort: '14.02', answerState: 0 },
      ],
    },
  ],
};

function question(content: string, optionIds: number[]): { questionType: number; content: string; optionVos: Array<{ id: number; content: string }> } {
  return {
    questionType: 1,
    content,
    optionVos: optionIds.map((id, index) => ({ id, content: `<p>选项${index + 1}</p>` })),
  };
}

const QUESTIONS: ExamApiState['questions'] = {
  '101': question('<p>传输层协议是？</p>', [901, 902, 903, 904]),
  '102': question('<p>HTTP 默认端口？</p>', [905, 906, 907, 908]),
  '103': { ...question('<p>多选一</p>', [911, 912, 913]), questionType: 2 },
  '104': { ...question('<p>多选二</p>', [921, 922, 923, 924]), questionType: 2 },
  '105': { ...question('<p>判断一</p>', [931, 932]), questionType: 14 },
  '200': {
    questionType: 1,
    content: '<p><strong>Will We Run Out of Water?</strong></p><p>Passage about water resources…</p>',
    optionVos: [],
  },
  '201': question('<p class="MsoNormal">子题一</p>', [941, 942, 943, 944]),
  '202': { ...question('<p class="MsoNormal">子题二</p>', [951, 952, 953]), questionType: 2 },
};

/** AI 返回（字母制；103/104 多选、105 判断、202 多选）→ 期望选项 id。 */
const EXAM_ANSWERS: Record<string, unknown> = {
  '101': 'A',
  '102': 'B',
  '103': ['A', 'C'],
  '104': 'AC',
  '105': '对',
  '201': 'D',
  '202': 'A,B',
};

const EXPECTED_SAVES: Array<{ questionId: number; answer: string }> = [
  { questionId: 101, answer: '901' },
  { questionId: 102, answer: '906' },
  { questionId: 103, answer: '911#@#913' },
  { questionId: 104, answer: '921#@#923' },
  { questionId: 105, answer: '931' },
  { questionId: 201, answer: '944' },
  { questionId: 202, answer: '951#@#952' },
];

function makeExamAskAi(): ReturnType<typeof vi.fn> {
  return vi.fn(async (prompt: string) => {
    const out: Array<{ id: string; answer: unknown }> = [];
    for (const [id, answer] of Object.entries(EXAM_ANSWERS)) {
      if (prompt.includes(`"id":"${id}"`)) out.push({ id, answer });
    }
    return JSON.stringify(out);
  });
}

// --------------------------------------------------------------------------- //
// 1. URL 解析 / 页面识别
// --------------------------------------------------------------------------- //

describe('parseExamloopUrl', () => {
  it('parses all five URL segments as strings (19-digit courseId preserved)', () => {
    const entry = parseExamloopUrl(EXAMLOOP_URL);
    expect(entry).not.toBeNull();
    expect(entry).toEqual({
      examTestId: '4742270',
      courseId: '2096891214711042048',
      attempt: '1',
      segment4: '5130465',
      examPaperId: '543156525',
    });
    expect(typeof entry?.courseId).toBe('string');
    expect(entry?.courseId).toBe('2096891214711042048');
  });

  it('parses the /2/ attempt variant', () => {
    const entry = parseExamloopUrl(EXAMLOOP_URL_ATTEMPT2);
    expect(entry?.attempt).toBe('2');
    expect(entry?.examTestId).toBe('4742270');
  });

  it('rejects hash-route doexamination (no segmented path)', () => {
    expect(
      parseExamloopUrl(
        'https://www.zhihuishu.com/stuExamWeb.html#/webExamList/doexamination?examPaperId=543156525',
      ),
    ).toBeNull();
  });

  it('rejects an examloop URL without examPaperId', () => {
    expect(parseExamloopUrl('https://examloop.zhihuishu.com/exam/4742270/2096891214711042048/1/5130465')).toBeNull();
  });
});

describe('isExamloopExamPage', () => {
  it('detects both examloop tabs (answer page + review page)', () => {
    expect(isExamloopExamPage(null, { location: { href: EXAMLOOP_URL } } as any)).toBe(true);
    expect(isExamloopExamPage(null, { location: { href: EXAMLOOP_URL_ATTEMPT2 } } as any)).toBe(true);
  });

  it('does not fire on learnPage / plain quiz / doexamination URLs', () => {
    expect(
      isExamloopExamPage(
        null,
        {
          location: {
            href: 'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/2096891214711042048/123/271723?mapUid=x',
          },
        } as any,
      ),
    ).toBe(false);
    expect(
      isExamloopExamPage(null, { location: { href: 'https://www.yuketang.cn/v2/web/quiz/1' } } as any),
    ).toBe(false);
    expect(
      isExamloopExamPage(
        null,
        {
          location: {
            href: 'https://www.zhihuishu.com/stuExamWeb.html#/webExamList/doexamination?examPaperId=543156525',
          },
        } as any,
      ),
    ).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// 2. 加密核
// --------------------------------------------------------------------------- //

describe('zhihuishuSecret crypto core', () => {
  it('round-trips with node:crypto in both directions', async () => {
    const key = ZHS_EXAM_SECRET_KEY;
    const iv = Buffer.from('1g3qqdh4jvbskb9x', 'utf8');
    const payload = {
      examTestId: '4742270',
      examPaperId: '543156525',
      questionId: 1012058545,
      version: 1,
    };
    // node 加密 → 本实现解密
    const cipher = createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), iv);
    const nodeCipher = Buffer.concat([
      cipher.update(JSON.stringify(payload), 'utf8'),
      cipher.final(),
    ]).toString('base64');
    expect(await zhsSecretDecrypt(nodeCipher, key)).toEqual(payload);
    // 本实现加密 → node 解密
    const params = await zhsSecretEncrypt(payload, key, 1735286400123);
    const decipher = createDecipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), iv);
    const nodePlain = Buffer.concat([
      decipher.update(Buffer.from(params.secretStr, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    expect(JSON.parse(nodePlain)).toEqual(payload);
  });

  it('dateFormate truncates to seconds×1000', () => {
    expect(zhsTimestamp(1735286400999)).toBe(1735286400000);
    expect(zhsTimestamp(1735286400000)).toBe(1735286400000);
  });

  it('strips Word/MsoNormal HTML to plain text', () => {
    expect(stripExamHtml('<p>A</p><p>B&nbsp;C</p>')).toBe('A B C');
    expect(stripExamHtml('<p class="MsoNormal">子题<o:p></o:p></p>')).toBe('子题');
  });
});

// --------------------------------------------------------------------------- //
// 3. API 主路线全流程
// --------------------------------------------------------------------------- //

describe('solveExamloopPage API route', () => {
  it('runs sheet→openExam→heartbeat→questions→AI→saveAnswer→submit end to end', async () => {
    const { win, doc } = createWindow('<div id="app"></div>', EXAMLOOP_URL);
    const { adapter, calls } = makeExamAdapter({ sheet: SHEET, questions: QUESTIONS });
    const sleeps: number[] = [];
    const askAi = makeExamAskAi();
    setGmAdapterForTest(adapter);
    try {
      const result = await solveExamloopPage({
        doc,
        win,
        askAi,
        // 400ms 真实等待 × 6 次 ≈ 2.4s：心跳间隔被实现钳到 ≥1000ms，
        // 这段时间内至少触发 1 次 updateUserUsedTime。
        sleep: async (ms: number) => {
          sleeps.push(ms);
          await new Promise((resolve) => setTimeout(resolve, 400));
        },
        heartbeatMs: 10,
      });
      expect(result.outcome).toBe('done');
      expect(result.answered).toBe(7);
      expect(result.total).toBe(7);
      expect(result.route).toBe('api');
      expect(askAi).toHaveBeenCalledTimes(1);

      // ① sheet 探活先行（GET，query 含 secretStr + dateFormate）
      const sheetCall = calls[0];
      expect(sheetCall.endpoint).toBe('exam/user/getExamSheetInfo');
      expect(sheetCall.method).toBe('GET');
      expect(sheetCall.url).toContain('secretStr=');
      const dateMatch = /dateFormate=(\d+)/.exec(sheetCall.url);
      expect(dateMatch).not.toBeNull();
      expect(Number(dateMatch?.[1]) % 1000).toBe(0);

      // ② openExam（POST json body）
      const openCall = callsOf(calls, 'exam/user/openExam')[0];
      expect(openCall.method).toBe('POST');
      expect(openCall.headers?.['Content-Type']).toBe('application/json;charset=UTF-8');
      const openBody = JSON.parse(String(openCall.rawData));
      expect(typeof openBody.secretStr).toBe('string');
      expect(typeof openBody.dateFormate).toBe('number');
      expect(openCall.payload).toMatchObject({
        examTestId: '4742270',
        examPaperId: '543156525',
        courseId: '2096891214711042048',
      });

      // ③ 题目详情：7 题 + 阅读父题语篇 1 次（缓存）= 8 次
      expect(callsOf(calls, 'question/getExamQuestionInfo')).toHaveLength(8);
      // 阅读子题 version=null 透传
      const childCall = callsOf(calls, 'question/getExamQuestionInfo').find(
        (call) => String(call.payload?.questionId) === '201',
      );
      expect(childCall?.payload?.version).toBeNull();

      // ④ saveAnswer ×7：顺序、recruitId 字符串、#@# 连接、dataVos null
      const saves = callsOf(calls, 'answer/saveAnswer');
      expect(saves).toHaveLength(7);
      expect(saves.map((call) => call.payload?.questionId)).toEqual(
        EXPECTED_SAVES.map((item) => item.questionId),
      );
      for (const [index, save] of saves.entries()) {
        expect(save.payload?.recruitId).toBe('2096891214711042048');
        expect(typeof save.payload?.recruitId).toBe('string');
        expect(save.payload?.examTestId).toBe('4742270');
        expect(save.payload?.examPaperId).toBe('543156525');
        expect(save.payload?.dataVos).toBeNull();
        expect(save.payload?.answer).toBe(EXPECTED_SAVES[index].answer);
      }

      // ⑤ submit：courseType 8，aiKnlowledgeId 透传 segment4
      const submit = callsOf(calls, 'exam/user/submit')[0];
      expect(submit.method).toBe('POST');
      expect(submit.payload).toMatchObject({
        examTestId: '4742270',
        courseId: '2096891214711042048',
        courseType: 8,
        examPaperId: '543156525',
        aiKnlowledgeId: 5130465,
      });

      // ⑥ 题间 sleep 3-5s（7 题 → 6 次）
      expect(sleeps).toHaveLength(6);
      for (const ms of sleeps) {
        expect(ms).toBeGreaterThanOrEqual(3000);
        expect(ms).toBeLessThanOrEqual(5000);
      }

      // ⑦ 心跳在跑且 finally 清除
      const beats = callsOf(calls, 'exam/user/updateUserUsedTime').length;
      expect(beats).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(callsOf(calls, 'exam/user/updateUserUsedTime').length).toBe(beats);
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('retries submit with aiKnlowledgeId 0 when the first submit fails', async () => {
    const { win, doc } = createWindow('<div id="app"></div>', EXAMLOOP_URL);
    const { adapter, calls } = makeExamAdapter({ sheet: SHEET, questions: QUESTIONS, submitCode: 500 });
    setGmAdapterForTest(adapter);
    try {
      // 第一次 submit code 500 → 降 0 重试；respondFor 无法区分两次 → 用可变状态
      // （简化：submitCode 500 时两次都失败 → error 带「提交失败」）
      const result = await solveExamloopPage({
        doc,
        win,
        askAi: makeExamAskAi(),
        sleep: async () => undefined,
      });
      expect(result.outcome).toBe('error');
      expect(result.reason).toContain('提交失败');
      const submits = callsOf(calls, 'exam/user/submit');
      expect(submits).toHaveLength(2);
      expect(submits[0].payload?.aiKnlowledgeId).toBe(5130465);
      expect(submits[1].payload?.aiKnlowledgeId).toBe(0);
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('returns already_done when every sheet entry has answerState=2 (no openExam/AI/save)', async () => {
    const { win, doc } = createWindow('<div id="app"></div>', EXAMLOOP_URL);
    const doneSheet = {
      partSheetVos: SHEET.partSheetVos.map((part) => ({
        ...part,
        questionSheetVos: part.questionSheetVos.map((entry) => ({ ...entry, answerState: 2 })),
      })),
    };
    const { adapter, calls } = makeExamAdapter({ sheet: doneSheet, questions: QUESTIONS });
    const askAi = makeExamAskAi();
    setGmAdapterForTest(adapter);
    try {
      const result = await solveExamloopPage({ doc, win, askAi });
      expect(result.outcome).toBe('already_done');
      expect(result.total).toBe(7);
      expect(calls).toHaveLength(1);
      expect(calls[0].endpoint).toBe('exam/user/getExamSheetInfo');
      expect(askAi).not.toHaveBeenCalled();
      expect(callsOf(calls, 'exam/user/openExam')).toHaveLength(0);
      expect(callsOf(calls, 'answer/saveAnswer')).toHaveLength(0);
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('skips unsupported question types before openExam', async () => {
    const { win, doc } = createWindow('<div id="app"></div>', EXAMLOOP_URL);
    const sheetWithFill = {
      partSheetVos: [
        {
          questionSheetVos: [
            { questionId: 101, version: 1, questionType: 1, parentId: null, sort: '1', answerState: 0 },
            { questionId: 301, version: 1, questionType: 3, parentId: null, sort: '2', answerState: 0 },
          ],
        },
      ],
    };
    const { adapter, calls } = makeExamAdapter({ sheet: sheetWithFill, questions: QUESTIONS });
    const askAi = makeExamAskAi();
    setGmAdapterForTest(adapter);
    try {
      const result = await solveExamloopPage({ doc, win, askAi });
      expect(result.outcome).toBe('skipped_unsupported');
      expect(result.reason).toContain('未适配');
      expect(callsOf(calls, 'exam/user/openExam')).toHaveLength(0);
      expect(askAi).not.toHaveBeenCalled();
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('stops saving after the signal aborts (heartbeat timer cleared)', async () => {
    const { win, doc } = createWindow('<div id="app"></div>', EXAMLOOP_URL);
    const { adapter, calls } = makeExamAdapter({ sheet: SHEET, questions: QUESTIONS });
    const controller = new AbortController();
    setGmAdapterForTest(adapter);
    try {
      const result = await solveExamloopPage({
        doc,
        win,
        askAi: makeExamAskAi(),
        signal: controller.signal,
        sleep: async () => {
          controller.abort();
        },
        heartbeatMs: 10,
      });
      expect(result.outcome).toBe('error');
      expect(result.reason).toContain('已停止');
      expect(result.answered).toBe(1);
      expect(callsOf(calls, 'answer/saveAnswer')).toHaveLength(1);
      const beats = callsOf(calls, 'exam/user/updateUserUsedTime').length;
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(callsOf(calls, 'exam/user/updateUserUsedTime').length).toBe(beats);
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });
});

// --------------------------------------------------------------------------- //
// 4. 摊平 / 可答条目 / questions-paper
// --------------------------------------------------------------------------- //

describe('sheet flattening and answerable entries', () => {
  it('flattens parts and drops the reading parent referenced by children', () => {
    const flat = flattenSheetParts(SHEET.partSheetVos as never);
    expect(flat).toHaveLength(8);
    const answerable = answerableSheetEntries(flat);
    expect(answerable.map((entry) => entry.questionId)).toEqual([101, 102, 103, 104, 105, 201, 202]);
    expect(answerable.some((entry) => entry.questionId === 200)).toBe(false);
  });
});

describe('questions-paper (per-KP exam entry)', () => {
  it('returns already_done when masteryScore > 90 and stringifies 19-digit ids', async () => {
    const { adapter, calls } = makeExamAdapter({
      paperData: { masteryScore: 95, examTestId: 9, paperId: 8, questionNum: 10 },
    });
    const client = new ExamloopApiClient();
    setGmAdapterForTest(adapter);
    try {
      const result = await queryKnowledgeExamPaper(client, {
        courseId: '2096891214711042048',
        classId: 271726,
        knowledgeId: 5130465,
      });
      expect(result.ok).toBe(true);
      expect(knowledgeExamDecision(result)).toBe('already_done');
      const call = calls[0];
      expect(call.endpoint).toBe('stu/exam/questions-paper');
      expect(call.method).toBe('POST');
      expect(call.payload).toMatchObject({
        scMapId: '2096891214711042048',
        courseId: '271726',
        classId: '271726',
        knowledgeId: '5130465',
      });
      expect(typeof call.payload?.scMapId).toBe('string');
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('returns no_paper when data is all null (custom task) → caller falls back to URL ids', async () => {
    const { adapter } = makeExamAdapter({
      paperData: {
        masteryScore: null,
        highMasteryScore: null,
        masteryChange: null,
        examTestId: null,
        paperId: null,
        questionNum: null,
      },
    });
    const client = new ExamloopApiClient();
    setGmAdapterForTest(adapter);
    try {
      const result = await queryKnowledgeExamPaper(client, {
        courseId: '2096891214711042048',
        classId: 271726,
        knowledgeId: 5130465,
      });
      expect(result.ok).toBe(true);
      expect(knowledgeExamDecision(result)).toBe('no_paper');
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });
});

// --------------------------------------------------------------------------- //
// 5. DOM 回退路线
// --------------------------------------------------------------------------- //

const DOM_QUESTIONS = [
  {
    number: '1',
    typeText: '单选题',
    title: '下列说法正确的是？',
    badge: ['A', 'B', 'C', 'D'],
    options: ['甲选项', '乙选项', '丙选项', '丁选项'],
  },
  {
    number: '2',
    typeText: '判断题',
    title: '水能全部淡化利用吗？',
    badge: ['对', '错'],
    options: ['对', '错'],
  },
];

const SELECTED_BADGE_CLS =
  'notranslate w-[30px] h-[30px] rounded-[999px] bg-mainBg text-white border-mainBg';
const UNSELECTED_BADGE_CLS =
  'notranslate w-[30px] h-[30px] rounded-[999px] bg-white text-[#86909c] border-[#e5e6eb]';

function createDomExam(url = EXAMLOOP_URL) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div id="app">
        <header class="h-[64px] flex items-center">
          <button class="feedback-btn">错题反馈</button>
          <button class="submit-btn">提交试卷</button>
        </header>
        <div class="flex">
          <div class="question-area-content flex-1"></div>
          <div class="col-span-4">
            <div class="grid grid-cols-7 gap-[24px]">
              <button class="size-[44px]">1</button>
              <button class="size-[44px]">2</button>
            </div>
          </div>
        </div>
        <div class="el-overlay el-modal-dialog" style="display:none" aria-label="反馈错题原因（选填）">
          <div role="dialog" class="el-dialog">
            <div class="el-dialog__title">反馈错题原因（选填）</div>
            <button class="cancel-btn">取消</button>
            <button class="confirm-btn">确定</button>
          </div>
        </div>
      </div>
    </body></html>`,
    { url, pretendToBeVisual: true },
  );
  const doc = dom.window.document;
  const win = dom.window as any;
  const area = doc.querySelector('.question-area-content') as HTMLElement;
  const tiles = [...doc.querySelectorAll('.grid.grid-cols-7 > button')] as HTMLElement[];
  const overlay = doc.querySelector('.el-overlay') as HTMLElement;
  const submitBtn = doc.querySelector('.submit-btn') as HTMLButtonElement;
  const confirmBtn = doc.querySelector('.confirm-btn') as HTMLButtonElement;

  const state = {
    current: 0,
    selections: DOM_QUESTIONS.map(() => new Set<number>()),
    submitted: false,
  };

  function renderTiles(): void {
    tiles.forEach((tile, index) => {
      tile.className =
        index === state.current ? 'size-[44px] bg-mainBg text-white' : 'size-[44px]';
    });
  }

  function renderQuestion(): void {
    const q = DOM_QUESTIONS[state.current];
    area.innerHTML = `
      <h2 class="text-[24px]">一、单选题</h2>
      <div class="flex items-center mb-[16px]">
        <span>${q.number}、</span>
        <span class="text-green bg-green-bg/80">${q.typeText}</span>
        <small>（1分）</small>
      </div>
      <div class="mb-[32px]"><div><p>${q.title}</p></div></div>
      <div class="bg-[#EEF1F5]/60 rounded-[16px] p-[24px] space-y-[24px]">
        ${q.options
          .map(
            (text, index) => `
          <label class="flex items-center gap-4">
            <div class="${state.selections[state.current].has(index) ? SELECTED_BADGE_CLS : UNSELECTED_BADGE_CLS}">${q.badge[index]}</div>
            <span><p>${text}</p></span>
          </label>`,
          )
          .join('')}
      </div>`;
    [...area.querySelectorAll('label')].forEach((label, index) => {
      const badge = label.querySelector('div') as HTMLElement;
      label.addEventListener('click', () => {
        state.selections[state.current].add(index);
        badge.className = SELECTED_BADGE_CLS;
      });
    });
  }

  tiles.forEach((tile, index) => {
    tile.addEventListener('click', () => {
      state.current = index;
      renderQuestion();
      renderTiles();
    });
  });

  submitBtn.addEventListener('click', () => {
    overlay.style.display = '';
  });
  confirmBtn.addEventListener('click', () => {
    overlay.style.display = 'none';
    state.submitted = true;
    submitBtn.disabled = true;
    const banner = doc.createElement('div');
    banner.className = 'px-[32px] py-[10px] bg-[#fff7e6] text-[#8a5900]';
    banner.textContent = '试卷已提交，作答已停止。';
    doc.body.insertBefore(banner, doc.body.firstChild);
  });

  renderQuestion();
  renderTiles();
  return { win, doc, state, area, tiles };
}

function makeDomAskAi(): ReturnType<typeof vi.fn> {
  return vi.fn(async (prompt: string) => {
    const out: Array<{ id: string; answer: unknown }> = [];
    if (prompt.includes('"id":"d1"')) out.push({ id: 'd1', answer: 'B' });
    if (prompt.includes('"id":"d2"')) out.push({ id: 'd2', answer: '对' });
    return JSON.stringify(out);
  });
}

describe('examloop DOM helpers', () => {
  it('examloopOptionSelected reads Tailwind badge state and aria-checked', () => {
    const { doc } = createWindow(
      `<label class="flex items-center"><div class="w-[30px] h-[30px] rounded-[999px] bg-mainBg text-white border-mainBg">A</div><span><p>甲</p></span></label>
       <label class="flex items-center"><div class="w-[30px] h-[30px] rounded-[999px] bg-white text-[#86909c] border-[#e5e6eb]">B</div><span><p>乙</p></span></label>
       <label class="flex items-center" aria-checked="true"><div class="w-[30px] rounded-[999px] bg-white text-[#86909c]">C</div><span><p>丙</p></span></label>`,
    );
    const labels = [...doc.querySelectorAll('label')];
    expect(
      examloopOptionSelected({ element: labels[0], badge: labels[0].querySelector('div') }),
    ).toBe(true);
    expect(
      examloopOptionSelected({ element: labels[1], badge: labels[1].querySelector('div') }),
    ).toBe(false);
    expect(
      examloopOptionSelected({ element: labels[2], badge: labels[2].querySelector('div') }),
    ).toBe(true);
  });

  it('examloopTileState classifies current/answered/correct/wrong/todo', () => {
    const { doc } = createWindow(
      `<div class="grid grid-cols-7">
         <button class="size-[44px] bg-mainBg text-white">1</button>
         <button class="size-[44px] bg-mainBg/10 text-mainBg border-mainBg border">2</button>
         <button class="size-[44px] bg-green-light/10 text-green-light border-green-light/20">3</button>
         <button class="size-[44px] bg-red-light/10 text-red-light border-red-light/20">4</button>
         <button class="size-[44px]">5</button>
       </div>`,
    );
    const tiles = [...doc.querySelectorAll('button')];
    expect(examloopTileState(tiles[0])).toBe('current');
    expect(examloopTileState(tiles[1])).toBe('answered');
    expect(examloopTileState(tiles[2])).toBe('correct');
    expect(examloopTileState(tiles[3])).toBe('wrong');
    expect(examloopTileState(tiles[4])).toBe('todo');
  });
});

describe('solveExamloopPage DOM route', () => {
  it('answers via tiles, confirms the overlay dialog and submits', async () => {
    const { win, doc, state } = createDomExam();
    const { adapter, calls } = makeExamAdapter({ sheetCode: 500 });
    const askAi = makeDomAskAi();
    setGmAdapterForTest(adapter);
    try {
      const result = await solveExamloopPage({
        doc,
        win,
        askAi,
        domSettleMs: 600,
        submitVerifyMs: 3000,
      });
      expect(result.outcome).toBe('done');
      expect(result.answered).toBe(2);
      expect(result.route).toBe('dom');
      expect(state.submitted).toBe(true);
      // 两题徽章均翻转选中
      expect(state.selections[0].has(1)).toBe(true); // 题 1 → B
      expect(state.selections[1].has(0)).toBe(true); // 题 2 → 对
      // API 探活先试过（sheet code 500 → 降级）
      expect(callsOf(calls, 'exam/user/getExamSheetInfo')).toHaveLength(1);
      expect(callsOf(calls, 'exam/user/openExam')).toHaveLength(0);
      expect(askAi).toHaveBeenCalledTimes(1);
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('degrades to DOM automatically when the sheet probe fails', async () => {
    const { win, doc } = createDomExam();
    const { adapter } = makeExamAdapter({ sheetCode: 500 });
    setGmAdapterForTest(adapter);
    try {
      const result = await solveExamloopPage({
        doc,
        win,
        askAi: makeDomAskAi(),
        domSettleMs: 600,
        submitVerifyMs: 3000,
      });
      expect(result.outcome).toBe('done');
      expect(result.route).toBe('dom');
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('returns already_done from the 试卷已提交 banner', async () => {
    const { win, doc } = createDomExam();
    const banner = doc.createElement('div');
    banner.className = 'px-[32px] py-[10px] bg-[#fff7e6] text-[#8a5900]';
    banner.textContent = '试卷已提交，作答已停止。';
    doc.body.insertBefore(banner, doc.body.firstChild);
    const askAi = makeDomAskAi();
    setGmAdapterForTest(makeExamAdapter({ sheetCode: 500 }).adapter);
    try {
      const result = await solveExamloopPage({ doc, win, askAi });
      expect(result.outcome).toBe('already_done');
      expect(result.reason).toContain('横幅');
      expect(askAi).not.toHaveBeenCalled();
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });

  it('zhidao adapter routes examloop pages to solveExamloopPage before examGuard', async () => {
    const { win, doc, state } = createDomExam();
    setGmAdapterForTest(makeExamAdapter({ sheetCode: 500 }).adapter);
    try {
      const result = (await zhidaoPlatform.solveCurrentPage!({
        doc,
        win,
        task: null,
        askAi: makeDomAskAi(),
      })) as ExamloopSolveResult;
      expect(result.outcome).toBe('done');
      expect(result.route).toBe('dom');
      expect(state.submitted).toBe(true);
    } finally {
      setGmAdapterForTest(null);
      resetGmMemoryForTest();
    }
  });
});