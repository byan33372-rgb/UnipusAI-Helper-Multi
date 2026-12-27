/**
 * 智慧树 AI 智慧课程「文档/外链叶」API 分诊与批量标记完成测试。
 *
 * 覆盖：learnPage URL / active 叶子 data 属性定位 ID、resourcesDataType 分桶
 * （d6/d12/d23channel 区分）、全外链 API 快路径（completed+study 载荷断言、
 * 19 位 ID 字符串化、watchUId:1）、already_done 双源、含视频桶交回播放路线、
 * completed 200 但 studyStatus 滞后翻转 → done 不伪 already_done、
 * list 失败/DOM 兜底逐卡点击、linkPlatform unknown 分支集成（done /
 * 回归 skipped_unsupported / 媒体晚到仍走 video / 视频桶不被 triage 抢走）。
 */

// @ts-expect-error jsdom 不附带 TypeScript 声明（与其它测试一致）
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';

import { resetGmMemoryForTest, setGmAdapterForTest, type GmAdapter } from '../src/core/gm';
import { ZHS_AI_SECRET_KEY, zhsSecretDecrypt } from '../src/platforms/zhihuishuSecret';
import {
  bucketResourceDetail,
  parseLearnPageLeafUrl,
  resolveDocLeafIds,
  triageDocumentLeaf,
  type DocTriageDecision,
} from '../src/platforms/docTriage';
import { zhidaoPlatform } from '../src/platforms/zhidao';

// --------------------------------------------------------------------------- //
// 工装
// --------------------------------------------------------------------------- //

const COURSE_ID = '2096891214711042048';
const KNOWLEDGE_ID = '2004823913892900864';
const CLASS_ID = '271723';
const LEARN_PAGE_URL =
  `https://ai-smart-course-student-pro.zhihuishu.com/learnPage/${COURSE_ID}/${KNOWLEDGE_ID}/${CLASS_ID}?mapUid=1234567890123456`;
/** 短位占位夹具（rc 校准测试同款）：host 是 learnPage 族但 ID 位数不足。 */
const SHORT_ID_LEARN_URL =
  'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/11111111/22222222/271723?mapUid=3333333333333333';

function createWindow(html: string, url = LEARN_PAGE_URL) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  return { win: dom.window as any, doc: dom.window.document as unknown as Document };
}

/** 真机侦察形状的资源条目（resourcesDetail + studyStatus）。 */
function resource(
  resourcesDataType: number,
  resourcesType: number,
  options: { uid?: string; name?: string; studyStatus?: number; channel?: number } = {},
) {
  return {
    resourcesDetail: {
      resourcesUid: options.uid ?? '2096891231815413906',
      resourcesName: options.name ?? `资源 ${options.uid ?? 'x'}`,
      resourcesType,
      resourcesDataType,
      ...(options.channel !== undefined ? { channel: options.channel } : {}),
    },
    studyStatus: options.studyStatus ?? 0,
  };
}

const noSleep = async (): Promise<void> => {};

afterEach(() => {
  setGmAdapterForTest(null);
  resetGmMemoryForTest();
});

// --------------------------------------------------------------------------- //
// 假 GM_xmlhttpRequest（按端点路由 + 解密 secretStr 供断言）
// --------------------------------------------------------------------------- //

interface FakeCall {
  endpoint: string;
  method: string;
  url: string;
  payload: Record<string, unknown> | null;
}

interface DocApiState {
  /** list-knowledge-resource 响应 code（默认 200）。 */
  listCode?: number;
  /** 首拉资源列表。 */
  resourceList?: unknown[];
  /** 标记后重拉的列表（默认同 resourceList）。 */
  afterList?: unknown[];
  /** completed 响应 code（默认 200）。 */
  completedCode?: number;
  /** course-basic：studyProgress（null → 请求失败）。 */
  basicProgress?: number | null;
  /** 首拉 list 时的副作用（如挂载迟到视频）。 */
  onFirstList?: (call: FakeCall) => void;
}

function endpointOf(url: string): string {
  const match = /zhihuishu\.com\/run\/gateway\/t\/([^?#]+)/.exec(url);
  return match ? match[1] : url;
}

function respondFor(call: FakeCall, state: DocApiState, listCount: number): unknown {
  switch (call.endpoint) {
    case 'stu/resources/list-knowledge-resource': {
      const list =
        listCount <= 1 ? (state.resourceList ?? []) : (state.afterList ?? state.resourceList ?? []);
      return { code: state.listCode ?? 200, message: '', data: { resourceList: list } };
    }
    case 'stu/studyRecord/completed':
      return { code: state.completedCode ?? 200, message: '', data: null };
    case 'stu/studyRecord/study':
      return { code: 200, message: '', data: null };
    case 'stu/knowledge-study/course-basic':
      if (state.basicProgress === null) return { code: 500, message: 'err', data: null };
      return {
        code: 200,
        message: '',
        data: {
          cakeThemeList: [
            {
              knowledgeList: [
                {
                  knowledgeId: KNOWLEDGE_ID,
                  knowledgeName: 'New York and Florida',
                  studyProgress: state.basicProgress ?? 100,
                  masteryPercentage: 100,
                  masteryState: 2,
                },
              ],
            },
          ],
        },
      };
    default:
      return { code: 200, message: '', data: null };
  }
}

function makeDocAdapter(state: DocApiState = {}): { adapter: GmAdapter; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  let listCount = 0;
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
      };
      calls.push(call);
      void (async () => {
        try {
          if (call.method === 'POST' && typeof details.data === 'string') {
            const body = JSON.parse(details.data) as { secretStr?: string };
            call.payload =
              ((await zhsSecretDecrypt(String(body.secretStr ?? ''), ZHS_AI_SECRET_KEY)) as Record<
                string,
                unknown
              >) ?? null;
          }
        } catch {
          call.payload = null;
        }
        if (call.endpoint === 'stu/resources/list-knowledge-resource') {
          listCount += 1;
          if (listCount === 1) state.onFirstList?.(call);
        }
        details.onload?.({
          status: 200,
          statusText: 'OK',
          readyState: 4,
          responseText: JSON.stringify(respondFor(call, state, listCount)),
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

/** 分诊选项：假 sleep（记录间隔）走默认 gmRequestPromise → 测试 adapter。 */
function triageOptions(
  context: { doc: Document; win: any },
  extra: Partial<Parameters<typeof triageDocumentLeaf>[0]> = {},
): Parameters<typeof triageDocumentLeaf>[0] {
  return {
    doc: context.doc,
    win: context.win,
    sleep: noSleep,
    intervalMs: 1200,
    domSettleMs: 50,
    ...extra,
  };
}

// --------------------------------------------------------------------------- //
// ID 定位
// --------------------------------------------------------------------------- //

describe('docTriage · 课程/叶子 ID 定位', () => {
  it('parses the learnPage deep link with 19-digit string ids', () => {
    const parsed = parseLearnPageLeafUrl(LEARN_PAGE_URL);
    expect(parsed).toEqual({ courseId: COURSE_ID, knowledgeId: KNOWLEDGE_ID, classId: CLASS_ID });
    // 19 位不丢精度（Number 转换会截断 → 与字符串不等）
    expect(parsed!.courseId).not.toBe(String(Number(parsed!.courseId)));
    expect(
      parseLearnPageLeafUrl('https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1'),
    ).toBeNull();
    // 短位占位（校准夹具 8 位）不算可解析
    expect(parseLearnPageLeafUrl(SHORT_ID_LEARN_URL)).toBeNull();
  });

  it('resolves ids from the url first, then active-leaf data attributes', () => {
    const fromUrl = createWindow('<div class="section-item-collapse-info active">Blind Dates</div>');
    expect(resolveDocLeafIds(fromUrl.doc, fromUrl.win)).toEqual({
      courseId: COURSE_ID,
      knowledgeId: KNOWLEDGE_ID,
      classId: CLASS_ID,
      source: 'url',
    });

    // URL 无 ID（仅 host + mapUid）→ active 叶子 data 属性兜底
    const fromLeaf = createWindow(
      `<div class="section-item-collapse-info active"
            data-course-id="${COURSE_ID}"
            data-knowledge-id="${KNOWLEDGE_ID}"
            data-class-id="${CLASS_ID}">New York and Florida</div>`,
      'https://ai-smart-course-student-pro.zhihuishu.com/learnPage?mapUid=1234567890123456',
    );
    expect(resolveDocLeafIds(fromLeaf.doc, fromLeaf.win)).toEqual({
      courseId: COURSE_ID,
      knowledgeId: KNOWLEDGE_ID,
      classId: CLASS_ID,
      source: 'active-leaf',
    });

    // 两处都取不到 → null（not_ready，不猜）：URL 无 ID 且叶子无 data 属性
    const nowhere = createWindow(
      '<div class="section-item-collapse-info active">Blind Dates</div>',
      'https://ai-smart-course-student-pro.zhihuishu.com/learnPage?mapUid=1234567890123456',
    );
    expect(resolveDocLeafIds(nowhere.doc, nowhere.win)).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// 分桶
// --------------------------------------------------------------------------- //

describe('docTriage · resourcesDataType 分桶', () => {
  it('buckets mixed resources by data type and channel', () => {
    expect(bucketResourceDetail({ resourcesDataType: 6, resourcesType: 1 })).toBe('external');
    expect(bucketResourceDetail({ resourcesDataType: 12, resourcesType: 2 })).toBe('external');
    // d23：channel=7 非外链；channel≠7 或无 channel 字段 → 外链
    expect(bucketResourceDetail({ resourcesDataType: 23, resourcesType: 1, channel: 7 })).toBe('other');
    expect(bucketResourceDetail({ resourcesDataType: 23, resourcesType: 1, channel: 3 })).toBe('external');
    expect(bucketResourceDetail({ resourcesDataType: 23, resourcesType: 1 })).toBe('external');
    expect(bucketResourceDetail({ resourcesDataType: 1, resourcesType: 2 })).toBe('text');
    expect(bucketResourceDetail({ resourcesDataType: 4, resourcesType: 1 })).toBe('office');
    expect(bucketResourceDetail({ resourcesDataType: 3, resourcesType: 1 })).toBe('video');
    expect(bucketResourceDetail({ resourcesDataType: 2, resourcesType: 2 })).toBe('video');
    expect(bucketResourceDetail(null)).toBe('other');
  });

  it('reports bucket counts on the decision for a mixed list', async () => {
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(6, 1, { uid: '111', name: 'wikihow' }),
        resource(6, 1, { uid: '222', name: 'bilibili' }),
        resource(1, 2, { uid: '333', name: 'Text A' }),
        resource(4, 1, { uid: '444', name: 'Text A & Text B.pdf' }),
        resource(3, 1, { uid: '555', name: '视频' }),
      ],
    });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('video');
    expect(decision.buckets).toEqual({ external: 2, text: 1, office: 1, video: 1, other: 0 });
    // 视频桶优先：不标记任何资源
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(0);
  });
});

// --------------------------------------------------------------------------- //
// API 分诊主流程
// --------------------------------------------------------------------------- //

describe('docTriage · API 分诊与批量标记', () => {
  it('marks an all-external leaf via completed+study with string ids', async () => {
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(6, 1, { uid: '2096891231815413906', name: 'wikihow' }),
        resource(12, 2, { uid: '2096891231815413907', name: 'bilibili' }),
      ],
      afterList: [
        resource(6, 1, { uid: '2096891231815413906', studyStatus: 1 }),
        resource(12, 2, { uid: '2096891231815413907', studyStatus: 1 }),
      ],
    });
    setGmAdapterForTest(adapter);
    const slept: number[] = [];
    const decision: DocTriageDecision = await triageDocumentLeaf(
      triageOptions(context, {
        sleep: async (ms) => {
          slept.push(ms);
        },
      }),
    );
    expect(decision.kind).toBe('done');
    expect(decision.reason).toContain('复查全部 studyStatus=1');

    const completed = callsOf(calls, 'stu/studyRecord/completed');
    expect(completed).toHaveLength(2);
    expect(completed[0].payload).toEqual({
      courseId: COURSE_ID,
      knowledgeId: KNOWLEDGE_ID,
      classId: CLASS_ID,
      resourcesUid: '2096891231815413906',
      watchUId: 1,
    });
    expect(completed[1].payload).toMatchObject({ resourcesUid: '2096891231815413907' });
    // 19 位 ID 全程字符串（JSON 往返不丢精度）
    for (const call of completed) {
      expect(typeof call.payload!.courseId).toBe('string');
      expect(typeof call.payload!.knowledgeId).toBe('string');
      expect(typeof call.payload!.classId).toBe('string');
      expect(call.payload!.courseId).toBe(COURSE_ID);
      expect(call.payload!.watchUId).toBe(1);
    }
    // 伴 study 上报（外链点击同构）
    const study = callsOf(calls, 'stu/studyRecord/study');
    expect(study).toHaveLength(2);
    expect(study[0].payload).toEqual({
      courseId: COURSE_ID,
      resourceId: '2096891231815413906',
      knowledgeId: KNOWLEDGE_ID,
      source: 1,
      studyFileType: 2,
    });
    // 间隔 1-2s：两个资源之间睡一次（末个不睡）
    expect(slept).toEqual([1200]);
  });

  it('returns already_done when every resource is st1 (course-basic 100)', async () => {
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(6, 1, { uid: '111', studyStatus: 1 }),
        resource(1, 2, { uid: '222', studyStatus: 1 }),
      ],
    });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('already_done');
    expect(decision.reason).toContain('100');
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(0);
    expect(callsOf(calls, 'stu/studyRecord/study')).toHaveLength(0);
    expect(callsOf(calls, 'stu/knowledge-study/course-basic')).toHaveLength(1);
  });

  it('routes every gateway request through the stu/ service prefix', async () => {
    // 真机 404 根因（rc.18 路径修复）：AI 族网关路径漏了 stu/ 服务前缀
    // （fuckZHS 实证 run/gateway/t/stu/resources/list-knowledge-resource），
    // 整族 404 → code -1 → 永远降级 DOM 兜底。钉住前缀防路径漂移。
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(6, 1, { uid: '2096891231815413906', name: 'wikihow' }),
        resource(1, 2, { uid: '222', studyStatus: 1 }),
      ],
      afterList: [
        resource(6, 1, { uid: '2096891231815413906', studyStatus: 1 }),
        resource(1, 2, { uid: '222', studyStatus: 1 }),
      ],
    });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('done');
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const call of calls) {
      expect(call.url).toMatch(/kg-ai-run\.zhihuishu\.com\/run\/gateway\/t\/stu\//);
    }
  });

  it('falls back to resource-level already_done when course-basic fails', async () => {
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [resource(6, 1, { uid: '111', studyStatus: 1 })],
      basicProgress: null,
    });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('already_done');
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(0);
  });

  it('hands a video-bearing leaf back to the playback route', async () => {
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(3, 1, { uid: '555', name: '课程视频' }),
        resource(6, 1, { uid: '111' }),
        resource(6, 1, { uid: '222' }),
      ],
    });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('video');
    expect(decision.buckets?.video).toBe(1);
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(0);
  });

  it('reports done with a lag note when completed 200 but studyStatus never flips', async () => {
    const context = createWindow('<div>New York and Florida</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(6, 1, { uid: '2096891231815413906' }),
        resource(6, 1, { uid: '2096891231815413907' }),
      ],
      // 重拉仍 st0（站方 completed 200 OK×3 后 40 分钟未翻的实证）
      afterList: [
        resource(6, 1, { uid: '2096891231815413906', studyStatus: 0 }),
        resource(6, 1, { uid: '2096891231815413907', studyStatus: 0 }),
      ],
    });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('done');
    expect(decision.reason).toContain('滞后');
    expect(decision.reason).not.toContain('already');
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(2);
  });

  it('skips without guessing when the list API fails and no cards exist', async () => {
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({ listCode: 500 });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('skipped');
    expect(decision.reason).toContain('list-knowledge-resource');
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(0);
  });

  it('is not_ready (no network) when leaf ids cannot be resolved', async () => {
    const context = createWindow('<div>Blind Dates</div>', SHORT_ID_LEARN_URL);
    const { adapter, calls } = makeDocAdapter({ resourceList: [resource(6, 1, { uid: '111' })] });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('not_ready');
    expect(calls).toHaveLength(0);
  });

  it('skips when every completed report fails', async () => {
    const context = createWindow('<div>Blind Dates</div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [resource(6, 1, { uid: '111' }), resource(6, 1, { uid: '222' })],
      completedCode: 500,
    });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('skipped');
    expect(decision.reason).toContain('全部失败');
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(2);
    expect(callsOf(calls, 'stu/studyRecord/study')).toHaveLength(0);
  });

  it('is not_applicable outside zhihuishu learn hosts', async () => {
    const context = createWindow('<div>课件</div>', 'https://www.yuketang.cn/v2/web/course/1');
    const { adapter, calls } = makeDocAdapter({});
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('not_applicable');
    expect(calls).toHaveLength(0);
  });
});

// --------------------------------------------------------------------------- //
// DOM 兜底
// --------------------------------------------------------------------------- //

describe('docTriage · DOM 兜底', () => {
  it('clicks every .resources-list card when the list API is unavailable', async () => {
    const context = createWindow(`
      <div class="resources-list">
        <div class="video-wrap"><div class="video-img-bg"><img class="video-image" src="a.png"></div><div class="video-info"><h5 class="video-title">wikihow</h5></div></div>
        <div class="video-wrap"><div class="video-img-bg"><img class="video-image" src="b.png"></div><div class="video-info"><h5 class="video-title">bilibili</h5></div></div>
        <div class="video-wrap"><div class="video-img-bg"><img class="video-image" src="c.png"></div><div class="video-info"><h5 class="video-title">librarytechnology</h5></div></div>
        <div class="video-wrap"><div class="video-img-bg"><img class="video-image" src="d.png"></div><div class="video-info"><h5 class="video-title">新链接</h5></div></div>
      </div>`,
    );
    let clicks = 0;
    context.doc.querySelectorAll('.resources-list > *').forEach((card) => {
      card.addEventListener('click', () => {
        clicks += 1;
      });
    });
    const { adapter, calls } = makeDocAdapter({ listCode: 500 });
    setGmAdapterForTest(adapter);
    const decision = await triageDocumentLeaf(triageOptions(context));
    expect(decision.kind).toBe('done');
    expect(decision.reason).toContain('DOM 兜底');
    expect(decision.reason).toContain('4');
    expect(clicks).toBe(4);
    // API 不可用 → 无 completed 调用（点击由站方处理发上报）
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(0);
  });
});

// --------------------------------------------------------------------------- //
// linkPlatform 集成
// --------------------------------------------------------------------------- //

/** unknown 叶夹具：无媒体、无题、无 document 类名（8s 重推后仍 unknown）。 */
const UNKNOWN_LEAF_HTML = `
  <div class="learn-page-main">
    <div class="middle-section">
      <div class="preview-section">
        <div class="preview-content"><div class="empty-previewType">请点击知识点资源学习～</div></div>
      </div>
    </div>
  </div>`;

describe('linkPlatform · unknown 叶文档分诊集成', () => {
  it('routes an unknown learnPage leaf to triage and reports done', async () => {
    const context = createWindow(UNKNOWN_LEAF_HTML);
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(6, 1, { uid: '2096891231815413906' }),
        resource(6, 1, { uid: '2096891231815413907' }),
      ],
      afterList: [
        resource(6, 1, { uid: '2096891231815413906', studyStatus: 1 }),
        resource(6, 1, { uid: '2096891231815413907', studyStatus: 1 }),
      ],
    });
    setGmAdapterForTest(adapter);
    const result = await zhidaoPlatform.solveCurrentPage!({
      doc: context.doc,
      win: context.win,
      task: null,
    });
    expect(result.outcome).toBe('done');
    expect(result.reason).toContain('文档分诊');
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(2);
  }, 15_000);

  it('triages a doc leaf mis-inferred as quiz instead of skipping', async () => {
    // 文档叶资源卡/预览区命中 WEAK quiz 类 → inferTaskKind=quiz；docTriage 适用
    // 的 learnPage 页先分诊：文档桶 → 标记完成（真机 Blind Dates 叶的竞态回归）
    const context = createWindow(`${UNKNOWN_LEAF_HTML}<div class="question-area">答案区</div>`);
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(6, 1, { uid: '2096891231815413906' }),
        resource(6, 1, { uid: '2096891231815413907' }),
      ],
      afterList: [
        resource(6, 1, { uid: '2096891231815413906', studyStatus: 1 }),
        resource(6, 1, { uid: '2096891231815413907', studyStatus: 1 }),
      ],
    });
    setGmAdapterForTest(adapter);
    const result = await zhidaoPlatform.solveCurrentPage!({
      doc: context.doc,
      win: context.win,
      task: null,
    });
    expect(result.outcome).toBe('done');
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(2);
  }, 15_000);

  it('keeps the original skipped_unsupported reason off learnPage hosts', async () => {
    const context = createWindow('<div>未识别内容</div>', 'https://studyvideoh5.zhihuishu.com/stuStudy?recruitAndCourseId=1');
    const { adapter, calls } = makeDocAdapter({});
    setGmAdapterForTest(adapter);
    const result = await zhidaoPlatform.solveCurrentPage!({
      doc: context.doc,
      win: context.win,
      task: null,
    });
    expect(result.outcome).toBe('skipped_unsupported');
    expect(result.reason).toContain('未识别的任务类型');
    expect(calls).toHaveLength(0);
  }, 15_000);

  it('still plays a late-mounted video instead of triaging', async () => {
    // 8s 重推窗口内视频晚到 → kind=video，不进 triage（零 API 调用）
    const context = createWindow('<div id="slot"></div>');
    const video = context.doc.createElement('video');
    video.setAttribute('src', 'https://wsvideo.example.com/a.mp4');
    setTimeout(() => {
      context.doc.getElementById('slot')!.appendChild(video);
      setTimeout(() => video.dispatchEvent(new context.win.Event('ended')), 700);
    }, 600);
    const { adapter, calls } = makeDocAdapter({ resourceList: [resource(6, 1, { uid: '111' })] });
    setGmAdapterForTest(adapter);
    const result = await zhidaoPlatform.solveCurrentPage!({
      doc: context.doc,
      win: context.win,
      task: null,
    });
    expect(result.outcome).toBe('done');
    expect(calls).toHaveLength(0);
  }, 15_000);

  it('lets a video-bucket triage result fall back to playback, not marking', async () => {
    // triage 命中视频桶 → linkPlatform 交回 playMediaToEnd；
    // 视频在首拉 list 时挂进 DOM（模拟资源面板随分诊渲染）
    const context = createWindow('<div id="slot"></div>');
    const { adapter, calls } = makeDocAdapter({
      resourceList: [
        resource(3, 1, { uid: '555', name: '课程视频' }),
        resource(6, 1, { uid: '111' }),
      ],
      onFirstList: () => {
        const video = context.doc.createElement('video');
        video.setAttribute('src', 'https://wsvideo.example.com/a.mp4');
        context.doc.getElementById('slot')!.appendChild(video);
        setTimeout(() => video.dispatchEvent(new context.win.Event('ended')), 500);
      },
    });
    setGmAdapterForTest(adapter);
    const result = await zhidaoPlatform.solveCurrentPage!({
      doc: context.doc,
      win: context.win,
      task: null,
    });
    expect(result.outcome).toBe('done');
    // triage 跑过（list 拉过）但没抢走标记
    expect(callsOf(calls, 'stu/resources/list-knowledge-resource').length).toBeGreaterThanOrEqual(1);
    expect(callsOf(calls, 'stu/studyRecord/completed')).toHaveLength(0);
  }, 15_000);
});