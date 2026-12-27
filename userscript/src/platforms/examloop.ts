/**
 * examloop 考试页自动作答（API 主路线 + DOM 回退）。
 *
 * 页面：`examloop.zhihuishu.com/exam/{examTestId}/{courseId}/{attempt}/{segment4}?examPaperId=…`
 * （智慧树 AI 课程考试，Tailwind/Vue SPA，无 iframe；真机侦察 2026-12-27）。
 *
 * 主路线（API，examloopApi）：
 * 1. getExamSheetInfo 探活：全条目 answerState=2 → already_done（不依赖 DOM 横幅）；
 * 2. openExam → updateUserUsedTime 心跳 → 遍历可答条目（阅读父题被引用为 parentId
 *    自动剔除）→ getExamQuestionInfo（阅读子题按子题 questionId 独立作答，父题语篇
 *    拼进提示词）→ AI 批量（≤60/批，题型 1/2/14 → 单选/多选/判断，答案=选项 id，
 *    多选 `#@#` 连接）→ saveAnswer 逐题（题间 3-5s）→ submit（courseType 8，
 *    aiKnlowledgeId 先透传 segment4，失败降 0 重试）。
 *
 * 回退路线（DOM，examloop 自有实现，不复用 solveQuizPage——SELECTED_CLASS_RE 不认
 * Tailwind、label 无 input、一题一屏无分页器）：
 * - 题目区 `.question-area-content`；小题头徽章「单选题/多选题/判断题」定题型；
 * - 选项 `label`（无 input），选中态 = 圆形徽章 `bg-mainBg text-white`（另收
 *   aria-checked）；答题卡 tile `button.size-[44px]` 按类名分流
 *   当前/已作答/正确/错误，todo/current 逐题点击作答；
 * - 提交：题头「提交试卷」→ `.el-overlay` 确认弹窗确定/提交 → 等横幅/禁用。
 *
 * 安全边界：sheet 探活失败/openExam 失败 → 降级 DOM；DOM 无题目区 → error；
 * 未适配题型 → skipped_unsupported（不猜答案）；保存失败 → error 不提交；
 * 只有全部保存 + submit 确认才返回 done。
 */

import { isReallyVisible, safeClick } from '../browser/domUtils';
import type { Logger } from '../core/logger';
import {
  buildQuizPrompt,
  extractQuizJson,
  normalizeQuizAiPayload,
} from './quizSolver';
import { quizText, type PlatformQuizQuestion } from './quizParser';
import { currentHref } from './url';
import {
  aiKnowledgeIdOf,
  answerableSheetEntries,
  ExamloopApiClient,
  flattenSheetParts,
  parseExamloopUrl,
  type ExamloopEntry,
  type ExamloopTransport,
} from './examloopApi';
import type { PlatformSolveResult } from './types';

export interface ExamloopSolveResult extends PlatformSolveResult {
  /** 成功保存/填入的答案数。 */
  answered?: number;
  /** 可答条目总数。 */
  total?: number;
  /** 实际走通的路线。 */
  route?: 'api' | 'dom';
}

export interface ExamloopSolveOptions {
  doc?: Document | null;
  win?: Window | null;
  signal?: AbortSignal;
  logger?: Logger;
  askAi?: (prompt: string) => Promise<string | null>;
  /** 题间延迟（默认 3-5s 随机；测试可注入记录/跳过）。 */
  sleep?: (ms: number) => Promise<void>;
  /** 注入传输层（测试假 GM_xmlhttpRequest）。 */
  request?: ExamloopTransport;
  /** 心跳间隔（默认 10s，对齐 fuckZHS）。 */
  heartbeatMs?: number;
  /** tile 点击后等题目区变化的最长时间（默认 2000ms）。 */
  domSettleMs?: number;
  /** 点击提交后等确认弹窗/成功状态的最长时间（默认 8000ms）。 */
  submitVerifyMs?: number;
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const MAX_PROMPT_QUESTIONS = 60;
const DEFAULT_HEARTBEAT_MS = 10000;
const DEFAULT_DOM_SETTLE_MS = 2000;
const DEFAULT_SUBMIT_VERIFY_MS = 8000;

/** sheet/questionInfo questionType → 题型（1 单选 / 2 多选 / 14 判断，侦察实证）。 */
const EXAMLOOP_TYPE_BY_CODE: Record<number, 'single_choice' | 'multiple_choice' | 'true_false'> = {
  1: 'single_choice',
  2: 'multiple_choice',
  14: 'true_false',
};

interface ExamloopAiOption {
  id: string;
  letter: string;
  text: string;
}

interface ExamloopAiQuestion {
  id: string;
  type: 'single_choice' | 'multiple_choice' | 'true_false';
  title: string;
  options: ExamloopAiOption[];
  /** sheet 条目原样 questionId（数字）；saveAnswer 用它保持与 fuckZHS 一致。 */
  sourceQuestionId?: number | string;
}

// --------------------------------------------------------------------------- //
// 页面识别
// --------------------------------------------------------------------------- //

/**
 * examloop 考试页双条件：URL 段式 `/exam/\d+/\d+/\d+/\d+` + search 含 `examPaperId=`。
 * 共享课 `stuExamWeb.html#/webExamList/doexamination?examPaperId=…`（hash 路由、
 * 无段式路径）不命中，继续走 examGuard/isExamPage 老路。
 */
export function isExamloopExamPage(
  doc: Document | null | undefined,
  win: Window | null | undefined,
): boolean {
  const targetWin = (win ?? doc?.defaultView ?? null) as Window | null;
  return parseExamloopUrl(currentHref(targetWin)) !== null;
}

// --------------------------------------------------------------------------- //
// 工具
// --------------------------------------------------------------------------- //

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function defaultSleep(ms: number): Promise<void> {
  return delay(ms);
}

/** 题间随机 3-5s（对齐 fuckZHS `sleep(randint(3,5))`）。 */
function interQuestionSleepMs(): number {
  return 3000 + Math.floor(Math.random() * 2000);
}

function classOf(el: Element | null | undefined): string {
  if (!el) return '';
  const cls = (el as { className?: unknown }).className;
  if (typeof cls === 'string') return cls;
  if (cls && typeof cls === 'object' && 'baseVal' in (cls as Record<string, unknown>)) {
    return String((cls as { baseVal?: unknown }).baseVal ?? '');
  }
  return '';
}

const HTML_ENTITIES: Array<[RegExp, string]> = [
  [/&nbsp;/gi, ' '],
  [/&amp;/gi, '&'],
  [/&lt;/gi, '<'],
  [/&gt;/gi, '>'],
  [/&quot;/gi, '"'],
  [/&#39;/gi, "'"],
  [/&#x27;/gi, "'"],
];

/** 题目/选项 HTML（MsoNormal、o:p 等 Word 转换残留）→ 纯文本。 */
export function stripExamHtml(html: string): string {
  let text = String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#\d+;/g, ' ');
  for (const [pattern, replacement] of HTML_ENTITIES) text = text.replace(pattern, replacement);
  return text.replace(/\s+/g, ' ').trim();
}

function elementDisabled(el: Element | null | undefined): boolean {
  if (!el) return true;
  return (
    (el as HTMLButtonElement).disabled === true ||
    el.hasAttribute('disabled') ||
    el.getAttribute('aria-disabled') === 'true'
  );
}

// --------------------------------------------------------------------------- //
// AI 答案归一（选项 id）
// --------------------------------------------------------------------------- //

function answerTextOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? '对' : '错';
  if (Array.isArray(value)) return answerTextOf(value[0]);
  return '';
}

function stripAnswerPrefix(text: string): string {
  return text
    .replace(/^\s*(?:[A-Za-z][.．、,:：)）]\s*|[（(][A-Za-z][)）]\s*)/, '')
    .trim();
}

function matchOptionIndex(text: string, options: readonly ExamloopAiOption[]): number | null {
  if (!text) return null;
  // 选项 id 原样回显
  const byId = options.findIndex((option) => option.id === text);
  if (byId >= 0) return byId;
  const core = stripAnswerPrefix(text).toLowerCase();
  if (core.length >= 2) {
    const byText = options.findIndex(
      (option) =>
        option.text.toLowerCase() === core || option.text.toLowerCase().includes(core),
    );
    if (byText >= 0) return byText;
  }
  const letter = text.toUpperCase().match(/^[（(]?([A-Z])[)）.．、,:：\s]?$/)?.[1];
  if (letter) {
    const index = options.findIndex((option) => option.letter === letter);
    if (index >= 0) return index;
  }
  return null;
}

function matchSingleAnswer(
  value: unknown,
  options: readonly ExamloopAiOption[],
): string[] | null {
  const text = answerTextOf(value);
  if (!text) return null;
  const index = matchOptionIndex(text, options);
  return index === null ? null : [options[index].id];
}

function matchMultipleAnswer(
  value: unknown,
  options: readonly ExamloopAiOption[],
): string[] | null {
  const ids: string[] = [];
  const push = (index: number): void => {
    if (index >= 0 && !ids.includes(options[index].id)) ids.push(options[index].id);
  };
  const parts = Array.isArray(value) ? value : [value];
  for (const part of parts) {
    const text = answerTextOf(part);
    if (!text) continue;
    const letters = text.toUpperCase().replace(/[^A-Z]/g, '');
    // "AC" / "A,C" 这类纯字母串（字母数 ≥2 才按字母拆解）
    if (letters.length >= 2 && /^[A-Za-z](?:[\s,，、;；|/]*[A-Za-z])*$/.test(text)) {
      for (const letter of letters) {
        push(options.findIndex((option) => option.letter === letter));
      }
      continue;
    }
    // `#@#` / 逗号 / 空格分隔的多 token
    const tokens = text.split(/[#@#,，、;；|\s/]+/).filter(Boolean);
    if (tokens.length > 1) {
      for (const token of tokens) push(matchOptionIndex(token, options) ?? -1);
      continue;
    }
    push(matchOptionIndex(text, options) ?? -1);
  }
  if (!ids.length) return null;
  return options.filter((option) => ids.includes(option.id)).map((option) => option.id);
}

const TRUE_POSITIVE_RE = /^(?:对|正确|是|true|t|yes|y|√|✓)$/i;
const TRUE_NEGATIVE_RE = /^(?:错|错误|不正确|不对|否|false|f|no|×|✗|x)$/i;

function matchTrueFalseAnswer(
  value: unknown,
  options: readonly ExamloopAiOption[],
): string[] | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const text =
    typeof raw === 'boolean' ? (raw ? '对' : '错') : answerTextOf(raw).toLowerCase();
  if (!text || !options.length) return null;
  const positive = TRUE_POSITIVE_RE.test(text);
  const negative = TRUE_NEGATIVE_RE.test(text);
  const normalize = (t: string): string => t.replace(/[。.!！\s]/g, '').toLowerCase();
  const cores = options.map((option) => normalize(option.text));
  if (positive && !negative) {
    const index = cores.findIndex((core) => TRUE_POSITIVE_RE.test(core));
    if (index >= 0) return [options[index].id];
  }
  if (negative && !positive) {
    const index = cores.findIndex((core) => TRUE_NEGATIVE_RE.test(core));
    if (index >= 0) return [options[index].id];
  }
  // 选项文本非「对/错」字面时：A=第一项、B=第二项兜底
  if (/^[ab]$/i.test(text)) {
    const index = text.toUpperCase() === 'A' ? 0 : 1;
    return index < options.length ? [options[index].id] : null;
  }
  if (/不正确|不对|不是|错误|错|false|no/i.test(text)) {
    return options.length > 1 ? [options[1].id] : null;
  }
  if (/正确|对|是|true|yes/i.test(text)) return [options[0].id];
  return null;
}

/** AI 答案（字母/对 错/选项 id）→ 选项 id 列表；解析不出返回 null。 */
export function resolveExamAnswer(
  value: unknown,
  question: ExamloopAiQuestion,
): string[] | null {
  if (!question.options.length) return null;
  if (question.type === 'multiple_choice') return matchMultipleAnswer(value, question.options);
  if (question.type === 'true_false') return matchTrueFalseAnswer(value, question.options);
  return matchSingleAnswer(value, question.options);
}

/** 复用 buildQuizPrompt（选项字母制提示词，答案再映射回选项 id）。 */
function shapeForPrompt(items: readonly ExamloopAiQuestion[]): PlatformQuizQuestion[] {
  return items.map((item) => ({
    id: item.id,
    index: 0,
    type: item.type,
    typeText: '',
    title: item.title,
    options: item.options.map((option, index) => ({
      index,
      letter: option.letter,
      text: option.text,
      element: null as unknown as Element,
      clickTarget: null as unknown as Element,
    })),
    inputs: [],
    root: null as unknown as Element,
  }));
}

async function askExamAiBatch(
  items: readonly ExamloopAiQuestion[],
  options: ExamloopSolveOptions,
): Promise<{ map?: Map<string, unknown>; error?: string }> {
  if (!options.askAi) return { error: '未配置 AI，无法自动作答' };
  const shaped = shapeForPrompt(items);
  let raw: string | null;
  try {
    raw = await options.askAi(buildQuizPrompt(shaped));
  } catch (error) {
    return { error: `AI 调用失败：${error instanceof Error ? error.message : String(error)}` };
  }
  if (options.signal?.aborted) return { error: '已停止' };
  if (!raw || !String(raw).trim()) return { error: 'AI 未返回内容' };
  const payload = extractQuizJson(String(raw));
  if (payload === undefined) return { error: 'AI 返回内容无法解析为 JSON' };
  const normalized = normalizeQuizAiPayload(payload, shaped);
  if (normalized.refused) return { error: 'AI 拒答（题目可能乱码或超出能力范围）' };
  const missing = items.filter((item) => !normalized.answers.has(item.id));
  if (missing.length === items.length) return { error: 'AI 返回中没有可用的题目答案' };
  return { map: normalized.answers };
}

// --------------------------------------------------------------------------- //
// API 主路线
// --------------------------------------------------------------------------- //

async function runExamloopApiRoute(
  entry: ExamloopEntry,
  options: ExamloopSolveOptions,
): Promise<ExamloopSolveResult | null> {
  const client = new ExamloopApiClient({ transport: options.request });
  // 1) sheet 探活（已实证无 openExam 也能读；失败/非 0 → 降级 DOM）
  const sheet = await client.getExamSheetInfo(entry);
  if (!sheet.ok || !sheet.data?.length) return null;
  const all = flattenSheetParts(sheet.data);
  const answerable = answerableSheetEntries(all);
  if (!answerable.length) return null;
  const pending = answerable.filter((item) => Number(item.answerState ?? 0) !== 2);
  if (!pending.length) {
    return {
      outcome: 'already_done',
      reason: `试卷已全部作答提交（${answerable.length} 题 answerState=2）`,
      answered: 0,
      total: answerable.length,
      route: 'api',
    };
  }
  // 未适配题型预检（sheet 条目自带 questionType，无需拉详情）
  const unsupported = pending.filter((item) => !EXAMLOOP_TYPE_BY_CODE[Number(item.questionType)]);
  if (unsupported.length) {
    return {
      outcome: 'skipped_unsupported',
      reason: `examloop 试卷包含 ${unsupported.length} 道未适配题型（仅支持单选/多选/判断，未作答未提交）`,
      answered: 0,
      total: pending.length,
      route: 'api',
    };
  }
  if (!options.askAi) {
    return {
      outcome: 'skipped_no_ai',
      reason: '未配置 AI，无法自动作答考试（请先在设置中配置大模型）',
      answered: 0,
      total: pending.length,
      route: 'api',
    };
  }
  // 2) openExam（失败 → 降级 DOM；已提交卷幂等性未知，故 sheet 探活在前）
  const opened = await client.openExam(entry);
  if (!opened.ok) {
    options.logger?.warn?.(
      `examloop：openExam 失败（code ${opened.code}${opened.error ? `，${opened.error}` : ''}），回退 DOM 路线`,
    );
    return null;
  }
  // 3) 心跳（10s；abort/finally 清除）
  const heartbeatMs = Math.max(1000, Math.trunc(options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS));
  const timer = setInterval(() => {
    void client.updateUserUsedTime(entry).catch(() => undefined);
  }, heartbeatMs);
  const onAbort = (): void => clearInterval(timer);
  options.signal?.addEventListener?.('abort', onAbort, { once: true });
  const sleep = options.sleep ?? defaultSleep;

  let answered = 0;
  const failed: string[] = [];
  try {
    for (let start = 0; start < pending.length; start += MAX_PROMPT_QUESTIONS) {
      const batch = pending.slice(start, start + MAX_PROMPT_QUESTIONS);
      if (options.signal?.aborted) {
        return { outcome: 'error', reason: '已停止', answered, route: 'api' };
      }
      // 3a) 题目详情（阅读子题：父题语篇拼进提示词，父题本身不作答）
      const items: ExamloopAiQuestion[] = [];
      const passageCache = new Map<string, string>();
      for (const sheetEntry of batch) {
        if (options.signal?.aborted) break;
        const info = await client.getExamQuestionInfo(
          entry,
          sheetEntry.questionId,
          sheetEntry.version ?? null,
        );
        if (!info.ok || !info.data) {
          failed.push(String(sheetEntry.questionId));
          continue;
        }
        let passage = '';
        if (sheetEntry.parentId !== undefined && sheetEntry.parentId !== null) {
          const parentId = String(sheetEntry.parentId);
          if (!passageCache.has(parentId)) {
            const parentInfo = await client.getExamQuestionInfo(entry, sheetEntry.parentId, null);
            passageCache.set(
              parentId,
              parentInfo.ok && parentInfo.data
                ? stripExamHtml(String(parentInfo.data.content ?? ''))
                : '',
            );
          }
          passage = passageCache.get(parentId) ?? '';
        }
        const type =
          EXAMLOOP_TYPE_BY_CODE[Number(sheetEntry.questionType)] ??
          EXAMLOOP_TYPE_BY_CODE[Number(info.data.questionType ?? 0)];
        const content = stripExamHtml(String(info.data.content ?? ''));
        const questionOptions = (info.data.optionVos ?? [])
          .filter((option) => option.id !== undefined && option.id !== null)
          .map((option, index) => ({
            id: String(option.id),
            letter: LETTERS[index] ?? String(index + 1),
            text: stripExamHtml(String(option.content ?? '')),
          }));
        if (!type || questionOptions.length < 2) {
          failed.push(String(sheetEntry.questionId));
          continue;
        }
        items.push({
          id: String(sheetEntry.questionId),
          type,
          title: passage ? `${passage}\n【子题】${content}` : content,
          options: questionOptions,
          sourceQuestionId: sheetEntry.questionId,
        });
      }
      if (!items.length) {
        return {
          outcome: 'error',
          reason: `examloop：本批 ${batch.length} 题详情全部获取失败，未提交`,
          answered,
          route: 'api',
        };
      }
      // 3b) AI 批量
      const ai = await askExamAiBatch(items, options);
      if (!ai.map || ai.error) {
        return {
          outcome: 'error',
          reason: `${ai.error ?? 'AI 未返回有效答案'}${answered ? `（已保存 ${answered} 题，未提交）` : ''}`,
          answered,
          route: 'api',
        };
      }
      // 3c) 逐题保存（题间 3-5s；最后一题后不睡）
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        if (options.signal?.aborted) {
          return { outcome: 'error', reason: '已停止', answered, route: 'api' };
        }
        const value = ai.map.get(item.id);
        const ids = resolveExamAnswer(value, item);
        if (!ids?.length) {
          failed.push(item.id);
          continue;
        }
        const saved = await client.saveAnswer(
          entry,
          item.sourceQuestionId ?? item.id,
          ids.join('#@#'),
        );
        if (!saved.ok) {
          failed.push(item.id);
          continue;
        }
        answered += 1;
        // 是否还有后续题目（本批内或后续批）：最后一题后不再睡
        const remaining = pending.length - (start + index + 1);
        if (remaining > 0) await sleep(interQuestionSleepMs());
      }
    }
    if (failed.length) {
      return {
        outcome: 'error',
        reason: `有 ${failed.length} 题未能保存（${failed.slice(0, 8).join(', ')}${failed.length > 8 ? '…' : ''}），未提交`,
        answered,
        route: 'api',
      };
    }
    // 4) 交卷（aiKnlowledgeId 先透传 segment4，失败降 0 重试）
    let submitted = await client.submitExam(entry, aiKnowledgeIdOf(entry));
    if (!submitted.ok) {
      options.logger?.warn?.(
        `examloop：submit 失败（code ${submitted.code}${submitted.error ? `，${submitted.error}` : ''}），aiKnlowledgeId 降 0 重试`,
      );
      submitted = await client.submitExam(entry, 0);
    }
    if (!submitted.ok) {
      return {
        outcome: 'error',
        reason: `已作答 ${answered} 题但提交失败（code ${submitted.code}），请手动确认是否交卷`,
        answered,
        route: 'api',
      };
    }
    options.logger?.info?.(`examloop：已作答并提交 ${answered} 题（API 路线）`);
    return {
      outcome: 'done',
      reason: `已作答并提交 ${answered} 题`,
      answered,
      total: pending.length,
      route: 'api',
    };
  } finally {
    clearInterval(timer);
    options.signal?.removeEventListener?.('abort', onAbort);
  }
}

// --------------------------------------------------------------------------- //
// DOM 回退路线
// --------------------------------------------------------------------------- //

const EXAMLOOP_AREA_SELECTOR = '.question-area-content';
const EXAMLOOP_BANNER_CLASS_RE = /bg-\[#fff7e6\]/;
const EXAMLOOP_SUBMITTED_RE = /试卷已提交|作答已停止/;
const EXAMLOOP_TYPE_TEXT_RE = /^(?:单选题|多选题|判断题)$/;

export interface ExamloopDomOption {
  letter: string;
  text: string;
  element: Element;
  badge: Element | null;
}

export interface ExamloopDomQuestion {
  number: string;
  typeText: string;
  type: 'single_choice' | 'multiple_choice' | 'true_false' | 'unsupported';
  passage: string;
  title: string;
  options: ExamloopDomOption[];
}

export type ExamloopTileState = 'current' | 'answered' | 'correct' | 'wrong' | 'todo';

function currentArea(doc: Document): Element | null {
  try {
    return doc.querySelector(EXAMLOOP_AREA_SELECTOR);
  } catch {
    return null;
  }
}

/** 答题卡 tile（优先 grid-cols-7 容器内按钮；回退 size-[44px] 按钮）。 */
export function examloopTiles(doc: Document): Element[] {
  let buttons: Element[] = [];
  try {
    buttons = [...doc.querySelectorAll('.grid.grid-cols-7 > button')];
  } catch {
    buttons = [];
  }
  if (!buttons.length) {
    try {
      buttons = [...doc.querySelectorAll('button[class*="size-[44px]"]')];
    } catch {
      buttons = [];
    }
  }
  return buttons;
}

/**
 * tile 状态类名（侦察实证）：当前 `bg-mainBg text-white`、已作答 `bg-mainBg/10`、
 * 正确 `bg-green-light/10`、错误 `bg-red-light/10`；live 未观测态按 todo 处理。
 */
export function examloopTileState(tile: Element): ExamloopTileState {
  const cls = classOf(tile);
  if (/bg-green-light/.test(cls)) return 'correct';
  if (/bg-red-light/.test(cls)) return 'wrong';
  if (/bg-mainBg\/10/.test(cls)) return 'answered';
  if (/bg-mainBg/.test(cls) && /text-white/.test(cls)) return 'current';
  return 'todo';
}

/**
 * 选项选中态（examloop 自有探测，quizSolver SELECTED_CLASS_RE 不认 Tailwind）：
 * 圆形徽章 `bg-mainBg` + `text-white` = 选中；`bg-white text-[#86909c]` = 未选。
 * live 态类名未观测 → 同时接受 aria-checked 信号。
 */
export function examloopOptionSelected(option: {
  element: Element;
  badge: Element | null;
}): boolean {
  const roots = [option.badge, option.element];
  for (const root of roots) {
    if (!root) continue;
    try {
      if (
        root.getAttribute('aria-checked') === 'true' ||
        root.getAttribute('aria-selected') === 'true' ||
        root.getAttribute('aria-pressed') === 'true'
      ) {
        return true;
      }
    } catch {
      // ignore
    }
    const cls = classOf(root);
    if (/bg-mainBg/.test(cls) && /text-white/.test(cls)) return true;
  }
  return false;
}

/** 已提交横幅 `div.bg-[#fff7e6]`「试卷已提交，作答已停止。」（examloop 自有判定）。 */
export function examloopSubmittedBanner(doc: Document): boolean {
  let divs: Element[] = [];
  try {
    divs = [...doc.querySelectorAll('div')];
  } catch {
    return false;
  }
  return divs.some(
    (div) => EXAMLOOP_BANNER_CLASS_RE.test(classOf(div)) && EXAMLOOP_SUBMITTED_RE.test(quizText(div)),
  );
}

/** 题头「提交试卷」按钮（header 内优先；已禁用/已提交态返回 null）。 */
export function examloopSubmitButton(doc: Document): Element | null {
  const header = doc.querySelector('header');
  const scopes: ParentNode[] = header ? [header, doc] : [doc];
  for (const scope of scopes) {
    let buttons: Element[] = [];
    try {
      buttons = [...scope.querySelectorAll('button')];
    } catch {
      continue;
    }
    const found = buttons.find(
      (button) => /提交试卷/.test(quizText(button)) && !elementDisabled(button),
    );
    if (found) return found;
  }
  return null;
}

/** 解析当前屏题目（一题一屏 SPA；题型以徽章文本为准，不靠 guessType）。 */
export function parseExamloopDomQuestion(area: Element): ExamloopDomQuestion | null {
  let typeText = '';
  let number = '';
  let headers: Element[] = [];
  try {
    headers = [...area.querySelectorAll('div')].filter((div) => {
      const cls = classOf(div);
      return /mb-\[16px\]/.test(cls) && /items-center/.test(cls);
    });
  } catch {
    headers = [];
  }
  for (const header of headers) {
    let spans: Element[] = [];
    try {
      spans = [...header.querySelectorAll('span')];
    } catch {
      continue;
    }
    for (const span of spans) {
      const text = quizText(span);
      if (EXAMLOOP_TYPE_TEXT_RE.test(text)) {
        typeText = text;
        break;
      }
      if (!number && /^\d+(?:\.\d+)?、?$/.test(text)) number = text;
    }
    if (typeText) break;
  }
  // 题干：div.mb-[32px]（阅读子题为 p.MsoNormal Word 转换 HTML）
  let title = '';
  let stems: Element[] = [];
  try {
    stems = [...area.querySelectorAll('div')].filter((div) => /mb-\[32px\]/.test(classOf(div)));
  } catch {
    stems = [];
  }
  if (stems.length) title = quizText(stems[0]);
  // 阅读语篇块（font-AP-65 容器）
  let passage = '';
  try {
    const passageEl = [...area.querySelectorAll('div')].find((div) =>
      /font-AP-65/.test(classOf(div)),
    );
    if (passageEl) passage = quizText(passageEl);
  } catch {
    passage = '';
  }
  // 选项：label.flex.items-center（无 input，clickTarget=label 本身）
  let labels: Element[] = [];
  try {
    labels = [...area.querySelectorAll('label')].filter((label) => {
      const cls = classOf(label);
      return /flex/.test(cls) && /items-center/.test(cls);
    });
  } catch {
    labels = [];
  }
  const options: ExamloopDomOption[] = [];
  labels.forEach((label, index) => {
    let badge: Element | null = null;
    try {
      badge = label.querySelector('div');
    } catch {
      badge = null;
    }
    const badgeText = badge ? quizText(badge) : '';
    let spanText = '';
    try {
      spanText = quizText(label.querySelector('span') ?? label);
    } catch {
      spanText = '';
    }
    const text = spanText || quizText(label).replace(badgeText, '').trim() || badgeText;
    if (!text) return;
    options.push({
      letter: badgeText || (LETTERS[index] ?? String(index + 1)),
      text,
      element: label,
      badge,
    });
  });
  if (!title && !options.length) return null;
  let type: ExamloopDomQuestion['type'];
  if (typeText === '单选题') type = 'single_choice';
  else if (typeText === '多选题') type = 'multiple_choice';
  else if (typeText === '判断题') type = 'true_false';
  else if (options.length === 2) {
    const normalized = options.map((option) => option.text.replace(/[。.!！\s]/g, ''));
    const posTrue = normalized.some((text) => TRUE_POSITIVE_RE.test(text));
    const negTrue = normalized.some((text) => TRUE_NEGATIVE_RE.test(text));
    type = posTrue && negTrue ? 'true_false' : 'unsupported';
  } else {
    type = 'unsupported';
  }
  return { number, typeText, type, passage, title, options };
}

/** 点击 tile 跳题并等题目区文本变化（Vue 重渲染；超时也算到位）。 */
async function gotoExamloopTile(
  doc: Document,
  win: Window | null,
  tile: Element,
  options: ExamloopSolveOptions,
): Promise<Element | null> {
  const before = currentArea(doc);
  const textBefore = before ? quizText(before) : '';
  safeClick(tile, win);
  const deadline = Date.now() + Math.max(200, Math.trunc(options.domSettleMs ?? DEFAULT_DOM_SETTLE_MS));
  while (Date.now() < deadline) {
    await delay(60);
    const area = currentArea(doc);
    if (area && quizText(area) !== textBefore) return area;
  }
  return currentArea(doc);
}

/** 点选项并校验徽章选中态翻转（≤3 次）。 */
async function selectExamloopOption(
  option: ExamloopDomOption,
  win: Window | null,
): Promise<boolean> {
  if (examloopOptionSelected(option)) return true;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    safeClick(option.element, win);
    await delay(80);
    if (examloopOptionSelected(option)) return true;
  }
  return examloopOptionSelected(option);
}

/** examloop 本地确认弹窗：`.el-overlay` / `[role=dialog]` 内 确定/提交 按钮。 */
function findExamloopConfirmDialog(
  doc: Document,
  win: Window | null,
): { root: Element; button: Element } | null {
  let candidates: Element[] = [];
  try {
    candidates = [...doc.querySelectorAll('.el-overlay, .el-modal-dialog, [role="dialog"]')];
  } catch {
    return null;
  }
  for (const root of candidates) {
    if (!isReallyVisible(root, win)) continue;
    let buttons: Element[] = [];
    try {
      buttons = [...root.querySelectorAll('button')];
    } catch {
      continue;
    }
    const button = buttons.find((candidate) => {
      const label = quizText(candidate).replace(/\s+/g, '');
      return /^(?:确定|确认|提交|好的)$/.test(label) && !elementDisabled(candidate);
    });
    if (button) return { root, button };
  }
  return null;
}

function examloopSubmitSucceeded(
  doc: Document,
  win: Window | null,
  submit: Element | null,
): boolean {
  if (examloopSubmittedBanner(doc)) return true;
  if (
    submit &&
    (!submit.isConnected || elementDisabled(submit) || !isReallyVisible(submit, win))
  ) {
    return true;
  }
  return false;
}

/** 点击提交后等确认弹窗 → 确认 → 等横幅/禁用（绝不把「点了一下」当已提交）。 */
async function waitForExamloopSubmit(
  doc: Document,
  win: Window | null,
  submit: Element,
  waitMs: number,
): Promise<{ confirmed: boolean; success: boolean }> {
  const deadline = Date.now() + Math.max(0, Math.trunc(waitMs));
  let confirmed = false;
  while (Date.now() <= deadline) {
    if (!confirmed) {
      const dialog = findExamloopConfirmDialog(doc, win);
      if (dialog) {
        safeClick(dialog.button, win);
        confirmed = true;
        await delay(80);
        continue;
      }
    }
    if (examloopSubmitSucceeded(doc, win, submit)) return { confirmed, success: true };
    await delay(80);
  }
  const dialog = findExamloopConfirmDialog(doc, win);
  if (dialog) {
    safeClick(dialog.button, win);
    confirmed = true;
    await delay(80);
  }
  return { confirmed, success: examloopSubmitSucceeded(doc, win, submit) };
}

async function runExamloopDomRoute(
  doc: Document,
  win: Window | null,
  options: ExamloopSolveOptions,
): Promise<ExamloopSolveResult> {
  const area = currentArea(doc);
  if (!area) {
    return {
      outcome: 'error',
      reason: 'examloop：未找到题目区（.question-area-content），API 与 DOM 路线均不可用',
      route: 'dom',
    };
  }
  if (examloopSubmittedBanner(doc)) {
    return { outcome: 'already_done', reason: '试卷已提交（页面横幅）', route: 'dom' };
  }
  const tiles = examloopTiles(doc);
  const actionable = tiles.filter((tile) => {
    const state = examloopTileState(tile);
    return state === 'todo' || state === 'current';
  });
  if (!tiles.length) {
    return {
      outcome: 'error',
      reason: 'examloop：未找到答题卡 tile，无法循页',
      route: 'dom',
    };
  }
  if (!actionable.length) {
    return { outcome: 'already_done', reason: '答题卡全部已作答/已判分', route: 'dom' };
  }
  if (!options.askAi) {
    return {
      outcome: 'skipped_no_ai',
      reason: '未配置 AI，无法自动作答考试（请先在设置中配置大模型）',
      total: actionable.length,
      route: 'dom',
    };
  }

  // Pass 1：逐 tile 采集题目（不答）
  const collected: Array<{ tile: Element; question: ExamloopDomQuestion }> = [];
  for (const tile of actionable) {
    if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', route: 'dom' };
    const nextArea = await gotoExamloopTile(doc, win, tile, options);
    const question = nextArea ? parseExamloopDomQuestion(nextArea) : null;
    if (question) collected.push({ tile, question });
  }
  const unsupported = collected.filter((item) => item.question.type === 'unsupported');
  if (unsupported.length) {
    return {
      outcome: 'skipped_unsupported',
      reason: `examloop DOM 路线包含 ${unsupported.length} 道未适配题型（徽章题型未识别，未作答未提交）`,
      total: actionable.length,
      route: 'dom',
    };
  }
  if (!collected.length) {
    return {
      outcome: 'error',
      reason: 'examloop DOM 路线：答题卡 tile 未能解析出任何题目',
      route: 'dom',
    };
  }

  // Pass 2：AI 批量（≤60/批；选项 id 用选项下标，回填时映射回 label）
  const aiItems: ExamloopAiQuestion[] = collected.map(({ tile, question }, position) => ({
    id: `d${quizText(tile) || String(position)}`,
    type: question.type === 'unsupported' ? 'single_choice' : question.type,
    title: question.passage ? `${question.passage}\n【子题】${question.title}` : question.title,
    options: question.options.map((option, index) => ({
      id: String(index),
      letter: option.letter || (LETTERS[index] ?? String(index + 1)),
      text: option.text,
    })),
  }));
  let answered = 0;
  const failed: string[] = [];
  for (let start = 0; start < aiItems.length; start += MAX_PROMPT_QUESTIONS) {
    const batch = aiItems.slice(start, start + MAX_PROMPT_QUESTIONS);
    if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', answered, route: 'dom' };
    const ai = await askExamAiBatch(batch, options);
    if (!ai.map || ai.error) {
      return {
        outcome: 'error',
        reason: `${ai.error ?? 'AI 未返回有效答案'}${answered ? `（已填 ${answered} 题，未提交）` : ''}`,
        answered,
        route: 'dom',
      };
    }
    // Pass 3：逐题回填（重新点 tile 取新鲜节点）
    for (let index = 0; index < batch.length; index += 1) {
      const item = batch[index];
      const globalIndex = start + index;
      const target = collected[globalIndex];
      if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', answered, route: 'dom' };
      if (!target) {
        failed.push(item.id);
        continue;
      }
      const nextArea = await gotoExamloopTile(doc, win, target.tile, options);
      const question = nextArea ? parseExamloopDomQuestion(nextArea) : null;
      if (!question) {
        failed.push(quizText(target.tile) || item.id);
        continue;
      }
      const value = ai.map.get(item.id);
      const ids = resolveExamAnswer(value, item);
      if (!ids?.length) {
        failed.push(quizText(target.tile) || item.id);
        continue;
      }
      let ok = true;
      for (const id of ids) {
        const option = question.options[Number(id)];
        if (!option) {
          ok = false;
          break;
        }
        const selected = await selectExamloopOption(option, win);
        if (!selected) {
          ok = false;
          break;
        }
      }
      if (ok) answered += 1;
      else failed.push(quizText(target.tile) || item.id);
    }
  }
  if (failed.length) {
    return {
      outcome: 'error',
      reason: `有 ${failed.length} 题未能填入页面（${failed.slice(0, 8).join(', ')}），未提交`,
      answered,
      route: 'dom',
    };
  }

  // 提交：题头「提交试卷」→ el-overlay 确认 → 等横幅/禁用
  const submit = examloopSubmitButton(doc);
  if (!submit) {
    return {
      outcome: 'error',
      reason: `已填 ${answered} 题，但未找到可用的「提交试卷」按钮，请手动提交`,
      answered,
      route: 'dom',
    };
  }
  if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', answered, route: 'dom' };
  safeClick(submit, win);
  const verify = await waitForExamloopSubmit(
    doc,
    win,
    submit,
    options.submitVerifyMs ?? DEFAULT_SUBMIT_VERIFY_MS,
  );
  if (!verify.success) {
    return {
      outcome: 'error',
      reason: `已填 ${answered} 题并点击提交，但未检测到提交成功状态，请手动确认是否交卷`,
      answered,
      route: 'dom',
    };
  }
  options.logger?.info?.(
    `examloop：已作答并提交 ${answered} 题（DOM 路线）${verify.confirmed ? '（已确认提交弹窗）' : ''}`,
  );
  return {
    outcome: 'done',
    reason: `已作答并提交 ${answered} 题`,
    answered,
    total: actionable.length,
    route: 'dom',
  };
}

// --------------------------------------------------------------------------- //
// 入口
// --------------------------------------------------------------------------- //

/**
 * 执行 examloop 考试页自动作答：API 主路线（URL 段式 ID + sheet 探活），
 * 探活/openExam 失败或 URL 无 ID 时降级 DOM 回退路线。
 */
export async function solveExamloopPage(
  options: ExamloopSolveOptions,
): Promise<ExamloopSolveResult> {
  const doc = options.doc ?? null;
  const win = options.win ?? doc?.defaultView ?? null;
  if (options.signal?.aborted) return { outcome: 'error', reason: '已停止' };
  if (!doc) return { outcome: 'error', reason: '无法定位当前文档' };
  const entry = parseExamloopUrl(currentHref(win));
  if (entry) {
    const apiResult = await runExamloopApiRoute(entry, options);
    if (apiResult) return apiResult;
    options.logger?.info?.('examloop：API 路线不可用，回退 DOM 路线');
  } else {
    options.logger?.info?.('examloop：URL 无段式 ID，使用 DOM 路线');
  }
  return runExamloopDomRoute(doc, win, options);
}