/**
 * 学习通 work/练习自动作答（DOM 路线）。
 *
 * 真机结构（2026-12-27 侦察 + CDP 实证，劳动教育 4.8 章 120 题 doHomeWorkNew）：
 * - 导航链：课程目录 → `.chapter_item`（toOld）→ 顶层 studentstudy → `prev_ul li`
 *   （changeDisplayContent）→ iframe knowledge/cards → `iframe[jobid]`（ananas work 壳）
 *   → 壳内 `frame_content` = mooc-ans/api/work → 作答页 doHomeWorkNew / 已批阅
 *   selectWorkQuestionYiPiYue。ktoken/enc 为一次性凭据，只能走点击链不能存深链。
 * - 题目：`.TiMu.newTiMu`（data=序号）；题号 `i.fl` + 题干 `div.fontLabel`（作答页）
 *   或 `.qtContent`（已批阅页）；题型 `span.newZy_TItle`【单选题/多选题/判断题】。
 * - 选项：`li[onclick*="addChoice"]`（单选/判断，qtype 0/3，role=radio）与
 *   `li[onclick*="addMultipleChoice"]`（多选，qtype 1，role=checkbox）；内部
 *   `span.num_option/qid`、`span.num_option_dx` 的 `data=` 存真实字母（A..D 或
 *   true/false，`#randomOptions=true` 乱序展示）；文本 `a.fl.after`；onclick 挂在
 *   li 上 → clickTarget = li 本身。
 * - 作答：safeClick(li) 触发 addChoice → 选中态 `li aria-checked=true` +
 *   `span.num_option.check_answer` / `.num_option_dx.check_answer_dx`；答案串写入
 *   hidden `#answer<qid>` / `#answercheck<qid>`。
 * - 提交：`a.btnSubmit[role=button]`「提交」（onclick=btnBlueSubmit →
 *   validateTimeNew → toadd POST）；`a.btnSave`「暂时保存」（noSubmit）必须排除。
 *   提交成功信号：URL 跳转/断连、`stuStatus==5` workPop 弹窗（确定→data.url）。
 *
 * 答案来源优先级：
 * 1. GM 答案缓存 `unipus.chaoxing.answers.v1`（已批阅视图 `.correctAnswerBx` /
 *    `.myAnswerBx`+`.marking_dui` 按 qId  harvested）——按选项 `data=` 真实字母
 *    匹配，乱序展示安全；
 * 2. AI 批量（buildQuizPrompt 复用，>60 题自动分批）——按展示字母作答；
 * 3. cxsecret 缺字题（映射表无法还原）→ 无缓存时计 failed，不猜、不伪 done。
 *
 * 安全边界：只有全部题目填入且提交后检测到成功信号（断连/成功文案/确认弹窗）
 * 才返回 done；弹窗不消失不断连、validate 失败 toast+reload 等均报 error。
 */

import { isReallyVisible, safeClick } from '../browser/domUtils';
import { gmGetValue, gmSetValue } from '../core/gm';
import type { Logger } from '../core/logger';
import type { PlatformSolveResult } from './types';
import { compactText } from './dom';
import { isExamPage } from './examGuard';
import { quizText, type PlatformQuizQuestion, type PlatformQuizType } from './quizParser';
import {
  applyQuizAnswer,
  buildQuizPrompt,
  extractQuizJson,
  isQuizOptionSelected,
  normalizeQuizAiPayload,
} from './quizSolver';
import { CHAOXING_SECRET_MAP, decodeChaoxingSecretText } from './chaoxingSecretMap';

// ---------------------------------------------------------------------------
// cxsecret 页面字体 cmap 实时读取（缺字精确判定）
// ---------------------------------------------------------------------------

function decodeBase64Bytes(b64: string, atob: (text: string) => string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** 解析内联 TTF 的 cmap（fmt4/fmt12，全部 platform）→ 码位集合。 */
function readTtfCmapCodepoints(bytes: Uint8Array): Set<number> | null {
  if (bytes.length < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number): number => view.getUint16(o);
  const u32 = (o: number): number => view.getUint32(o);
  const numTables = u16(4);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i += 1) {
    const off = 12 + i * 16;
    if (off + 8 > bytes.length) break;
    const tag = String.fromCharCode(
      bytes[off],
      bytes[off + 1],
      bytes[off + 2],
      bytes[off + 3],
    );
    if (tag === 'cmap') {
      cmapOffset = u32(off + 8);
      break;
    }
  }
  if (cmapOffset < 0 || cmapOffset + 4 > bytes.length) return null;
  const numSubtables = u16(cmapOffset + 2);
  const out = new Set<number>();
  for (let i = 0; i < numSubtables; i += 1) {
    const rec = cmapOffset + 4 + i * 8;
    if (rec + 8 > bytes.length) break;
    const sub = cmapOffset + u32(rec + 4);
    if (sub + 4 > bytes.length) continue;
    const format = u16(sub);
    if (format === 4) {
      if (sub + 14 > bytes.length) continue;
      const segCount = u16(sub + 6) / 2;
      const endAt = sub + 14;
      const startAt = endAt + segCount * 2 + 2;
      const deltaAt = startAt + segCount * 2;
      const rangeAt = deltaAt + segCount * 2;
      for (let s = 0; s < segCount; s += 1) {
        const endCode = u16(endAt + s * 2);
        const startCode = u16(startAt + s * 2);
        const idDelta = view.getInt16(deltaAt + s * 2);
        const idRangeOffset = u16(rangeAt + s * 2);
        if (startCode === 0xffff && endCode === 0xffff) continue;
        for (let cp = startCode; cp <= endCode; cp += 1) {
          if (idRangeOffset === 0) {
            if (((cp + idDelta) & 0xffff) !== 0) out.add(cp);
          } else {
            const addr = rangeAt + s * 2 + idRangeOffset + (cp - startCode) * 2;
            if (addr + 2 <= bytes.length) {
              const gid = u16(addr);
              if (gid !== 0) out.add(cp);
            }
          }
        }
      }
    } else if (format === 12) {
      if (sub + 16 > bytes.length) continue;
      const numGroups = u32(sub + 12);
      for (let g = 0; g < numGroups; g += 1) {
        const at = sub + 16 + g * 12;
        if (at + 12 > bytes.length) break;
        const start = u32(at);
        const end = u32(at + 4);
        const startGid = u32(at + 8);
        for (let cp = start; cp <= end; cp += 1) {
          if (startGid + (cp - start) !== 0) out.add(cp);
        }
      }
    }
  }
  return out.size ? out : null;
}

/**
 * 读取页面 `font-cxsecret` 内联字体的 cmap 码位集合：cmap 内但离线映射表缺字 =
 * 该页字体有新混淆码位（精确缺字判定）；cmap 外的码位是回退渲染的真实汉字，
 * 不计缺字。读不到（无 styleSheets/无该字体/解析失败）返回 null → 回退区段判定。
 */
export function readChaoxingSecretCodepoints(doc: Document | null): Set<number> | null {
  if (!doc) return null;
  try {
    const win = doc.defaultView ?? null;
    const winAtob = typeof win?.atob === 'function' ? win.atob.bind(win) : null;
    const globalAtob = typeof atob === 'function' ? atob : null;
    const decodeB64 = winAtob ?? globalAtob;
    if (!decodeB64) return null;
    const sheets = doc.styleSheets as unknown as {
      length: number;
      [index: number]: CSSStyleSheet;
    };
    try {
      void sheets.length;
    } catch {
      return null;
    }
    for (let i = 0; i < sheets.length; i += 1) {
      const sheet = sheets[i];
      let rules: { length: number; [index: number]: CSSRule } | null;
      try {
        rules = sheet.cssRules as unknown as { length: number; [index: number]: CSSRule };
      } catch {
        continue;
      }
      if (!rules) continue;
      for (let j = 0; j < rules.length; j += 1) {
        const rule = rules[j] as CSSRule & { style?: CSSStyleDeclaration };
        if (!rule?.style) continue;
        const family = String(rule.style.getPropertyValue?.('font-family') ?? '');
        if (!/cxsecret/i.test(family)) continue;
        const src = String(rule.style.getPropertyValue?.('src') ?? '');
        const match = src.match(/base64,\s*([^"')\s]+)/);
        if (!match) continue;
        const bytes = decodeBase64Bytes(match[1], decodeB64);
        const codepoints = readTtfCmapCodepoints(bytes);
        if (codepoints) return codepoints;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export type ChaoxingSolveOutcome = PlatformSolveResult & { answered?: number };

/** GM 答案缓存键（照 engine/sessionStore.ts 的 `unipus.*.v1` 约定）。 */
export const CHAOXING_ANSWERS_KEY = 'unipus.chaoxing.answers.v1';

const OPTION_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const OPTION_SPAN_SELECTOR = 'span.num_option, span.num_option_dx';
const OPTION_LI_SELECTOR =
  'li[onclick*="addChoice"], li[onclick*="addMultipleChoice"]';
/** 未适配题型（填空/简答/材料/连线等）：整页跳过，不猜。 */
const CX_UNSUPPORTED_TYPE_RE =
  /填空|简答|问答|论述|名词解释|材料分析|材料题|完形|连线|排序|阅读|听力|口语|作文|写作|计算|翻译|程序|操作题/;
const MAX_PROMPT_QUESTIONS = 60;
const DEFAULT_SUBMIT_VERIFY_MS = 8000;
const SUBMIT_VERIFY_POLL_MS = 250;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

/** 递归收集当前页与同源 iframe 文档（学习通章节/练习都在 iframe 里）。 */
export function collectChaoxingDocuments(root: Document | null): Document[] {
  const result: Document[] = [];
  const seen = new Set<Document>();
  const walk = (doc: Document | null, depth: number): void => {
    if (!doc || seen.has(doc) || depth > 4) return;
    seen.add(doc);
    result.push(doc);
    for (const frame of doc.querySelectorAll('iframe')) {
      let child: Document | null = null;
      try {
        child = frame.contentDocument;
      } catch {
        child = null;
      }
      if (child?.body) walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return result;
}

// ---------------------------------------------------------------------------
// 题目解析
// ---------------------------------------------------------------------------

export interface ChaoxingParsedQuestion extends PlatformQuizQuestion {
  /** 学习通题库稳定 qId（选项 `qid` / `answer<qid>` / 已批阅 `data`）；无则 `idx:<n>`。 */
  qid: string;
  /** 每个选项 `span.num_option(_dx)` 的 `data=` 值（真实字母 A..D 或 true/false）。 */
  dataLetters: string[];
  /** cxsecret 混淆码位在映射表缺字（题面不可靠 → 无缓存时计 failed）。 */
  undecoded: boolean;
}

function chaoxingQidOf(root: Element, index: number): string {
  const data = String(root.getAttribute('data') ?? '').trim();
  if (/^\d{6,}$/.test(data)) return data;
  const li = root.querySelector(OPTION_LI_SELECTOR);
  const qid = li?.getAttribute('qid')?.trim() ?? '';
  if (/^\d+$/.test(qid)) return qid;
  const span = root.querySelector(OPTION_SPAN_SELECTOR);
  const name = span?.getAttribute('name') ?? '';
  const nameMatch = name.match(/answer(?:check)?(\d+)/);
  if (nameMatch) return nameMatch[1];
  const classMatch = (span?.getAttribute('class') ?? '').match(/choice(\d+)/);
  if (classMatch) return classMatch[1];
  const id = root.id ?? '';
  if (/^question\d+$/i.test(id)) return id.replace(/^question/i, '');
  return `idx:${index}`;
}

function dataLetterOf(li: Element): string {
  const span = li.querySelector(OPTION_SPAN_SELECTOR);
  return String(span?.getAttribute('data') ?? '').trim();
}

/** 元素文本解码：仅 `font-cxsecret`（自身或祖先）元素走 cxsecret 还原。 */
function decodeElementText(
  el: Element | null | undefined,
  map: Readonly<Record<string, string>>,
  secretCodepoints: Set<number> | null,
): { text: string; missing: number[] } {
  if (!el) return { text: '', missing: [] };
  const raw = quizText(el);
  let secret = false;
  try {
    secret = el.matches('.font-cxsecret') || Boolean(el.closest('.font-cxsecret'));
  } catch {
    secret = false;
  }
  if (!secret) return { text: raw, missing: [] };
  return decodeChaoxingSecretText(raw, map, secretCodepoints);
}

function chaoxingTypeOf(typeText: string, lis: readonly Element[]): PlatformQuizType {
  if (/单选/.test(typeText)) return 'single_choice';
  if (/多选/.test(typeText)) return 'multiple_choice';
  if (/判断/.test(typeText)) return 'true_false';
  if (CX_UNSUPPORTED_TYPE_RE.test(typeText)) return 'unsupported';
  const qtypes = new Set(lis.map((li) => li.getAttribute('qtype') ?? ''));
  const roles = new Set(lis.map((li) => li.getAttribute('role') ?? ''));
  if (roles.has('checkbox') || qtypes.has('1')) return 'multiple_choice';
  if (qtypes.has('3')) return 'true_false';
  if (qtypes.has('0') || roles.has('radio')) return 'single_choice';
  if (lis.length >= 2) return 'single_choice';
  return 'unsupported';
}

export interface ParseChaoxingOptions {
  secretMap?: Readonly<Record<string, string>>;
  /** 页面字体 cmap 码位集合；缺省从 doc 实时读取（读不到回退 RANGES 区段判定）。 */
  secretCodepoints?: Set<number> | null;
}

/** 解析作答页/已批阅页的全部 `.TiMu` 题目（本地解析，不动 quizParser）。 */
export function parseChaoxingQuestions(
  doc: Document | null,
  win?: Window | null,
  options?: ParseChaoxingOptions,
): ChaoxingParsedQuestion[] {
  if (!doc) return [];
  void win;
  const map = options?.secretMap ?? CHAOXING_SECRET_MAP;
  const secretCodepoints =
    options?.secretCodepoints !== undefined
      ? options.secretCodepoints
      : readChaoxingSecretCodepoints(doc);
  let roots: Element[];
  try {
    roots = [...doc.querySelectorAll('.TiMu')];
  } catch {
    return [];
  }
  const questions: ChaoxingParsedQuestion[] = [];
  roots.forEach((root, index) => {
    const titleEl =
      root.querySelector('.Zy_TItle .qtContent') ??
      root.querySelector('.Zy_TItle .fontLabel') ??
      root.querySelector('.Zy_TItle');
    const typeText = quizText(root.querySelector('.newZy_TItle'));
    const lis = [...root.querySelectorAll(OPTION_LI_SELECTOR)];
    const type = chaoxingTypeOf(typeText, lis);
    const titleDecode = decodeElementText(titleEl, map, secretCodepoints);
    let title = titleDecode.text;
    if (typeText) title = title.split(typeText).join('');
    title = title.replace(/^\s*\d+\s*/, '').trim().slice(0, 2000);
    const missing = [...titleDecode.missing];
    const optionItems: ChaoxingParsedQuestion['options'] = [];
    const dataLetters: string[] = [];
    lis.forEach((li, optionIndex) => {
      const decoded = decodeElementText(li, map, secretCodepoints);
      let text = decoded.text.replace(/^[A-Za-z]\s*/, '').trim();
      if (!text) {
        const after = li.querySelector('a.fl.after');
        if (after) text = quizText(after).replace(/^[A-Za-z]\s*/, '').trim();
      }
      const dataLetter = dataLetterOf(li);
      dataLetters.push(dataLetter);
      missing.push(...decoded.missing);
      optionItems.push({
        index: optionIndex,
        letter: OPTION_LETTERS[optionIndex] ?? String(optionIndex + 1),
        text,
        element: li.querySelector('a.fl.after') ?? li.querySelector(OPTION_SPAN_SELECTOR) ?? li,
        clickTarget: li,
      });
    });
    questions.push({
      id: `q${index + 1}`,
      index,
      type,
      typeText,
      title,
      options: optionItems,
      inputs: [],
      root,
      qid: chaoxingQidOf(root, index),
      dataLetters,
      undecoded: missing.length > 0,
    });
  });
  return questions;
}

function questionTypesOf(questions: readonly PlatformQuizQuestion[]): string[] {
  return [...new Set(questions.map((question) => question.type))];
}

// ---------------------------------------------------------------------------
// cxsecret 缺字题的「不可答」判定已在 parse（undecoded）；这里做答案缓存。
// ---------------------------------------------------------------------------

/** 已批阅视图抽取 qid → 答案（正确答案优先；「我的答案」需 ✓ 判对才可信）。 */
export function harvestChaoxingAnswerCache(
  doc: Document | null,
  _win?: Window | null,
): Map<string, string> {
  const out = new Map<string, string>();
  if (!doc) return out;
  const roots = [...doc.querySelectorAll('.TiMu')];
  roots.forEach((root, index) => {
    const correct = quizText(root.querySelector('.correctAnswerBx .answerCon'));
    let answer = correct;
    if (!answer) {
      const marked =
        Boolean(root.querySelector('.marking_dui')) &&
        !root.querySelector('.marking_cuoo');
      if (marked) answer = quizText(root.querySelector('.myAnswerBx .answerCon'));
    }
    if (!answer) return;
    const qid = chaoxingQidOf(root, index);
    if (qid && !qid.startsWith('idx:')) out.set(qid, answer);
  });
  return out;
}

interface ChaoxingAnswerStore {
  answers: Record<string, string>;
  updatedAt: number;
}

/** 读取 GM 答案缓存（qid → 答案字母串/对·错）。 */
export function loadChaoxingAnswerCache(): Record<string, string> {
  const store = gmGetValue<ChaoxingAnswerStore>(CHAOXING_ANSWERS_KEY, {
    answers: {},
    updatedAt: 0,
  });
  if (store && typeof store === 'object' && store.answers && typeof store.answers === 'object') {
    return store.answers;
  }
  return {};
}

/** 合并写入 GM 答案缓存。 */
export function saveChaoxingAnswers(entries: Record<string, string>): void {
  const keys = Object.keys(entries ?? {});
  if (!keys.length) return;
  const current = loadChaoxingAnswerCache();
  gmSetValue(CHAOXING_ANSWERS_KEY, {
    answers: { ...current, ...entries },
    updatedAt: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// 缓存答案应用（按选项 data= 真实字母匹配，乱序展示安全）
// ---------------------------------------------------------------------------

const TF_POSITIVE_RE = /^(?:对|正确|是|true|t|yes|y|√|✓|a|1)$/i;
const TF_NEGATIVE_RE = /^(?:错|错误|不正确|不对|否|false|f|no|n|×|✗|x|b|0)$/i;

function tfWantedPositive(text: string): boolean | null {
  const compact = String(text ?? '').replace(/[。.!！\s]/g, '').toLowerCase();
  if (!compact) return null;
  if (TF_POSITIVE_RE.test(compact)) return true;
  if (TF_NEGATIVE_RE.test(compact)) return false;
  // 判断题 A=对、B=错（已批阅视图字母）
  if (/^[ab]$/.test(compact)) return compact === 'a';
  if (/不正确|不对|不是|错误|错|false|no/i.test(text)) return false;
  if (/正确|对|是|true|yes/i.test(text)) return true;
  return null;
}

/** 缓存答案 → 待点击的选项 li（按 `data=` 真实字母匹配，乱序展示安全）。 */
function cachedTargetOptions(
  question: ChaoxingParsedQuestion,
  answerText: string,
): Element[] | null {
  const options = question.options;
  if (!options.length) return null;
  const raw = String(answerText ?? '').trim();
  if (!raw) return null;
  if (question.type === 'multiple_choice') {
    const letters = raw.toUpperCase().replace(/[^A-Z]/g, '');
    if (!letters) return null;
    const targets: Element[] = [];
    for (const letter of new Set(letters.split(''))) {
      const option = options.find(
        (item) => question.dataLetters[item.index]?.toUpperCase() === letter,
      );
      if (!option) return null;
      targets.push(option.clickTarget);
    }
    return targets.length ? targets : null;
  }
  if (question.type === 'true_false') {
    const positive = tfWantedPositive(raw);
    if (positive === null) return null;
    const want = positive ? 'true' : 'false';
    const byData = options.find(
      (option) => question.dataLetters[option.index]?.toLowerCase() === want,
    );
    if (byData) return [byData.clickTarget];
    // data 存字母（A=对 B=错）的变体
    const byLetter = options.find((option) => {
      const letter = (question.dataLetters[option.index] ?? '').toUpperCase();
      return (letter === 'A' && positive) || (letter === 'B' && !positive);
    });
    return byLetter ? [byLetter.clickTarget] : null;
  }
  // single_choice：取首个 A-Z 字母按 data 真实字母匹配
  const match = raw.toUpperCase().match(/[A-Z]/);
  if (!match) return null;
  const option = options.find(
    (item) => question.dataLetters[item.index]?.toUpperCase() === match[0],
  );
  return option ? [option.clickTarget] : null;
}

/** 应用缓存答案：safeClick(li) 触发 addChoice/addMultipleChoice，aria 选中确认。 */
export async function applyChaoxingCachedAnswer(
  question: ChaoxingParsedQuestion,
  answerText: string,
  win: Window | null | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const targets = cachedTargetOptions(question, answerText);
  if (!targets || !targets.length) return false;
  for (const target of targets) {
    if (signal?.aborted) return false;
    if (isQuizOptionSelected({ element: target, clickTarget: target })) continue;
    safeClick(target, win);
    await delay(20);
    if (isQuizOptionSelected({ element: target, clickTarget: target })) continue;
    safeClick(target.querySelector('a.fl.after') ?? target, win);
    await delay(20);
    if (isQuizOptionSelected({ element: target, clickTarget: target })) continue;
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 提交按钮与提交结果校验（work 定制：断连/成功文案/workPop 确定弹窗）
// ---------------------------------------------------------------------------

const CX_SUBMIT_TEXT_RE = /提交/;
const CX_SUBMIT_EXCLUDE_RE = /暂时保存|暂存|取消|关闭|返回|退出|已提交/;
const CX_SUBMIT_SUCCESS_RE = /提交成功|保存成功|已提交|提交完成/;
const CX_POPUP_SELECTOR = [
  '[role="dialog"]',
  '.layer',
  '.layui-layer',
  '[class*="popup"]',
  '[class*="dialog"]',
  '[class*="modal"]',
  '[class*="workPop"]',
].join(', ');
const CX_CONFIRM_BUTTON_RE = /^(?:确定|确认|提交|是的|是|继续)$/;

function isDisabledControl(el: Element): boolean {
  return (
    (el as HTMLButtonElement).disabled === true ||
    el.hasAttribute('disabled') ||
    el.getAttribute('aria-disabled') === 'true' ||
    /(?:^|\s)(?:is-)?disabled(?:\s|$)/.test(String(el.className ?? ''))
  );
}

function submitScore(text: string): number {
  if (/提交答案|交卷/.test(text)) return 3;
  if (/提交/.test(text)) return 2;
  return 1;
}

/** 命中 `a.btnSubmit`「提交」；排除 `a.btnSave`「暂时保存」与取消/关闭类。 */
export function findChaoxingSubmitButton(
  doc: Document | null,
  win?: Window | null,
): Element | null {
  if (!doc) return null;
  const direct = doc.querySelector('a.btnSubmit, .btnSubmit');
  if (
    direct &&
    isReallyVisible(direct, win) &&
    !isDisabledControl(direct) &&
    !CX_SUBMIT_EXCLUDE_RE.test(quizText(direct))
  ) {
    return direct;
  }
  let candidates: Element[] = [];
  try {
    candidates = [...doc.querySelectorAll('button, a, .btn, [role="button"]')];
  } catch {
    return null;
  }
  const matches = candidates.filter((el) => {
    if (!isReallyVisible(el, win)) return false;
    const text = quizText(el);
    if (!text || !CX_SUBMIT_TEXT_RE.test(text)) return false;
    if (CX_SUBMIT_EXCLUDE_RE.test(text)) return false;
    return !isDisabledControl(el);
  });
  matches.sort((a, b) => submitScore(quizText(b)) - submitScore(quizText(a)));
  return matches[0] ?? null;
}

function submitDisconnected(submit: Element, win: Window | null | undefined): boolean {
  return (
    !submit.isConnected ||
    !isReallyVisible(submit, win) ||
    isDisabledControl(submit)
  );
}

/**
 * 点击提交后等待成功信号：断连/隐藏/禁用（URL 跳转或整页重载）、成功文案、
 * 或 workPop 类弹窗内「确定」按钮（stuStatus==5，taskTips 文案未知 → 通用
 * 确定即点）。超时未确认 → success=false，调用方报 error（不伪 done）。
 */
export async function waitForChaoxingSubmit(
  doc: Document,
  win: Window | null | undefined,
  submit: Element,
  waitMs: number,
  signal?: AbortSignal,
): Promise<{ confirmed: boolean; success: boolean }> {
  const deadline = Date.now() + Math.max(0, Math.trunc(waitMs));
  const clickedPopups = new WeakSet<Element>();
  let confirmed = false;
  const checkPopup = (): boolean => {
    let roots: Element[] = [];
    try {
      roots = [...doc.querySelectorAll(CX_POPUP_SELECTOR)];
    } catch {
      return false;
    }
    for (const root of roots) {
      if (clickedPopups.has(root)) continue;
      if (!isReallyVisible(root, win)) continue;
      let buttons: Element[] = [];
      try {
        buttons = [...root.querySelectorAll('button, a, .btn, [role="button"]')];
      } catch {
        continue;
      }
      const button = buttons.find((el) => {
        const label = quizText(el).replace(/\s+/g, '');
        return (
          CX_CONFIRM_BUTTON_RE.test(label) &&
          !/取消|关闭|返回|放弃/.test(label) &&
          !isDisabledControl(el)
        );
      });
      if (button) {
        safeClick(button, win);
        clickedPopups.add(root);
        confirmed = true;
        return true;
      }
    }
    return false;
  };
  while (Date.now() <= deadline) {
    if (signal?.aborted) return { confirmed, success: false };
    if (submitDisconnected(submit, win)) return { confirmed, success: true };
    const text = doc.body ? compactText(doc.body) : '';
    if (text && CX_SUBMIT_SUCCESS_RE.test(text)) return { confirmed, success: true };
    if (checkPopup()) {
      await delay(60);
      continue;
    }
    await delay(SUBMIT_VERIFY_POLL_MS);
  }
  if (submitDisconnected(submit, win)) return { confirmed, success: true };
  return { confirmed, success: false };
}

// ---------------------------------------------------------------------------
// open-work 点击链（章节 → 章节测验 tab → work 模块壳 → frame_content work 页）
// ---------------------------------------------------------------------------

export type ChaoxingOpenWorkResult = 'opened' | 'not_ready' | 'aborted';

const WORK_MENU_SELECTOR =
  'prev_ul li, [onclick*="changeDisplayContent"], .anchorBigId li';
const WORK_MENU_TEXT_RE = /测验|作业|练习|试题/;
const WORK_MENU_EXCLUDE_RE = /视频|微课|课件|资料|阅读/;

/** 页面是否像 studentstudy（有章节菜单或 URL 命中）。 */
export function looksLikeStudentstudy(docs: readonly Document[]): boolean {
  return docs.some((doc) => {
    try {
      const href = doc.defaultView?.location?.href ?? '';
      if (/studentstudy/i.test(String(href))) return true;
    } catch {
      // ignore
    }
    try {
      return Boolean(
        doc.querySelector('prev_ul li, [onclick*="changeDisplayContent"]'),
      );
    } catch {
      return false;
    }
  });
}

function findWorkMenuItem(doc: Document | null, title?: string): Element | null {
  if (!doc) return null;
  const docs = collectChaoxingDocuments(doc);
  const cleanTitle = String(title ?? '')
    .replace(/^\s*\d+(?:\.\d+)*\s*[、.．]?\s*/, '')
    .trim();
  for (const d of docs) {
    let items: Element[] = [];
    try {
      items = [...d.querySelectorAll(WORK_MENU_SELECTOR)];
    } catch {
      continue;
    }
    if (cleanTitle) {
      const hit = items.find((li) => {
        const text = compactText(li);
        return Boolean(text) && (text === cleanTitle || text.includes(cleanTitle) || cleanTitle.includes(text));
      });
      if (hit) return hit;
    }
  }
  for (const d of docs) {
    let items: Element[] = [];
    try {
      items = [...d.querySelectorAll(WORK_MENU_SELECTOR)];
    } catch {
      continue;
    }
    const hit = items.find((li) => {
      const text = compactText(li);
      return Boolean(text) && WORK_MENU_TEXT_RE.test(text) && !WORK_MENU_EXCLUDE_RE.test(text);
    });
    if (hit) return hit;
  }
  return null;
}

/**
 * 打开 work 练习：已挂载则直接 opened；否则点章节测验/作业入口，轮询等
 * iframe 链（cards → jobid 壳 → frame_content work 页）挂载出题目。
 */
export async function openChaoxingWork(
  rootDoc: Document | null,
  options?: {
    title?: string;
    signal?: AbortSignal;
    logger?: Logger;
    pollMs?: number;
    timeoutMs?: number;
  },
): Promise<ChaoxingOpenWorkResult> {
  const pollMs = Math.max(50, options?.pollMs ?? 500);
  const timeoutMs = Math.max(0, options?.timeoutMs ?? 20000);
  const findWorkDoc = (): Document | null =>
    collectChaoxingDocuments(rootDoc).find(
      (doc) => doc.querySelector('.TiMu, a.btnSubmit'),
    ) ?? null;
  if (options?.signal?.aborted) return 'aborted';
  if (findWorkDoc()) return 'opened';
  const item = findWorkMenuItem(rootDoc, options?.title);
  if (item) {
    const win = item.ownerDocument?.defaultView ?? null;
    safeClick(item, win);
    options?.logger?.info?.('学习通：点击章节测验/作业入口，等待 work 模块加载…');
  } else {
    options?.logger?.info?.('学习通：未找到章节测验/作业入口，轮询等待 work 模块…');
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (options?.signal?.aborted) return 'aborted';
    const workDoc = findWorkDoc();
    if (workDoc) return 'opened';
    await delay(pollMs);
  }
  return 'not_ready';
}

// ---------------------------------------------------------------------------
// 作答编排
// ---------------------------------------------------------------------------

export interface ChaoxingSolveOptions {
  doc: Document | null;
  win?: Window | null;
  signal?: AbortSignal;
  logger?: Logger;
  askAi?: (prompt: string) => Promise<string | null>;
  /** 提交后等待成功信号的最长时间（默认 8000ms，真机 validate+POST 有网络往返）。 */
  submitVerifyMs?: number;
  secretMap?: Readonly<Record<string, string>>;
  /** 页面字体 cmap 码位集合；缺省从 doc 实时读取。 */
  secretCodepoints?: Set<number> | null;
}

async function askAiForQuestions(
  questions: readonly ChaoxingParsedQuestion[],
  options: ChaoxingSolveOptions,
): Promise<{ map?: Map<string, unknown>; error?: string }> {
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
  if (normalized.refused) return { error: 'AI 拒答（题目可能乱码或超出能力范围）' };
  const missing = questions.filter((question) => !normalized.answers.has(question.id));
  if (missing.length === questions.length) return { error: 'AI 返回中没有可用的题目答案' };
  return { map: normalized.answers };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(items.slice(start, start + size));
  }
  return out;
}

/**
 * 作答当前练习页：缓存优先 → AI 批量（展示字母）→ 提交定制校验。
 * 由 `chaoxingPlatform.solveCurrentPage` 在分诊为「作答页」后调用。
 */
export async function solveChaoxingWork(
  options: ChaoxingSolveOptions,
): Promise<ChaoxingSolveOutcome> {
  const doc = options.doc;
  const win = options.win ?? doc?.defaultView ?? null;
  if (options.signal?.aborted) return { outcome: 'error', reason: '已停止' };
  if (!doc) {
    return { outcome: 'skipped_unsupported', reason: '学习通：无法定位练习文档' };
  }
  // 考试卷硬拦截：只覆盖 workA/doHomeWorkNew 家族，考试保持 examGuard 拦截
  if (isExamPage(doc, win)) {
    return {
      outcome: 'skipped_unsupported',
      reason: '学习通：检测到考试页，已跳过自动作答',
    };
  }
  const questions = parseChaoxingQuestions(doc, win, {
    secretMap: options.secretMap,
    secretCodepoints: options.secretCodepoints,
  });
  if (!questions.length) {
    return { outcome: 'skipped_unsupported', reason: '学习通：练习页未解析到题目' };
  }
  const allTypes = questionTypesOf(questions);
  const unsupported = questions.filter((question) => question.type === 'unsupported');
  if (unsupported.length) {
    return {
      outcome: 'skipped_unsupported',
      reason:
        `学习通练习包含 ${unsupported.length} 道未适配题型（仅支持选择/判断，未作答、未提交）`,
      question_types: allTypes,
    };
  }

  const cache = loadChaoxingAnswerCache();
  let answered = 0;
  const failed: string[] = [];
  const undecoded: ChaoxingParsedQuestion[] = [];
  const appliedCache: Record<string, string> = {};
  const pending: ChaoxingParsedQuestion[] = [];
  for (const question of questions) {
    if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', answered };
    const cached =
      question.qid && !question.qid.startsWith('idx:') ? cache[question.qid] : undefined;
    if (cached) {
      const ok = await applyChaoxingCachedAnswer(question, cached, win, options.signal);
      if (ok) {
        answered += 1;
        appliedCache[question.qid] = cached;
        continue;
      }
    }
    if (question.undecoded) {
      // cxsecret 缺字且无可用缓存 → 题面不可靠，不猜
      failed.push(question.id);
      undecoded.push(question);
      continue;
    }
    pending.push(question);
  }

  if (pending.length) {
    if (!options.askAi) {
      return {
        outcome: 'skipped_no_ai',
        reason: '未配置 AI，无法自动作答（请先在设置中配置大模型）',
        answered,
        question_types: allTypes,
      };
    }
    for (const batch of chunk(pending, MAX_PROMPT_QUESTIONS)) {
      if (options.signal?.aborted) return { outcome: 'error', reason: '已停止', answered };
      const ai = await askAiForQuestions(batch, options);
      if (!ai.map || ai.error) {
        return {
          outcome: 'error',
          reason:
            `${ai.error ?? 'AI 未返回有效答案'}` +
            (answered ? `（已填 ${answered} 题，未提交）` : '') +
            (failed.length ? `；另有 ${failed.length} 题 cxsecret 缺字无法作答` : ''),
          answered,
          question_types: allTypes,
        };
      }
      for (const question of batch) {
        if (options.signal?.aborted) {
          return { outcome: 'error', reason: '已停止', answered };
        }
        const value = ai.map.get(question.id);
        const ok =
          value !== undefined &&
          value !== null &&
          (await applyQuizAnswer(question, value, win, options.signal));
        if (ok) answered += 1;
        else failed.push(question.id);
      }
    }
  }

  if (failed.length) {
    const note = undecoded.length
      ? `，含 ${undecoded.length} 题 cxsecret 混淆缺字`
      : '';
    return {
      outcome: 'error',
      reason: `有 ${failed.length} 题答案未能填入页面（${failed.join(', ')}${note}），未提交`,
      answered,
      question_types: allTypes,
    };
  }
  if (!answered) {
    return {
      outcome: 'skipped_unsupported',
      reason: '学习通：练习页没有可作答的题目',
      question_types: allTypes,
    };
  }

  const submit = findChaoxingSubmitButton(doc, win);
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
  const verify = await waitForChaoxingSubmit(
    doc,
    win,
    submit,
    options.submitVerifyMs ?? DEFAULT_SUBMIT_VERIFY_MS,
    options.signal,
  );
  if (!verify.success) {
    return {
      outcome: 'error',
      reason: `已填 ${answered} 题并点击提交，但未检测到提交成功状态，请手动确认是否提交`,
      answered,
      question_types: allTypes,
    };
  }
  if (Object.keys(appliedCache).length) saveChaoxingAnswers(appliedCache);
  options.logger?.info?.(
    `学习通：已作答并提交 ${answered} 题${verify.confirmed ? '（已确认提交弹窗）' : ''}`,
  );
  return {
    outcome: 'done',
    reason: `已作答并提交 ${answered} 题`,
    answered,
    question_types: allTypes,
  };
}