/**
 * examloop（智慧树 AI 课程考试页）API 封装。
 *
 * 端点族（真机侦察 2026-12-27 实证，读路径全通；写路径参数来自 fuckZHS 源码格式）：
 * - 考试族 `studentexamtest.zhihuishu.com/gateway/t/v1`（EXAM 密钥）：
 *   openExam / updateUserUsedTime / getExamSheetInfo / getExamQuestionInfo /
 *   saveAnswer / submit（courseType 8）
 * - AI 族 `kg-ai-run.zhihuishu.com/run/gateway/t`（AI 密钥）：
 *   tch/task/task-detail-by-testId（GET）/ stu/exam/questions-paper（POST）
 *
 * 请求形（zhihuishuSecret）：GET = `?secretStr=…&dateFormate=…` 查询参数；
 * POST = `{"secretStr": …, "dateFormate": …}` JSON body。
 *
 * 坑位（侦察实证）：
 * - 19 位 courseId 必须字符串（Number 丢精度 → 500）；
 * - URL 段映射 `/exam/{examTestId}/{courseId}/{attempt}/{segment4}?examPaperId=…`，
 *   segment4 语义未确认（questions-paper 查空），submit 的 aiKnlowledgeId 先透传；
 * - 阅读子题 sheet version=null，getExamQuestionInfo 传 null 服务端接受；
 * - 考试任务 classId（task-detail）≠ 课程上下文 classId，勿复用。
 */

import { gmRequestPromise, type GmHttpResponse } from '../core/gm';
import {
  ZHS_AI_SECRET_KEY,
  ZHS_EXAM_SECRET_KEY,
  zhsSecretEncrypt,
} from './zhihuishuSecret';

// --------------------------------------------------------------------------- //
// URL 入口解析
// --------------------------------------------------------------------------- //

export interface ExamloopEntry {
  examTestId: string;
  /** 19 位课程 ID，字符串（防精度丢失）。 */
  courseId: string;
  attempt: string;
  /** URL 第 4 段（语义未确认；submit aiKnlowledgeId 候选）。 */
  segment4: string;
  examPaperId: string;
}

const EXAMLOOP_PATH_RE = /^\/exam\/(\d+)\/(\d+)\/(\d+)\/(\d+)\/?$/;
const EXAM_PAPER_ID_RE = /(?:^|[?&#])examPaperId=(\d+)/;

/** 解析 examloop 考试页 URL；非段式路径（如 doexamination hash 路由）返回 null。 */
export function parseExamloopUrl(href: string): ExamloopEntry | null {
  const raw = String(href ?? '').trim();
  if (!raw) return null;
  let pathname = raw;
  let search = '';
  try {
    const url = new URL(raw);
    pathname = url.pathname;
    search = url.search;
  } catch {
    // 相对/残缺 URL：手动切分
    const queryAt = raw.indexOf('?');
    if (queryAt >= 0) {
      pathname = raw.slice(0, queryAt);
      search = raw.slice(queryAt);
    } else {
      search = '';
    }
    const originCut = pathname.indexOf('.com');
    if (originCut >= 0) pathname = pathname.slice(originCut + 4);
  }
  const path = EXAMLOOP_PATH_RE.exec(pathname);
  if (!path) return null;
  const paper = EXAM_PAPER_ID_RE.exec(search);
  if (!paper) return null;
  return {
    examTestId: path[1],
    courseId: path[2],
    attempt: path[3],
    segment4: path[4],
    examPaperId: paper[1],
  };
}

// --------------------------------------------------------------------------- //
// 响应模型
// --------------------------------------------------------------------------- //

export interface ExamloopSheetEntry {
  questionId: number | string;
  version: number | null;
  questionType: number;
  parentId?: number | string | null;
  parentVersion?: number | null;
  sort?: string;
  /** 2 = 已作答（提交后只读态全为 2）。 */
  answerState?: number;
  correct?: number;
  score?: number;
}

export interface ExamloopSheetPart {
  name?: string;
  questionCount?: number;
  questionSheetVos?: ExamloopSheetEntry[];
}

export interface ExamloopQuestionOption {
  id: number | string;
  content?: string;
  isCorrect?: number;
}

export interface ExamloopQuestionInfo {
  questionType?: number;
  questionTypeName?: string;
  content?: string;
  optionVos?: ExamloopQuestionOption[];
  userAnswerVo?: Array<{ answer?: string; isCorrect?: number; score?: number }>;
  childQuestionVos?: unknown[];
  [key: string]: unknown;
}

export interface ExamloopApiResult<T = unknown> {
  ok: boolean;
  status: number;
  code: number;
  message: string;
  data: T | null;
  /** 传输层错误（网络/超时/JSON 解析失败）。 */
  error?: string;
}

export type ExamloopTransport = (details: GmRequestDetails) => Promise<GmHttpResponse>;

export interface ExamloopApiClientOptions {
  /** 注入传输层（测试假 GM_xmlhttpRequest）；默认 gmRequestPromise。 */
  transport?: ExamloopTransport;
  timeoutMs?: number;
}

const EXAM_BASE = 'https://studentexamtest.zhihuishu.com/gateway/t/v1';
const AI_BASE = 'https://kg-ai-run.zhihuishu.com/run/gateway/t';
const DEFAULT_TIMEOUT_MS = 20000;

type SecretFamily = 'exam' | 'ai';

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

/** 提交/保存用的 aiKnlowledgeId：段式第 4 段（安全整数内转数字，否则原样字符串）。 */
export function aiKnowledgeIdOf(entry: ExamloopEntry): number | string {
  const raw = String(entry.segment4 ?? '').trim();
  if (/^\d+$/.test(raw) && raw.length <= 15) return Number(raw);
  return raw;
}

export class ExamloopApiClient {
  private readonly transport: ExamloopTransport;
  private readonly timeoutMs: number;

  constructor(options: ExamloopApiClientOptions = {}) {
    this.transport = options.transport ?? gmRequestPromise;
    this.timeoutMs = Math.max(1000, Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  }

  private async request<T = unknown>(
    family: SecretFamily,
    path: string,
    payload: Record<string, unknown>,
    method: 'GET' | 'POST',
  ): Promise<ExamloopApiResult<T>> {
    const key = family === 'exam' ? ZHS_EXAM_SECRET_KEY : ZHS_AI_SECRET_KEY;
    const base = family === 'exam' ? EXAM_BASE : AI_BASE;
    let params;
    try {
      params = await zhsSecretEncrypt(payload, key);
    } catch (error) {
      return {
        ok: false,
        status: 0,
        code: -1,
        message: '',
        data: null,
        error: `secretStr 加密失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const okCode = family === 'exam' ? 0 : 200;
    let response: GmHttpResponse;
    try {
      if (method === 'GET') {
        const url =
          `${base}/${path}?secretStr=${encodeURIComponent(params.secretStr)}` +
          `&dateFormate=${params.dateFormate}`;
        response = await this.transport({ method: 'GET', url, timeout: this.timeoutMs });
      } else {
        response = await this.transport({
          method: 'POST',
          url: `${base}/${path}`,
          headers: { 'Content-Type': 'application/json;charset=UTF-8' },
          data: JSON.stringify(params),
          timeout: this.timeoutMs,
        });
      }
    } catch (error) {
      return {
        ok: false,
        status: 0,
        code: -1,
        message: '',
        data: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const body = jsonOf(String(response.text ?? ''));
    const code =
      body && typeof body === 'object' && 'code' in body
        ? Number((body as { code?: unknown }).code)
        : Number.NaN;
    const message =
      body && typeof body === 'object' && 'message' in body
        ? String((body as { message?: unknown }).message ?? '')
        : '';
    const data =
      body && typeof body === 'object' && 'data' in body
        ? ((body as { data?: unknown }).data ?? null)
        : null;
    const statusOk = response.status >= 200 && response.status < 300;
    return {
      ok: statusOk && Number.isFinite(code) && code === okCode,
      status: response.status,
      code: Number.isFinite(code) ? code : -1,
      message,
      data: (data ?? null) as T | null,
    };
  }

  /** 打开考试（live 首开；已提交卷幂等性未知 → 调用方先 sheet 探活）。 */
  openExam(entry: ExamloopEntry): Promise<ExamloopApiResult> {
    return this.request(
      'exam',
      'exam/user/openExam',
      { examTestId: entry.examTestId, examPaperId: entry.examPaperId, courseId: entry.courseId },
      'POST',
    );
  }

  /** 心跳（fuckZHS 每 10s 一次，防超时挂卷）。 */
  updateUserUsedTime(entry: ExamloopEntry, heartbeatTime = 10): Promise<ExamloopApiResult> {
    return this.request(
      'exam',
      'exam/user/updateUserUsedTime',
      { examTestId: entry.examTestId, examPaperId: entry.examPaperId, heartbeatTime },
      'POST',
    );
  }

  /** 试卷结构（partSheetVos → questionSheetVos）。 */
  async getExamSheetInfo(entry: ExamloopEntry): Promise<ExamloopApiResult<ExamloopSheetPart[]>> {
    const result = await this.request(
      'exam',
      'exam/user/getExamSheetInfo',
      { examTestId: entry.examTestId, examPaperId: entry.examPaperId },
      'GET',
    );
    const parts = Array.isArray(result.data)
      ? (result.data as ExamloopSheetPart[])
      : Array.isArray((result.data as { partSheetVos?: unknown })?.partSheetVos)
        ? ((result.data as { partSheetVos: ExamloopSheetPart[] }).partSheetVos ?? [])
        : null;
    return { ...result, data: parts };
  }

  /** 题目详情（content HTML + optionVos）；version 可为 null（阅读子题，实证服务端接受）。 */
  getExamQuestionInfo(
    entry: ExamloopEntry,
    questionId: number | string,
    version: number | null,
  ): Promise<ExamloopApiResult<ExamloopQuestionInfo>> {
    return this.request<ExamloopQuestionInfo>(
      'exam',
      'question/getExamQuestionInfo',
      { examTestId: entry.examTestId, examPaperId: entry.examPaperId, questionId, version },
      'GET',
    );
  }

  /** 保存单题答案（多选 `#@#` 连接选项 id）。 */
  saveAnswer(
    entry: ExamloopEntry,
    questionId: number | string,
    answer: string,
  ): Promise<ExamloopApiResult> {
    return this.request(
      'exam',
      'answer/saveAnswer',
      {
        recruitId: entry.courseId,
        examTestId: entry.examTestId,
        examPaperId: entry.examPaperId,
        questionId,
        dataVos: null,
        answer,
      },
      'POST',
    );
  }

  /** 交卷（courseType 8；aiKnlowledgeId 先透传 segment4，失败由调用方降 0 重试）。 */
  submitExam(
    entry: ExamloopEntry,
    aiKnlowledgeId: number | string = aiKnowledgeIdOf(entry),
  ): Promise<ExamloopApiResult> {
    return this.request(
      'exam',
      'exam/user/submit',
      {
        examTestId: entry.examTestId,
        courseId: entry.courseId,
        courseType: 8,
        examPaperId: entry.examPaperId,
        aiKnlowledgeId,
      },
      'POST',
    );
  }

  /** 考试任务详情（AI 族 GET）：data.task.classId 为考试任务族 classId。 */
  taskDetailByTestId(examTestId: string): Promise<ExamloopApiResult> {
    return this.request('ai', 'tch/task/task-detail-by-testId', { examTestId }, 'GET');
  }

  /** 每知识点考试卷查询（AI 族 POST；自定义任务返回全 null）。 */
  questionsPaper(params: {
    courseId: string;
    classId: string | number;
    knowledgeId: string | number;
  }): Promise<ExamloopApiResult<ExamloopKnowledgePaperData>> {
    return this.request<ExamloopKnowledgePaperData>(
      'ai',
      'stu/exam/questions-paper',
      {
        scMapId: String(params.courseId),
        courseId: String(params.classId),
        classId: String(params.classId),
        knowledgeId: String(params.knowledgeId),
      },
      'POST',
    );
  }
}

// --------------------------------------------------------------------------- //
// 试卷摊平 / 可答条目
// --------------------------------------------------------------------------- //

/** partSheetVos → 平铺条目列表（保持大题内顺序）。 */
export function flattenSheetParts(parts: ExamloopSheetPart[] | null | undefined): ExamloopSheetEntry[] {
  const out: ExamloopSheetEntry[] = [];
  for (const part of parts ?? []) {
    for (const entry of part.questionSheetVos ?? []) {
      if (entry && entry.questionId !== undefined && entry.questionId !== null) out.push(entry);
    }
  }
  return out;
}

/**
 * 可答条目 = 不被任何其它条目引用为 parentId 的条目。
 * 阅读父题（带语篇）被全部子题引用 → 自动剔除；普通题/阅读子题保留。
 */
export function answerableSheetEntries(entries: ExamloopSheetEntry[]): ExamloopSheetEntry[] {
  const parentIds = new Set(
    entries
      .filter((entry) => entry.parentId !== undefined && entry.parentId !== null)
      .map((entry) => String(entry.parentId)),
  );
  return entries.filter((entry) => !parentIds.has(String(entry.questionId)));
}

// --------------------------------------------------------------------------- //
// 每知识点考试入口（questions-paper）
// --------------------------------------------------------------------------- //

export interface ExamloopKnowledgePaperData {
  masteryScore?: number | null;
  highMasteryScore?: number | null;
  masteryChange?: number | null;
  examTestId?: number | string | null;
  paperId?: number | string | null;
  questionNum?: number | null;
  error?: unknown;
}

export type KnowledgeExamDecision =
  /** data 全 null（自定义任务等）→ 回退 URL IDs 入口。 */
  | 'no_paper'
  /** masteryScore > 90 → 已通过，跳过。 */
  | 'already_done'
  /** 有卷未过 → 可作答。 */
  | 'ready';

/** questions-paper 包装：19 位 courseId 强制字符串。 */
export function queryKnowledgeExamPaper(
  client: ExamloopApiClient,
  params: { courseId: string; classId: string | number; knowledgeId: string | number },
): Promise<ExamloopApiResult<ExamloopKnowledgePaperData>> {
  return client.questionsPaper({
    courseId: String(params.courseId),
    classId: params.classId,
    knowledgeId: params.knowledgeId,
  });
}

/** questions-paper 结果判定：全 null → no_paper；mastery>90 → already_done；否则 ready。 */
export function knowledgeExamDecision(
  result: ExamloopApiResult<ExamloopKnowledgePaperData> | null | undefined,
): KnowledgeExamDecision {
  const data = result?.data;
  if (!data || typeof data !== 'object') return 'no_paper';
  const filled = [data.masteryScore, data.examTestId, data.paperId, data.questionNum].some(
    (value) => value !== null && value !== undefined,
  );
  if (!filled) return 'no_paper';
  const mastery = Number(data.masteryScore ?? 0);
  if (Number.isFinite(mastery) && mastery > 90) return 'already_done';
  return 'ready';
}