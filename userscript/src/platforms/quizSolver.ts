/**
 * 雨课堂 / 知到自动答题执行器（MVP）。
 *
 * 流程：采集当前页题目 → 只保留选择/判断/填空题 → 批量请求大模型返回 JSON →
 * 按题回填（选项点击后校验选中态，填空按最小 maxlength/data-count 截断）→
 * 点击页面提交按钮。
 *
 * 安全边界（不伪造完成）：
 * - 页面没有可识别题目、或包含未适配题型（简答/问答/听力/编程等）→ 不调用 AI、
 *   不点击提交，直接返回 `skipped_unsupported`；
 * - 未配置 AI（`askAi` 缺失）→ 返回 `skipped_no_ai`；
 * - AI 调用失败、返回无法解析/拒答、答案越界、选项点击后未选中、填空写入失败、
 *   找不到提交按钮 → 返回 `error` 并说明原因，不返回 done；
 * - 只有全部题目都已填入且提交按钮已点击，才返回 `done`；页面已显示「已提交/
 *   已作答」时返回 `already_done`，不重复操作。
 */

import {
  fillTextInputVerified,
  safeClick,
  textAnswerMaxLength,
} from '../browser/domUtils';
import { limitTextAnswer } from '../core/answerParser';
import type { Logger } from '../core/logger';
import { isExamPage } from './examGuard';
import type { PlatformId } from './types';
import type { PlatformSolveResult } from './types';
import {
  isVisibleIn,
  parseQuizPage,
  parseZhidaoDialog,
  quizText,
  type ParsedQuizPage,
  type PlatformQuizQuestion,
} from './quizParser';

export interface QuizSolveResult extends PlatformSolveResult {
  /** 已成功填入答案的题目数。 */
  answered?: number;
}

export interface QuizSolverOptions {
  doc?: Document | null;
  win?: Window | null;
  platformId: PlatformId;
  platformName?: string;
  quizReason: string;
  signal?: AbortSignal;
  logger?: Logger;
  askAi?: (prompt: string) => Promise<string | null>;
  /** 点击提交后等待「提交成功」状态/确认弹窗的最长时间（默认 800ms，测试可缩短）。 */
  submitVerifyMs?: number;
}

const SELECTED_CLASS_RE =
  /^(?:is-checked|checked|active|selected|choosed|chosen|picked|is-active|current)$/i;
const SUBMIT_TEXT_RE = /提交|确定|确认|回答|交卷|保存/;
const SUBMITTED_TEXT_RE = /已提交|已作答|已完成|回答正确|回答错误/;
const SUBMIT_EXCLUDE_RE = /取消|关闭|上一题|下一题|返回|退出|已提交|已作答|查看解析|保存草稿/;
const MAX_PROMPT_QUESTIONS = 60;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function optionTextCore(text: string): string {
  return text.replace(/^\s*(?:[A-Za-z][.．、,:：)）]\s*|[（(][A-Za-z][)）]\s*)/, '').trim();
}

/** 选项是否处于选中态（类名 / aria / 子 input / 知到 SVG 图标）。 */
export function isQuizOptionSelected(option: {
  element: Element;
  clickTarget: Element;
}): boolean {
  const roots = [option.element, option.clickTarget];
  for (const root of roots) {
    if (!root) continue;
    if (
      root.getAttribute('aria-checked') === 'true' ||
      root.getAttribute('aria-selected') === 'true' ||
      root.getAttribute('aria-pressed') === 'true'
    ) {
      return true;
    }
    try {
      for (const cls of root.classList) {
        if (SELECTED_CLASS_RE.test(cls)) return true;
      }
      if (root.querySelector('input')?.checked) return true;
      if (root.matches('input') && (root as HTMLInputElement).checked) return true;
      const marked = root.querySelector(
        '.is-checked, .checked, .picked, .selected, .choosed, .chosen, [aria-checked="true"]',
      );
      if (marked) return true;
      const icons = root.querySelectorAll('use, [href], [xlink\\:href]');
      for (const icon of icons) {
        const href = String(
          icon.getAttribute('href') || icon.getAttribute('xlink:href') || '',
        );
        if (
          href &&
          /xuanzhong|zhongzhong|icon[_-]?(selected|checked|on)|radio[_-]?(on|checked|selected)/i.test(
            href,
          )
        ) {
          return true;
        }
      }
    } catch {
      // 忽略异常，继续尝试下一个信号
    }
  }
  return false;
}

async function selectQuizOption(
  option: PlatformQuizQuestion['options'][number],
  win: Window | null | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  if (isQuizOptionSelected(option)) return true;
  const targets: Element[] = [];
  const add = (el: Element | null | undefined): void => {
    if (el && !targets.includes(el)) targets.push(el);
  };
  add(option.clickTarget);
  add(option.element);
  try {
    add(option.element.querySelector('input'));
    add(option.element.querySelector('label'));
  } catch {
    // ignore
  }
  for (const target of targets) {
    safeClick(target, win);
    await delay(15);
    if (isQuizOptionSelected(option)) return true;
  }
  // 兜底：直接置 input.checked 并派发事件
  try {
    const input =
      option.element.matches('input')
        ? (option.element as HTMLInputElement)
        : option.element.querySelector('input');
    if (input) {
      input.checked = true;
      const view = win ?? option.element.ownerDocument?.defaultView ?? null;
      const Ctor =
        (view as unknown as { Event?: typeof Event } | null)?.Event ?? Event;
      input.dispatchEvent(new Ctor('input', { bubbles: true }));
      input.dispatchEvent(new Ctor('change', { bubbles: true }));
      await delay(10);
      if (input.checked || isQuizOptionSelected(option)) return true;
    }
  } catch {
    // ignore
  }
  return isQuizOptionSelected(option);
}

/** 构造批量答题提示词（要求模型只返回 JSON，便于离线测试与严格校验）。 */
export function buildQuizPrompt(questions: readonly PlatformQuizQuestion[]): string {
  const payload = questions.map((question) => {
    const item: Record<string, unknown> = {
      id: question.id,
      type: question.type,
      question: question.title,
    };
    if (question.options.length) {
      item.options = question.options.map((option) => `${option.letter}. ${option.text}`);
    }
    if (question.type === 'fill_blank') item.blanks = question.inputs.length;
    return item;
  });
  return [
    '你是严谨的答题助手，请作答以下题目。只输出一个 JSON 数组，不要输出 Markdown 代码块或任何解释。',
    '每项格式：{"id":"q1","answer":...}；规则：',
    '- single_choice：answer 为单个选项字母，如 "A"；',
    '- multiple_choice：answer 为选项字母数组，如 ["A","C"]；',
    '- true_false：answer 为 "对" 或 "错"；',
    '- fill_blank：answer 为字符串数组，按空格顺序给出每个空的答案；',
    '- 题干乱码或无法确定时 answer 为 null，不要猜测。',
    '题目列表：',
    JSON.stringify(payload),
  ].join('\n');
}

function stripCodeFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

/** 从模型回复中提取 JSON；无法解析时返回 undefined。 */
export function extractQuizJson(raw: string): unknown {
  const text = stripCodeFence(String(raw ?? ''));
  if (!text) return undefined;
  const attempts: string[] = [text];
  const arrayStart = text.indexOf('[');
  const arrayEnd = text.lastIndexOf(']');
  if (arrayStart >= 0 && arrayEnd > arrayStart) attempts.push(text.slice(arrayStart, arrayEnd + 1));
  const objStart = text.indexOf('{');
  const objEnd = text.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) attempts.push(text.slice(objStart, objEnd + 1));
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch {
      // try next
    }
  }
  return undefined;
}

export interface NormalizedAiAnswers {
  refused: boolean;
  answers: Map<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function answerFieldOf(item: Record<string, unknown>): unknown {
  if ('answer' in item) return item.answer;
  if ('answers' in item) return item.answers;
  if ('value' in item) return item.value;
  return undefined;
}

/** 把模型返回的 JSON 归一成 `题目 id → 原始答案` 映射。 */
export function normalizeQuizAiPayload(
  payload: unknown,
  questions: readonly PlatformQuizQuestion[],
): NormalizedAiAnswers {
  const answers = new Map<string, unknown>();
  if (isPlainObject(payload)) {
    if (payload.refuse === true || String(payload.type ?? '').toLowerCase() === 'refuse') {
      return { refused: true, answers };
    }
    if ('answers' in payload && (Array.isArray(payload.answers) || isPlainObject(payload.answers))) {
      return normalizeQuizAiPayload(payload.answers, questions);
    }
    if ('id' in payload && ('answer' in payload || 'answers' in payload || 'value' in payload)) {
      answers.set(String(payload.id), answerFieldOf(payload));
      return { refused: false, answers };
    }
    for (const [key, value] of Object.entries(payload)) {
      answers.set(key, value);
    }
    return { refused: false, answers };
  }
  if (Array.isArray(payload)) {
    const allObjects = payload.length > 0 && payload.every((item) => isPlainObject(item));
    if (allObjects) {
      payload.forEach((item, index) => {
        const record = item as Record<string, unknown>;
        const id =
          typeof record.id === 'string' || typeof record.id === 'number'
            ? String(record.id)
            : questions[index]?.id ?? `q${index + 1}`;
        const value = answerFieldOf(record);
        if (value !== undefined) answers.set(id, value);
      });
      return { refused: false, answers };
    }
    // 裸值数组：必须与题目数量一致才按位置映射，否则不猜
    if (payload.length === questions.length) {
      payload.forEach((value, index) => {
        const question = questions[index];
        if (question) answers.set(question.id, value);
      });
    } else if (payload.length === 1 && questions.length === 1) {
      answers.set(questions[0].id, payload[0]);
    }
    return { refused: false, answers };
  }
  return { refused: false, answers };
}

function textValueOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

function resolveOptionIndex(value: unknown, question: PlatformQuizQuestion): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const text = textValueOf(raw);
  if (!text) return null;
  const options = question.options;
  if (!options.length) return null;
  // 选项全文（去前缀）匹配优先于首字母提取
  const core = optionTextCore(text).toLowerCase();
  if (core) {
    const byText = options.findIndex(
      (option) => option.text.toLowerCase() === core || optionTextCore(option.text).toLowerCase() === core,
    );
    if (byText >= 0) return byText;
  }
  const letter = text.match(/^([A-Za-z])(?:[.．、,:：)）\s]|$)/)?.[1]?.toUpperCase() ?? '';
  if (letter) {
    const index = options.findIndex((option) => option.letter === letter);
    if (index >= 0) return index;
  }
  // 单独一个字母（如 "B"）
  const single = text.toUpperCase();
  if (single.length === 1) {
    const index = options.findIndex((option) => option.letter === single);
    if (index >= 0) return index;
  }
  return null;
}

function resolveMultipleIndices(
  value: unknown,
  question: PlatformQuizQuestion,
): number[] | null {
  const parts: unknown[] = Array.isArray(value) ? value : [value];
  const indices = new Set<number>();
  for (const part of parts) {
    if (Array.isArray(part)) {
      const nested = resolveMultipleIndices(part, question);
      if (!nested) continue;
      for (const index of nested) indices.add(index);
      continue;
    }
    const text = textValueOf(part);
    if (!text) continue;
    // "AC" / "A,C" / "A、C" 这类纯字母串
    if (/^[A-Za-z](?:[\s,，、;；|/]*[A-Za-z])*$/.test(text)) {
      const letters = text.toUpperCase().replace(/[^A-Z]/g, '');
      for (const letter of letters) {
        const index = question.options.findIndex((option) => option.letter === letter);
        if (index >= 0) indices.add(index);
      }
      continue;
    }
    const tokens = text.split(/[\s,，、;；|/]+/).filter(Boolean);
    if (tokens.length > 1) {
      for (const token of tokens) {
        const index = resolveOptionIndex(token, question);
        if (index !== null) indices.add(index);
      }
      continue;
    }
    const index = resolveOptionIndex(text, question);
    if (index !== null) indices.add(index);
  }
  if (!indices.size) return null;
  return [...indices].sort((a, b) => a - b);
}

function resolveTrueFalseIndex(
  value: unknown,
  question: PlatformQuizQuestion,
): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const text =
    typeof raw === 'boolean' ? (raw ? '对' : '错') : textValueOf(raw).trim();
  if (!text) return null;
  const options = question.options;
  if (!options.length) return null;
  // 选项文本为空时（学习通判断题 data=true/false、文本缺失）回退读 clickTarget
  // 的 `data` 值参与 wanted 匹配（'true'/'false' 已在 wanted 列表内）。
  const cores = options.map((option) => {
    const core = optionTextCore(option.text).replace(/[。.!！\s]/g, '').toLowerCase();
    if (core) return core;
    try {
      const data = String(option.clickTarget?.getAttribute?.('data') ?? '')
        .trim()
        .toLowerCase();
      if (data === 'true' || data === 'false') return data;
    } catch {
      // ignore
    }
    return '';
  });
  const positiveRe = /^(?:对|正确|是|true|t|yes|y|√|✓|a|1)$/i;
  const negativeRe = /^(?:错|错误|不正确|不对|不是|否|false|f|no|n|×|✗|x|b|0)$/i;
  const compact = text.replace(/[。.!！\s]/g, '').toLowerCase();
  if (/^[AB]$/i.test(compact)) {
    const index = compact.toUpperCase() === 'A' ? 0 : 1;
    return index < options.length ? index : null;
  }
  if (/^[01]$/.test(compact)) {
    const index = compact === '1' ? 0 : 1;
    return index < options.length ? index : null;
  }
  let positive = positiveRe.test(compact);
  let negative = negativeRe.test(compact);
  if (!positive && !negative) {
    if (/不正确|不对|不是|错误|错|false|no/i.test(text)) negative = true;
    else if (/正确|对|是|true|yes/i.test(text)) positive = true;
  }
  if (!positive && !negative) return null;
  const wanted = positive ? ['对', '正确', '是', 'true', 't', '√', '✓', '1'] : ['错', '错误', '否', 'false', 'f', '×', '0'];
  const matched = cores.findIndex((core) => wanted.includes(core));
  if (matched >= 0) return matched;
  return positive ? 0 : Math.min(1, options.length - 1);
}

function resolveFillAnswers(value: unknown, count: number): string[] | null {
  if (count <= 0) return null;
  let list: string[];
  if (Array.isArray(value)) {
    list = value.map((item) => textValueOf(item));
  } else {
    const single = textValueOf(value);
    if (!single) return null;
    if (count === 1) list = [single];
    else {
      const parts = single.split(/\s*[;；|]\s*/).map((part) => part.trim());
      if (parts.length !== count) return null;
      list = parts;
    }
  }
  if (count === 1) {
    const only = (list[0] ?? '').trim();
    return only ? [only] : null;
  }
  if (list.length < count) return null;
  const picked = list.slice(0, count).map((item) => item.trim());
  return picked.every(Boolean) ? picked : null;
}

/**
 * 按题型把答案写入页面（选项点击 / 填空写入）。export 供平台适配层复用
 * （学习通 chaoxingSolver 的 AI 路径）。
 */
export async function applyQuizAnswer(
  question: PlatformQuizQuestion,
  value: unknown,
  win: Window | null | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  if (question.type === 'fill_blank') {
    const answers = resolveFillAnswers(value, question.inputs.length);
    if (!answers) return false;
    for (let index = 0; index < question.inputs.length; index += 1) {
      if (signal?.aborted) return false;
      const input = question.inputs[index];
      const max = textAnswerMaxLength(input);
      const text = max > 0 ? limitTextAnswer(answers[index], max) : answers[index];
      if (!fillTextInputVerified(input, text, win)) return false;
    }
    return true;
  }
  if (question.type === 'single_choice' || question.type === 'true_false') {
    const index =
      question.type === 'true_false'
        ? resolveTrueFalseIndex(value, question)
        : resolveOptionIndex(value, question);
    if (index === null) return false;
    const option = question.options[index];
    if (!option) return false;
    return selectQuizOption(option, win, signal);
  }
  if (question.type === 'multiple_choice') {
    const indices = resolveMultipleIndices(value, question);
    if (!indices || !indices.length) return false;
    for (const index of indices) {
      const option = question.options[index];
      if (!option) return false;
      const ok = await selectQuizOption(option, win, signal);
      if (!ok) return false;
    }
    return true;
  }
  return false;
}

function isDisabledControl(el: Element): boolean {
  return (
    (el as HTMLButtonElement).disabled === true ||
    el.hasAttribute('disabled') ||
    el.getAttribute('aria-disabled') === 'true' ||
    /(?:^|\s)(?:is-disabled|disabled)(?:\s|$)/.test(String(el.className ?? ''))
  );
}

function findVisibleButtons(root: ParentNode, win?: Window | null): Element[] {
  let buttons: Element[] = [];
  try {
    buttons = [
      ...root.querySelectorAll(
        'button, .el-button, .btn, [role="button"], input[type="submit"], input[type="button"]',
      ),
    ];
  } catch {
    buttons = [];
  }
  return buttons.filter((el) => isVisibleIn(el, win));
}

function buttonTextOf(el: Element): string {
  if (el.tagName.toLowerCase() === 'input') {
    return String((el as HTMLInputElement).value ?? '').trim();
  }
  return quizText(el);
}

function findSubmitButton(
  root: ParentNode,
  win: Window | null | undefined,
  excludePattern: RegExp,
): Element | null {
  const buttons = findVisibleButtons(root, win);
  const matches = buttons.filter((el) => {
    const text = buttonTextOf(el);
    if (!text || !SUBMIT_TEXT_RE.test(text)) return false;
    if (excludePattern.test(text)) return false;
    if (isDisabledControl(el)) return false;
    return true;
  });
  // 优先「提交/提交答案/交卷」等强按钮，其次「确定/保存」
  matches.sort((a, b) => {
    const ta = buttonTextOf(a);
    const tb = buttonTextOf(b);
    const score = (text: string): number => {
      if (/提交答案|交卷/.test(text)) return 3;
      if (/提交/.test(text)) return 2;
      return 1;
    };
    return score(tb) - score(ta);
  });
  return matches[0] ?? null;
}

function hasSubmittedIndicator(root: ParentNode, win?: Window | null): boolean {
  for (const el of findVisibleButtons(root, win)) {
    if (SUBMITTED_TEXT_RE.test(buttonTextOf(el))) return true;
  }
  return false;
}

const SUBMIT_SUCCESS_TEXT_RE = /提交成功|保存成功|已提交|提交完成|回答正确|回答错误/;
const CONFIRM_DIALOG_SELECTOR =
  '.el-message-box, .el-dialog, .ant-modal, [role="dialog"], .modal, .confirm, [class*="message-box"], [class*="confirm"]';
const CONFIRM_TEXT_RE =
  /确认提交|确定提交|提交后不可修改|是否提交|确认交卷|确定交卷|确定要提交|确认要提交|提交试卷/;
const CONFIRM_BUTTON_RE = /^(?:确定|确认|提交|是的|是|继续)$/;
const DEFAULT_SUBMIT_VERIFY_MS = 800;

/** 查找「确认提交」弹窗及其确认按钮（排除取消/关闭/返回）。 */
function findConfirmDialog(
  doc: Document,
  win: Window | null | undefined,
): { root: Element; button: Element } | null {
  let candidates: Element[] = [];
  try {
    candidates = [...doc.querySelectorAll(CONFIRM_DIALOG_SELECTOR)];
  } catch {
    return null;
  }
  for (const root of candidates) {
    if (!isVisibleIn(root, win)) continue;
    const text = quizText(root);
    if (!text || !CONFIRM_TEXT_RE.test(text)) continue;
    const button = findVisibleButtons(root, win).find((el) => {
      const label = buttonTextOf(el).replace(/\s+/g, '');
      return (
        CONFIRM_BUTTON_RE.test(label) &&
        !/取消|关闭|返回|放弃/.test(label) &&
        !isDisabledControl(el)
      );
    });
    if (button) return { root, button };
  }
  return null;
}

/** 提交后的成功信号：弹窗消失、提交按钮隐藏/禁用、或页面出现成功文案。 */
function submitLooksSuccessful(
  doc: Document,
  win: Window | null | undefined,
  submit: Element | null,
  dialogRoot: Element | null,
): boolean {
  if (dialogRoot && !isVisibleIn(dialogRoot, win)) return true;
  if (submit && (!submit.isConnected || !isVisibleIn(submit, win) || isDisabledControl(submit))) {
    return true;
  }
  const text = doc.body ? quizText(doc.body) : '';
  return Boolean(text && SUBMIT_SUCCESS_TEXT_RE.test(text));
}

/**
 * 点击提交后等待确认弹窗/成功状态；超时未确认则返回 success=false，
 * 由调用方返回 error（绝不把「只是点了一下按钮」当成已提交）。
 */
async function waitForSubmitResult(
  doc: Document,
  win: Window | null | undefined,
  submit: Element,
  dialogRoot: Element | null,
  waitMs: number,
): Promise<{ confirmed: boolean; success: boolean }> {
  const deadline = Date.now() + Math.max(0, Math.trunc(waitMs));
  let confirmed = false;
  while (Date.now() <= deadline) {
    if (!confirmed) {
      const dialog = findConfirmDialog(doc, win);
      if (dialog) {
        safeClick(dialog.button, win);
        confirmed = true;
        await delay(40);
        continue;
      }
    }
    if (submitLooksSuccessful(doc, win, submit, dialogRoot)) {
      return { confirmed, success: true };
    }
    await delay(40);
  }
  if (!confirmed) {
    const dialog = findConfirmDialog(doc, win);
    if (dialog) {
      safeClick(dialog.button, win);
      confirmed = true;
      await delay(40);
    }
  }
  if (submitLooksSuccessful(doc, win, submit, dialogRoot)) {
    return { confirmed, success: true };
  }
  return { confirmed, success: false };
}

function questionTypesOf(questions: readonly PlatformQuizQuestion[]): string[] {
  return [...new Set(questions.map((question) => question.type))];
}

function unsupportedSummary(questions: readonly PlatformQuizQuestion[]): string {
  const unsupported = questions.filter((question) => question.type === 'unsupported');
  return `${unsupported.length} 道未适配题型（仅支持选择/判断/填空，未作答、未提交）`;
}

async function askAiForQuestions(
  questions: readonly PlatformQuizQuestion[],
  options: QuizSolverOptions,
): Promise<{ map?: Map<string, unknown>; error?: string; refused?: boolean }> {
  if (!options.askAi) return { error: '未配置 AI，无法自动作答' };
  let raw: string | null;
  try {
    raw = await options.askAi(buildQuizPrompt(questions));
  } catch (error) {
    return { error: `AI 调用失败：${error instanceof Error ? error.message : String(error)}` };
  }
  if (options.signal?.aborted) return { error: '已停止' };
  if (!raw || !String(raw).trim()) return { error: 'AI 未返回内容' };
  const payload = extractQuizJson(String(raw));
  if (payload === undefined) return { error: 'AI 返回内容无法解析为 JSON' };
  const normalized = normalizeQuizAiPayload(payload, questions);
  if (normalized.refused) return { refused: true, error: 'AI 拒答（题目可能乱码或超出能力范围）' };
  const missing = questions.filter((question) => !normalized.answers.has(question.id));
  if (missing.length === questions.length) return { error: 'AI 返回中没有可用的题目答案' };
  return { map: normalized.answers };
}

async function solveZhidaoDialog(
  doc: Document,
  initial: ParsedQuizPage,
  options: QuizSolverOptions,
): Promise<QuizSolveResult> {
  const win = options.win ?? doc.defaultView ?? null;
  let dialogRoot = initial.questions[0]?.root ?? doc.querySelector('#playTopic-dialog');
  const visiblePagers = (): Element[] =>
    dialogRoot
      ? [...dialogRoot.querySelectorAll('.el-pager .number')].filter((el) => isVisibleIn(el, win))
      : [];
  const pageCount = Math.max(1, visiblePagers().length);
  const answeredQuestions: PlatformQuizQuestion[] = [];
  let answered = 0;
  let previousText = '';

  for (let page = 0; page < pageCount; page += 1) {
    if (options.signal?.aborted) return { outcome: 'error', reason: '已停止' };
    if (page > 0) {
      // 分页节点可能被 Vue 重新渲染：每页重新查询，避免拿到已卸载的旧节点。
      const number = visiblePagers()[page];
      if (!number) break;
      safeClick(number, win);
      const deadline = Date.now() + 300;
      while (Date.now() < deadline) {
        await delay(30);
        const probe = parseZhidaoDialog(doc, win, page);
        if (probe && quizText(probe.root) !== previousText) break;
      }
    }
    const question = parseZhidaoDialog(doc, win, page);
    if (!question) continue;
    dialogRoot = question.root;
    previousText = quizText(question.root);
    // 弹题里若出现 checkbox（多选）但容器里没有显式题型标签，用 checkbox 信号修正
    if (question.type === 'single_choice' && question.typeText === '') {
      const hasCheckbox = Boolean(
        question.root.querySelector('.el-checkbox, input[type="checkbox"], [role="checkbox"]'),
      );
      if (hasCheckbox) question.type = 'multiple_choice';
    }
    if (question.type === 'unsupported') {
      return {
        outcome: 'skipped_unsupported',
        reason: `${options.platformName ?? '平台'}课中弹题包含未适配题型（仅支持选择/判断/填空，未提交）`,
        question_types: ['unsupported'],
      };
    }
    if (!options.askAi) {
      return {
        outcome: 'skipped_no_ai',
        reason: '未配置 AI，无法自动作答（请先在设置中配置大模型）',
        question_types: questionTypesOf([question]),
      };
    }
    const ai = await askAiForQuestions([question], options);
    if (!ai.map || ai.error) {
      return {
        outcome: 'error',
        reason: `第 ${page + 1} 题：${ai.error ?? 'AI 未返回有效答案'}`,
        question_types: questionTypesOf([question]),
      };
    }
    const value = ai.map.get(question.id);
    const ok = await applyQuizAnswer(question, value, win, options.signal);
    if (!ok) {
      return {
        outcome: 'error',
        reason: `第 ${page + 1} 题答案未能填入页面（AI 返回不符合题型或选项未选中）`,
        question_types: questionTypesOf([question]),
      };
    }
    answered += 1;
    answeredQuestions.push(question);
  }

  if (!answered) {
    return { outcome: 'skipped_unsupported', reason: options.quizReason };
  }
  const submitRoot = dialogRoot ?? doc;
  const submit = findSubmitButton(submitRoot, win, /关闭|取消/);
  if (!submit) {
    return {
      outcome: 'error',
      reason: `已填 ${answered} 题，但未找到弹题提交按钮，未提交`,
      answered,
      question_types: questionTypesOf(answeredQuestions),
    };
  }
  safeClick(submit, win);
  const verify = await waitForSubmitResult(
    doc,
    win,
    submit,
    dialogRoot,
    options.submitVerifyMs ?? DEFAULT_SUBMIT_VERIFY_MS,
  );
  if (!verify.success) {
    return {
      outcome: 'error',
      reason: `已填 ${answered} 题并点击提交，但未检测到提交成功状态，请手动确认是否提交`,
      answered,
      question_types: questionTypesOf(answeredQuestions),
    };
  }
  options.logger?.info?.(
    `${options.platformName ?? '平台'}：已作答并提交 ${answered} 题${verify.confirmed ? '（已确认提交弹窗）' : ''}`,
  );
  return {
    outcome: 'done',
    reason: `已作答并提交 ${answered} 题`,
    answered,
    question_types: questionTypesOf(answeredQuestions),
  };
}

/**
 * 执行当前页自动答题（由平台适配器在识别为 quiz/homework 任务时调用）。
 */
export async function solveQuizPage(options: QuizSolverOptions): Promise<QuizSolveResult> {
  const doc = options.doc ?? null;
  const win = options.win ?? doc?.defaultView ?? null;
  if (options.signal?.aborted) return { outcome: 'error', reason: '已停止' };
  if (!doc) return { outcome: 'skipped_unsupported', reason: options.quizReason };
  // 考试页硬拦截：即使直接打开考试 URL，也不得按普通 quiz 自动作答/提交。
  if (isExamPage(doc, win)) {
    return {
      outcome: 'skipped_unsupported',
      reason: `${options.platformName ?? '平台'}：检测到考试页，已跳过自动作答`,
    };
  }

  const parsed = parseQuizPage(doc, win);
  if (parsed.scene === 'none' || !parsed.questions.length) {
    return { outcome: 'skipped_unsupported', reason: options.quizReason };
  }
  if (parsed.scene === 'zhidao_dialog') {
    return solveZhidaoDialog(parsed.doc ?? doc, parsed, options);
  }

  const targetDoc = parsed.doc ?? doc;
  const questions = parsed.questions;
  const allTypes = questionTypesOf(questions);
  if (questions.some((question) => question.type === 'unsupported')) {
    return {
      outcome: 'skipped_unsupported',
      reason: `${options.platformName ?? '平台'}当前页面包含 ${unsupportedSummary(questions)}`,
      question_types: allTypes,
    };
  }

  // 已提交页面：不重复作答/点击
  const submittedScopes = [
    targetDoc,
    ...(parsed.scene === 'yuketang_exercise'
      ? [...targetDoc.querySelectorAll('.container-problem, .problem-box, .problem-fixedbar')]
      : []),
  ];
  if (submittedScopes.some((scope) => hasSubmittedIndicator(scope, win))) {
    return {
      outcome: 'already_done',
      reason: '页面已提交，无需重复作答',
      question_types: allTypes,
    };
  }

  if (!options.askAi) {
    return {
      outcome: 'skipped_no_ai',
      reason: '未配置 AI，无法自动作答（请先在设置中配置大模型）',
      question_types: allTypes,
    };
  }

  let answered = 0;
  const failed: string[] = [];
  for (let start = 0; start < questions.length; start += MAX_PROMPT_QUESTIONS) {
    const batch = questions.slice(start, start + MAX_PROMPT_QUESTIONS);
    if (options.signal?.aborted) return { outcome: 'error', reason: '已停止' };
    const ai = await askAiForQuestions(batch, options);
    if (!ai.map || ai.error) {
      return {
        outcome: 'error',
        reason: `${ai.error ?? 'AI 未返回有效答案'}${answered ? `（已填 ${answered} 题，未提交）` : ''}`,
        answered,
        question_types: allTypes,
      };
    }
    for (const question of batch) {
      if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', answered };
      const value = ai.map.get(question.id);
      const ok = await applyQuizAnswer(question, value, win, options.signal);
      if (ok) answered += 1;
      else failed.push(question.id);
    }
    if (failed.length) break;
  }

  if (failed.length) {
    return {
      outcome: 'error',
      reason: `有 ${failed.length} 题答案未能填入页面（${failed.join(', ')}），未提交`,
      answered,
      question_types: allTypes,
    };
  }

  // 提交按钮：雨课堂优先在题目容器/fixedbar 内找，知到作业在整页找
  const rawScopes: Array<ParentNode | null> =
    parsed.scene === 'yuketang_exercise'
      ? [
          targetDoc.querySelector('.problem-fixedbar'),
          targetDoc.querySelector('.container-problem'),
          targetDoc,
        ]
      : [targetDoc];
  const submitScopes: ParentNode[] = rawScopes.filter(
    (scope): scope is ParentNode => Boolean(scope),
  );
  const submitExclude =
    parsed.scene === 'yuketang_exercise' ? new RegExp(`${SUBMIT_EXCLUDE_RE.source}|作业|交卷`) : SUBMIT_EXCLUDE_RE;
  let submit: Element | null = null;
  for (const scope of submitScopes) {
    submit = findSubmitButton(scope, win, submitExclude);
    if (submit) break;
  }
  if (!submit) {
    return {
      outcome: 'error',
      reason: `已填 ${answered} 题，但未找到提交按钮，请手动提交`,
      answered,
      question_types: allTypes,
    };
  }
  if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', answered };
  safeClick(submit, win);
  const verify = await waitForSubmitResult(
    targetDoc,
    win,
    submit,
    null,
    options.submitVerifyMs ?? DEFAULT_SUBMIT_VERIFY_MS,
  );
  if (!verify.success) {
    return {
      outcome: 'error',
      reason: `已填 ${answered} 题并点击提交，但未检测到提交成功状态，请手动确认是否提交`,
      answered,
      question_types: allTypes,
    };
  }
  options.logger?.info?.(
    `${options.platformName ?? '平台'}：已作答并提交 ${answered} 题${verify.confirmed ? '（已确认提交弹窗）' : ''}`,
  );
  return {
    outcome: 'done',
    reason: `已作答并提交 ${answered} 题`,
    answered,
    question_types: allTypes,
  };
}
