/**
 * 智慧树 AI 智慧课程「文档/外链叶」API 分诊与批量标记完成。
 *
 * 背景（真机侦察 2026-12-27 实证）：AI 课程知识点的资源叶里有一类「文档叶」——
 * 资源恰好全是外链（resourcesDataType 6 / 12 / 23 且 channel≠7），页面既无
 * `<video>` 也无可识别题型，linkPlatform 8s 懒加载重推后 kind 仍 unknown，
 * 此前只会「未识别的任务类型」跳过。本模块在 unknown 落点前做 API 分诊：
 *
 * - `resources/list-knowledge-resource` 拉资源列表，按 resourcesDataType 分桶：
 *   外链（d6 / d12 / d23且channel≠7）、文本（d1）、pdf·ppt（d4）、视频（d3/d2）；
 * - 全外链（或混文本/office 且无视频）→ 逐资源 POST `studyRecord/completed`
 *   {courseId, classId, knowledgeId, resourcesUid, watchUId:1}（与站方
 *   PreviewModal `statusUpload()` / learningPageWrap `Ht()` 同构，PoC 200 实证）
 *   并伴 `studyRecord/study` {resourceId, source:1, studyFileType:2}；
 * - 含视频桶 → 交回现有 playMediaToEnd 播放路线；
 * - 完成判定双源：批量后重拉列表，全 st1 → done（勾亮）；completed 全 200 但
 *   studyStatus 未翻 → done（reason 注明「服务端已收，UI 勾可能滞后」——
 *   站方自己的 completed 200 OK×3 后 40 分钟未翻的实证，不以勾为准）；
 * - API 不可用（list 请求失败）→ DOM 兜底：`.resources-list > *` 逐个
 *   el.click()（同样触发 completed+study 两请求；window.open 被拦无妨）。
 *
 * 加密/请求形（zhihuishuSecret，AI 族）：AES-128-CBC，AI_KEY，POST JSON
 * `{secretStr, dateFormate}`，响应 code===200 为成功。
 *
 * 坑位（侦察实证）：
 * - 19 位 courseId/knowledgeId 必须字符串（Number 丢精度 → 500）；classId
 *   统一字符串（站方传字符串、PoC 传数字均 200，边界未测）；
 * - KP 级 studyProgress 与资源级 studyStatus 解耦（58/58 KP=100 但 83 资源
 *   st0）：外链不计入「必学 N/M」，批量标记是机会性补全而非完成度阻塞项；
 * - knowledgeId 首选 learnPage URL（`learnPage/{courseId}/{knowledgeId}/{classId}`，
 *   PoC 破解）；次选 active 叶子 `.section-item-collapse-info.active` 的 data
 *   属性（属性名真机未确认，按名称模糊匹配 15+ 位数字）；取不到 → not_ready，
 *   不猜。
 */

import type { Logger } from '../core/logger';
import { safeClick } from '../browser/domUtils';
import { gmRequestPromise, type GmHttpResponse } from '../core/gm';
import { currentHref, hostOf, pathOf } from './url';
import { ZHS_AI_SECRET_KEY, zhsSecretEncrypt } from './zhihuishuSecret';

// --------------------------------------------------------------------------- //
// 常量与类型
// --------------------------------------------------------------------------- //

/**
 * AI 课程族网关（kg-ai-run，AI 密钥；examloopApi 同族）。
 * 路径必须带 `stu/` 服务前缀（fuckZHS 实证 + 真机 404→200 校准）：
 * 漏前缀时网关回 404（无 code 字段 → aiRequest 归一为 code -1）。
 */
const AI_BASE = 'https://kg-ai-run.zhihuishu.com/run/gateway/t';
const DEFAULT_TIMEOUT_MS = 20000;
/** completed 上报间隔（侦察建议 1-2s）。 */
const DEFAULT_INTERVAL_MS = 1500;
/** DOM 兜底点击后等待页面发出 completed/study 的时间。 */
const DEFAULT_DOM_SETTLE_MS = 1200;

/** learnPage 深链：`/learnPage/{courseId}/{knowledgeId}/{classId}`（19 位 ID 全数字）。 */
const LEARN_PAGE_RE = /learnPage\/(\d{15,})\/(\d{15,})\/(\d{2,})/;
/** courseId/knowledgeId 最小位数（真机 19 位；8 位占位夹具视为取不到）。 */
const LONG_ID_RE = /^\d{15,}$/;
const CLASS_ID_RE = /^\d{2,}$/;

export interface DocLeafIds {
  /** 19 位课程 ID，字符串（防精度丢失）。 */
  courseId: string;
  /** 19 位知识点 ID，字符串。 */
  knowledgeId: string;
  /** 课程族 ID，字符串（真机 '271723'）。 */
  classId: string;
  source: 'url' | 'active-leaf';
}

/** 资源分桶（resourcesDataType 主导，2026-12 全课普查实证）。 */
export type DocResourceBucket =
  /** 外链（d6 / d12 / d23且channel≠7）：点卡即 completed。 */
  | 'external'
  /** 文本（t2/d1）。 */
  | 'text'
  /** pdf·ppt（t1/d4，officeView 抽屉预览）。 */
  | 'office'
  /** 视频（t1/d3 或 t2/d2 课程视频）→ 播放路线。 */
  | 'video'
  /** 其余（含 d23且channel=7 等）：不标记。 */
  | 'other';

export interface DocResourceEntry {
  uid: string;
  name: string;
  bucket: DocResourceBucket;
  /** 资源级完成状态（list-knowledge-resource studyStatus）。 */
  studyStatus: number;
}

export interface DocTriageOptions {
  doc?: Document | null;
  win?: Window | null;
  signal?: AbortSignal;
  logger?: Logger;
  /** 注入传输层（测试假 GM_xmlhttpRequest）；默认 gmRequestPromise。 */
  request?: DocTriageTransport;
  /** completed 间隔（默认 1500ms；测试可注入记录/跳过）。 */
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  /** DOM 兜底点击后的等待（默认 1200ms）。 */
  domSettleMs?: number;
  timeoutMs?: number;
}

export type DocTriageTransport = (details: GmRequestDetails) => Promise<GmHttpResponse>;

export type DocTriageKind =
  /** 命中视频桶 → 交回 playMediaToEnd。 */
  | 'video'
  /** 批量标记完成（或 DOM 兜底点击）→ done。 */
  | 'done'
  /** 资源级已全 st1 → already_done。 */
  | 'already_done'
  /** 中止/传输错误。 */
  | 'error'
  /** 智慧树 learnPage 族但 courseId/knowledgeId/classId 取不到（不猜）。 */
  | 'not_ready'
  /** API 与 DOM 双路都不可用 → skipped_unsupported。 */
  | 'skipped'
  /** 非智慧树 learnPage 页面（雨课堂/共享课等）→ 原「未识别的任务类型」。 */
  | 'not_applicable';

export interface DocTriageDecision {
  kind: DocTriageKind;
  reason: string;
  /** 分桶计数（诊断用；not_applicable/not_ready 时为 null）。 */
  buckets?: Record<DocResourceBucket, number> | null;
}

// --------------------------------------------------------------------------- //
// 定位课程/叶子 ID
// --------------------------------------------------------------------------- //

/** 解析 learnPage 深链 URL；非深链返回 null。 */
export function parseLearnPageLeafUrl(href: string): Omit<DocLeafIds, 'source'> | null {
  const match = LEARN_PAGE_RE.exec(String(href ?? ''));
  if (!match) return null;
  return { courseId: match[1], knowledgeId: match[2], classId: match[3] };
}

/**
 * 该页是否是 docTriage 适用的 learnPage 文档叶页（URL 带 courseId/knowledgeId/classId 三段）。
 * 文档叶页没有可见媒体，「处理当前页 / 仅挂当前页 / 混合续跑」的门禁靠它放行。
 */
export function isDocTriageApplicable(doc: Document | null, win: Window | null): boolean {
  void doc;
  return parseLearnPageLeafUrl(currentHref(win)) !== null;
}

/**
 * active 叶子的 data 属性兜底：属性名真机未确认（侦察只用了标题/状态选择器），
 * 按「值 = 15+ 位数字 + 属性名含 course/knowledge/node/class」模糊归类。
 */
function activeLeafDocIds(doc: Document | null): Partial<DocLeafIds> {
  let element: Element | null = null;
  try {
    element = doc?.querySelector('.section-item-collapse-info.active') ?? null;
  } catch {
    return {};
  }
  if (!element) return {};
  const out: { courseId?: string; knowledgeId?: string; classId?: string } = {};
  for (const attr of [...element.attributes]) {
    const value = String(attr.value ?? '').trim();
    const name = attr.name.toLowerCase();
    // course/knowledge 族 15+ 位；class 族 2+ 位（真机 classId '271723' 仅 6 位）
    if (/knowledge|node/.test(name)) {
      if (LONG_ID_RE.test(value)) out.knowledgeId ??= value;
    } else if (/course|scmap/.test(name)) {
      if (LONG_ID_RE.test(value)) out.courseId ??= value;
    } else if (/class/.test(name)) {
      if (CLASS_ID_RE.test(value)) out.classId ??= value;
    }
  }
  return out;
}

/**
 * 定位当前叶子的 courseId/knowledgeId/classId：learnPage URL 首选，
 * active 叶子 data 属性次之；任一缺失 → null（调用方 not_ready，不猜）。
 */
export function resolveDocLeafIds(
  doc: Document | null,
  win: Window | null,
): DocLeafIds | null {
  const fromUrl = parseLearnPageLeafUrl(currentHref(win));
  const fromLeaf = activeLeafDocIds(doc);
  const courseId =
    fromUrl?.courseId && LONG_ID_RE.test(fromUrl.courseId)
      ? fromUrl.courseId
      : fromLeaf.courseId && LONG_ID_RE.test(fromLeaf.courseId)
        ? fromLeaf.courseId
        : '';
  const knowledgeId =
    fromUrl?.knowledgeId && LONG_ID_RE.test(fromUrl.knowledgeId)
      ? fromUrl.knowledgeId
      : fromLeaf.knowledgeId && LONG_ID_RE.test(fromLeaf.knowledgeId)
        ? fromLeaf.knowledgeId
        : '';
  const classId =
    fromUrl?.classId && CLASS_ID_RE.test(fromUrl.classId)
      ? fromUrl.classId
      : fromLeaf.classId && CLASS_ID_RE.test(fromLeaf.classId)
        ? fromLeaf.classId
        : '';
  if (!courseId || !knowledgeId || !classId) return null;
  return {
    courseId,
    knowledgeId,
    classId,
    source: fromUrl ? 'url' : 'active-leaf',
  };
}

/** 智慧树 learnPage 族宿主（AI 智慧课程 / polymas 教学中心同族域）。 */
function isZhihuishuLearnHost(host: string): boolean {
  return host.endsWith('zhihuishu.com') || host.endsWith('polymas.com');
}

// --------------------------------------------------------------------------- //
// 资源分桶
// --------------------------------------------------------------------------- //

function channelOf(detail: Record<string, unknown>): number {
  const raw = detail.channel ?? detail.distributeChannel ?? detail.channelType;
  const num = Number(raw);
  return Number.isFinite(num) ? num : 0;
}

/** resourcesDetail → 分桶（真机普查：t1/d3 视频、t2/d1 文本、t1/d4 pdf·ppt、t1/d6 外链、t2/d2 课程视频）。 */
export function bucketResourceDetail(detail: Record<string, unknown> | null | undefined): DocResourceBucket {
  if (!detail || typeof detail !== 'object') return 'other';
  const dist = Number(detail.resourcesDataType ?? 0);
  if (dist === 3 || dist === 2) return 'video';
  if (dist === 6 || dist === 12) return 'external';
  // d23 分发资源：channel=7 非外链（侦察：dt23 且 channel≠7 才是外链卡）
  if (dist === 23) return channelOf(detail) === 7 ? 'other' : 'external';
  if (dist === 1) return 'text';
  if (dist === 4) return 'office';
  return 'other';
}

/** list-knowledge-resource 条目 → 规范化资源（无 resourcesDetail 的条目丢弃）。 */
export function toDocResource(item: unknown): DocResourceEntry | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;
  const detail =
    (record.resourcesDetail as Record<string, unknown> | null | undefined) ??
    (record.detail as Record<string, unknown> | null | undefined) ??
    null;
  if (!detail || typeof detail !== 'object') return null;
  const uid = String(detail.resourcesUid ?? record.resourcesUid ?? '').trim();
  if (!uid) return null;
  return {
    uid,
    name: String(detail.resourcesName ?? record.resourcesName ?? '').trim(),
    bucket: bucketResourceDetail(detail),
    studyStatus: Number(record.studyStatus ?? 0) || 0,
  };
}

/** resourceList 原始数据 → 资源条目列表（宽容取 data.resourceList / data.list / 数组本体）。 */
export function parseResourceList(data: unknown): DocResourceEntry[] {
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const raw = Array.isArray(record.resourceList)
    ? record.resourceList
    : Array.isArray(record.list)
      ? record.list
      : Array.isArray(data)
        ? data
        : [];
  const out: DocResourceEntry[] = [];
  for (const item of raw) {
    const entry = toDocResource(item);
    if (entry) out.push(entry);
  }
  return out;
}

function countBuckets(entries: DocResourceEntry[]): Record<DocResourceBucket, number> {
  const counts: Record<DocResourceBucket, number> = {
    external: 0,
    text: 0,
    office: 0,
    video: 0,
    other: 0,
  };
  for (const entry of entries) counts[entry.bucket] += 1;
  return counts;
}

function bucketsText(counts: Record<DocResourceBucket, number>): string {
  const parts: string[] = [];
  if (counts.external) parts.push(`外链 ${counts.external}`);
  if (counts.text) parts.push(`文本 ${counts.text}`);
  if (counts.office) parts.push(`pdf/ppt ${counts.office}`);
  if (counts.video) parts.push(`视频 ${counts.video}`);
  if (counts.other) parts.push(`其他 ${counts.other}`);
  return parts.length ? parts.join('、') : '无资源';
}

// --------------------------------------------------------------------------- //
// AI 族请求封装
// --------------------------------------------------------------------------- //

interface DocApiResult {
  ok: boolean;
  status: number;
  code: number;
  data: unknown;
  error?: string;
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // try next
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      // try next
    }
  }
  return undefined;
}

async function aiRequest(
  transport: DocTriageTransport,
  path: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<DocApiResult> {
  let params;
  try {
    params = await zhsSecretEncrypt(payload, ZHS_AI_SECRET_KEY);
  } catch (error) {
    return {
      ok: false,
      status: 0,
      code: -1,
      data: null,
      error: `secretStr 加密失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  let response: GmHttpResponse;
  try {
    response = await transport({
      method: 'POST',
      url: `${AI_BASE}/${path}`,
      headers: { 'Content-Type': 'application/json;charset=UTF-8' },
      data: JSON.stringify(params),
      timeout: timeoutMs,
    });
  } catch (error) {
    return {
      ok: false,
      status: 0,
      code: -1,
      data: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const body = jsonOf(String(response.text ?? '')) as { code?: unknown; data?: unknown } | undefined;
  const code = body && 'code' in body ? Number(body.code) : Number.NaN;
  const statusOk = response.status >= 200 && response.status < 300;
  return {
    ok: statusOk && Number.isFinite(code) && code === 200,
    status: response.status,
    code: Number.isFinite(code) ? code : -1,
    data: body && 'data' in body ? (body.data ?? null) : null,
  };
}

/** course-basic → 当前知识点 studyProgress（找不到/失败 → null）。 */
function knowledgeProgressOf(data: unknown, knowledgeId: string): number | null {
  const themes = (data as { cakeThemeList?: unknown } | null | undefined)?.cakeThemeList;
  if (!Array.isArray(themes)) return null;
  for (const theme of themes) {
    const list = (theme as { knowledgeList?: unknown } | null | undefined)?.knowledgeList;
    if (!Array.isArray(list)) continue;
    for (const knowledge of list) {
      const record = knowledge as { knowledgeId?: unknown; studyProgress?: unknown };
      if (String(record.knowledgeId ?? '') === knowledgeId) {
        const progress = Number(record.studyProgress);
        return Number.isFinite(progress) ? progress : null;
      }
    }
  }
  return null;
}

// --------------------------------------------------------------------------- //
// DOM 兜底
// --------------------------------------------------------------------------- //

/** `.resources-list` 资源卡（.video-wrap 等）；每个卡的点击由站方触发 completed+study。 */
function resourceCardElements(doc: Document | null): Element[] {
  try {
    return [...(doc?.querySelectorAll('.resources-list > *') ?? [])];
  } catch {
    return [];
  }
}

// --------------------------------------------------------------------------- //
// 分诊主流程
// --------------------------------------------------------------------------- //

export async function triageDocumentLeaf(options: DocTriageOptions): Promise<DocTriageDecision> {
  const doc = options.doc ?? null;
  const win = options.win ?? doc?.defaultView ?? null;
  const logger = options.logger;
  const transport = options.request ?? gmRequestPromise;
  const timeoutMs = Math.max(1000, Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const intervalMs = Math.max(0, Math.trunc(options.intervalMs ?? DEFAULT_INTERVAL_MS));
  const domSettleMs = Math.max(0, Math.trunc(options.domSettleMs ?? DEFAULT_DOM_SETTLE_MS));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  if (options.signal?.aborted) return { kind: 'error', reason: '已停止' };

  // 1) 宿主门禁 + 定位 ID
  const href = currentHref(win);
  const notApplicable: DocTriageDecision = {
    kind: 'not_applicable',
    reason: '非智慧树 learnPage 页面，不做文档分诊',
  };
  if (!isZhihuishuLearnHost(hostOf(href))) return notApplicable;
  const ids = resolveDocLeafIds(doc, win);
  if (!ids) {
    // learnPage 形态（深链路径或 AI 课程叶子树在场）但 ID 取不到 → not_ready；
    // 共享课/答题页等其它智慧树页面 → not_applicable（落回原「未识别的任务类型」）
    const learnPageShaped =
      pathOf(href).includes('learnPage') ||
      Boolean(doc?.querySelector('.section-item-collapse-info'));
    if (!learnPageShaped) return notApplicable;
    return {
      kind: 'not_ready',
      reason:
        '智慧树 learnPage 页面但未能定位 courseId/knowledgeId/classId（URL 或活动叶子），暂不做文档分诊',
    };
  }
  logger?.info?.(
    `文档分诊：courseId=${ids.courseId} knowledgeId=${ids.knowledgeId}（来源 ${ids.source}）`,
  );

  // 2) 资源列表
  const listed = await aiRequest(
    transport,
    'stu/resources/list-knowledge-resource',
    { courseId: ids.courseId, classId: ids.classId, knowledgeId: ids.knowledgeId },
    timeoutMs,
  );
  if (!listed.ok) {
    // API 不可用 → DOM 兜底：逐卡点击（站方点击处理发 completed+study；弹窗被拦无妨）
    const cards = resourceCardElements(doc);
    if (!cards.length) {
      return {
        kind: 'skipped',
        reason:
          `文档分诊：list-knowledge-resource 不可用（code ${listed.code}` +
          `${listed.error ? `，${listed.error}` : ''}）且页面无 .resources-list 资源卡`,
      };
    }
    logger?.warn?.(
      `文档分诊：list-knowledge-resource 不可用（code ${listed.code}），回退 DOM 兜底点击 ${cards.length} 张资源卡`,
    );
    for (const card of cards) {
      try {
        safeClick(card, win);
      } catch {
        // 单卡失败不阻断其余
      }
    }
    if (domSettleMs > 0) await sleep(domSettleMs);
    if (options.signal?.aborted) return { kind: 'error', reason: '已停止' };
    return {
      kind: 'done',
      reason: `文档分诊（DOM 兜底）：已点击 ${cards.length} 张资源卡，站方点击处理应已发出 completed/study 上报`,
      buckets: null,
    };
  }

  const entries = parseResourceList(listed.data);
  if (!entries.length) {
    return { kind: 'skipped', reason: '文档分诊：资源列表为空，无可标记资源' };
  }
  const counts = countBuckets(entries);
  logger?.info?.(`文档分诊：共 ${entries.length} 个资源（${bucketsText(counts)}）`);

  // 3) 含视频桶 → 交回播放路线
  if (counts.video > 0) {
    return {
      kind: 'video',
      reason: `文档分诊：命中视频资源 ${counts.video} 个，交回播放路线`,
      buckets: counts,
    };
  }

  // 4) 资源级全 st1 → already_done（course-basic 仅丰富 reason，失败不阻塞）
  if (entries.every((entry) => entry.studyStatus === 1)) {
    const basic = await aiRequest(
      transport,
      'stu/knowledge-study/course-basic',
      { courseId: ids.courseId, classId: ids.classId },
      timeoutMs,
    );
    const progress = basic.ok ? knowledgeProgressOf(basic.data, ids.knowledgeId) : null;
    return {
      kind: 'already_done',
      reason:
        progress === 100
          ? `文档分诊：知识点进度 ${progress}% 且 ${entries.length} 个资源 studyStatus 全为 1`
          : `文档分诊：${entries.length} 个资源 studyStatus 全为 1`,
      buckets: counts,
    };
  }

  // 5) 批量标记：外链/文本/office 桶中 st≠1 的资源逐个 completed + study
  const markable = entries.filter(
    (entry) =>
      (entry.bucket === 'external' || entry.bucket === 'text' || entry.bucket === 'office') &&
      entry.studyStatus !== 1,
  );
  if (!markable.length) {
    return {
      kind: 'skipped',
      reason: `文档分诊：无未完成的标记类资源（${bucketsText(counts)}）`,
      buckets: counts,
    };
  }
  logger?.info?.(`文档分诊：开始标记 ${markable.length} 个资源（间隔 ${intervalMs}ms）`);

  let okCount = 0;
  let failCount = 0;
  for (let index = 0; index < markable.length; index += 1) {
    const resource = markable[index];
    if (options.signal?.aborted) return { kind: 'error', reason: '已停止' };
    const completed = await aiRequest(
      transport,
      'stu/studyRecord/completed',
      {
        courseId: ids.courseId,
        knowledgeId: ids.knowledgeId,
        classId: ids.classId,
        resourcesUid: resource.uid,
        watchUId: 1,
      },
      timeoutMs,
    );
    if (completed.ok) {
      okCount += 1;
      // 伴 study 上报（与站方点卡行为同构；失败不影响 completed 语义）
      await aiRequest(
        transport,
        'stu/studyRecord/study',
        {
          courseId: ids.courseId,
          resourceId: resource.uid,
          knowledgeId: ids.knowledgeId,
          source: 1,
          studyFileType: 2,
        },
        timeoutMs,
      ).catch(() => undefined);
    } else {
      failCount += 1;
      logger?.warn?.(
        `文档分诊：completed 失败（${resource.name || resource.uid}，code ${completed.code}）`,
      );
    }
    if (index < markable.length - 1 && intervalMs > 0) await sleep(intervalMs);
  }
  if (options.signal?.aborted) return { kind: 'error', reason: '已停止' };

  if (okCount === 0) {
    return {
      kind: 'skipped',
      reason: `文档分诊：${markable.length} 个资源的 completed 上报全部失败，API 标记不可用`,
      buckets: counts,
    };
  }

  // 6) 双源判定：重拉列表（翻转可能滞后——不以勾为准）
  const recheck = await aiRequest(
    transport,
    'stu/resources/list-knowledge-resource',
    { courseId: ids.courseId, classId: ids.classId, knowledgeId: ids.knowledgeId },
    timeoutMs,
  );
  const failureNote = failCount > 0 ? `，${failCount} 个失败` : '';
  if (recheck.ok) {
    const after = parseResourceList(recheck.data);
    const pending = after.filter((entry) => entry.studyStatus !== 1);
    if (after.length && !pending.length) {
      return {
        kind: 'done',
        reason: `文档分诊：已上报 ${okCount}/${markable.length} 个资源完成${failureNote}，复查全部 studyStatus=1`,
        buckets: counts,
      };
    }
    return {
      kind: 'done',
      reason:
        `文档分诊：服务端已收 ${okCount}/${markable.length} 个 completed 上报${failureNote}` +
        `（UI 勾可能滞后——completed→studyStatus 翻转可能滞后/日级聚合，不以勾为准）`,
      buckets: counts,
    };
  }
  return {
    kind: 'done',
    reason: `文档分诊：已上报 ${okCount}/${markable.length} 个资源完成${failureNote}（复查列表不可用，不以勾为准）`,
    buckets: counts,
  };
}