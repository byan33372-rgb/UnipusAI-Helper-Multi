/**
 * 雨课堂 / 知到页面题目采集（离线可测，纯 DOM 解析）。
 *
 * 支持场景：
 * - 知到课中弹题：`#playTopic-dialog`（`.topic-title` / `.el-pager .number` /
 *   `.topic .radio ul > li` / `.topic-item` / `.el-radio` / `.el-checkbox`）
 * - 知到共享课作业：`.subject_node`（`.question-topic` / `.subject_type` /
 *   `.nodeLab` / `.label.clearfix` / `label`）
 * - 知到 hike 作业：`.q_main` 下的 `.question-item`（`.question-topic` + `label`）
 * - 雨课堂作业/练习：`.container-problem` / `.problem-box`（`.item-type` /
 *   `.el-radio.homeworkElRadio` / `.el-checkbox` / `.option-item` / `ul li`），
 *   题目可能在 `#iframeExerciseId` 等内嵌 iframe 中，这里做同源 iframe 解析
 *
 * 题型只区分：单选、多选、判断、填空；简答/问答/编程/听力等一律标记为
 * `unsupported`，由执行器明确返回 skipped_unsupported，绝不猜答案或伪造完成。
 */

import { cleanText, elementText, isReallyVisible } from '../browser/domUtils';

export type PlatformQuizType =
  | 'single_choice'
  | 'multiple_choice'
  | 'true_false'
  | 'fill_blank'
  | 'unsupported';

export type QuizScene =
  | 'zhidao_dialog'
  | 'zhidao_homework'
  | 'zhidao_hike'
  | 'yuketang_exercise'
  | 'none';

export interface PlatformQuizOption {
  index: number;
  letter: string;
  text: string;
  element: Element;
  clickTarget: Element;
}

export interface PlatformQuizQuestion {
  id: string;
  index: number;
  type: PlatformQuizType;
  typeText: string;
  title: string;
  options: PlatformQuizOption[];
  inputs: Array<HTMLInputElement | HTMLTextAreaElement>;
  root: Element;
}

export interface ParsedQuizPage {
  scene: QuizScene;
  doc: Document | null;
  questions: PlatformQuizQuestion[];
}

const OPTION_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const UNSUPPORTED_TYPE_RE = /简答|问答|论述|名词解释|计算题|计算分析|翻译|写作|材料分析|编程|听力|口语|作文|综合题/;

/** 读取元素文本（优先 innerText，回退 textContent，并折叠空白）。 */
export function quizText(el: Element | null | undefined): string {
  if (!el) return '';
  return cleanText(elementText(el));
}

export function isVisibleIn(el: Element | null | undefined, win?: Window | null): boolean {
  return Boolean(el) && isReallyVisible(el, win);
}

function visibleList(selector: string, root: ParentNode, win?: Window | null): Element[] {
  let list: Element[];
  try {
    list = [...root.querySelectorAll(selector)];
  } catch {
    return [];
  }
  return list.filter((el) => isVisibleIn(el, win));
}

/** 去掉嵌套候选中包含其它候选的外层容器，只保留叶子。 */
export function keepInnermost(elements: Element[]): Element[] {
  const unique = [...new Set(elements)];
  return unique.filter((el) => !unique.some((other) => other !== el && el.contains(other)));
}

/** 解析并返回当前页面（含同源 iframe）的答题文档。 */
export function resolveQuizDocument(
  doc: Document | null | undefined,
  win?: Window | null,
): Document | null {
  if (!doc) return null;
  const localSelectors =
    '.subject_node, .q_main, #playTopic-dialog, [class*="topic-dialog"], .container-problem, .problem-box';
  if (doc.querySelector(localSelectors)) return doc;
  let frames: HTMLIFrameElement[] = [];
  try {
    frames = [...doc.querySelectorAll('iframe')];
  } catch {
    frames = [];
  }
  for (const frame of frames) {
    let frameDoc: Document | null = null;
    try {
      frameDoc = frame.contentDocument ?? null;
    } catch {
      frameDoc = null;
    }
    if (!frameDoc?.body) continue;
    if (
      frameDoc.querySelector(
        '.container-problem, .problem-box, .subject-item, .item-body, .item-type',
      )
    ) {
      return frameDoc;
    }
  }
  return doc;
}

function stripOptionPrefix(text: string): string {
  return text
    .replace(/^\s*(?:[A-Za-z][.．、,:：)）]\s*|[（(][A-Za-z][)）]\s*)/, '')
    .trim();
}

function clickTargetOf(el: Element, root: Element): Element {
  if (el.matches('label, li, .el-radio, .el-checkbox, .option-item, .answer-item')) return el;
  const closest = el.closest(
    'label, li, .el-radio, .el-checkbox, .option-item, .answer-item, .nodeLab',
  );
  if (closest && root.contains(closest)) return closest;
  return el;
}

function buildOption(el: Element, index: number, root: Element): PlatformQuizOption | null {
  const raw = quizText(el);
  const text = stripOptionPrefix(raw);
  if (!text || text.length > 500) return null;
  return {
    index,
    letter: OPTION_LETTERS[index] ?? String(index + 1),
    text,
    element: el,
    clickTarget: clickTargetOf(el, root),
  };
}

function collectOptions(
  root: Element,
  selectors: readonly string[],
  win?: Window | null,
  limit?: number,
): PlatformQuizOption[] {
  for (const selector of selectors) {
    let raw: Element[] = [];
    try {
      raw = [...root.querySelectorAll(selector)];
    } catch {
      continue;
    }
    let elements = keepInnermost(raw.filter((el) => isVisibleIn(el, win)));
    if (limit && elements.length > limit) elements = elements.slice(0, limit);
    if (!elements.length) continue;
    const options = elements
      .map((el, index) => buildOption(el, index, root))
      .filter((item): item is PlatformQuizOption => Boolean(item));
    if (options.length >= 2) return options;
  }
  return [];
}

function collectInputs(
  root: Element,
  win?: Window | null,
): Array<HTMLInputElement | HTMLTextAreaElement> {
  const fields: Array<HTMLInputElement | HTMLTextAreaElement> = [];
  let elements: Element[] = [];
  try {
    elements = [
      ...root.querySelectorAll(
        'input, textarea, [contenteditable="true"]',
      ),
    ];
  } catch {
    elements = [];
  }
  for (const el of elements) {
    if (!isVisibleIn(el, win)) continue;
    if (el.matches('[contenteditable="true"]')) continue;
    if (el instanceof HTMLInputElement || el.tagName.toLowerCase() === 'input') {
      const input = el as HTMLInputElement;
      const type = String(input.type || 'text').toLowerCase();
      if (['checkbox', 'radio', 'hidden', 'button', 'submit', 'reset', 'file', 'image'].includes(type)) {
        continue;
      }
      fields.push(input);
    } else if (el.tagName.toLowerCase() === 'textarea') {
      fields.push(el as HTMLTextAreaElement);
    }
  }
  return fields;
}

function looksTrueFalseOptions(options: readonly PlatformQuizOption[]): boolean {
  if (options.length !== 2) return false;
  const joined = options.map((option) => option.text.replace(/^[A-Za-z][.．、,:：)）\s]*/, '')).join('|');
  const hasTrue = /(?:^|\|)(?:对|正确|是|√|true|t)(?:\||$)/i.test(joined) || /正确|对|是/.test(joined);
  const hasFalse = /(?:^|\|)(?:错|错误|否|×|false|f)(?:\||$)/i.test(joined) || /错误|错|否/.test(joined);
  // 只有恰好两个选项且二者语义相反时才按判断题处理
  const isPos = /^(?:对|正确|是|√|true|t)$/i;
  const isNeg = /^(?:错|错误|不正确|不对|否|×|false|f)$/i;
  const normalized = options.map((option) =>
    option.text.replace(/^[A-Za-z][.．、,:：)）\s]*/, '').trim(),
  );
  return (isPos.test(normalized[0]) && isNeg.test(normalized[1])) ||
    (isNeg.test(normalized[0]) && isPos.test(normalized[1])) ||
    (hasTrue && hasFalse && normalized.every((text) => text.length <= 8));
}

function hasCheckboxChoice(root: Element, win?: Window | null): boolean {
  try {
    return [...root.querySelectorAll('.el-checkbox, input[type="checkbox"], [role="checkbox"]')].some(
      (el) => isVisibleIn(el, win),
    );
  } catch {
    return false;
  }
}

function guessType(
  typeText: string,
  title: string,
  options: readonly PlatformQuizOption[],
  inputs: readonly unknown[],
  checkbox: boolean,
): PlatformQuizType {
  const declared = typeText;
  if (UNSUPPORTED_TYPE_RE.test(declared)) return 'unsupported';
  if (/多选/.test(declared)) return 'multiple_choice';
  if (/单选/.test(declared)) return 'single_choice';
  if (/判断/.test(declared)) return 'true_false';
  if (/填空/.test(declared)) return 'fill_blank';
  if (options.length >= 2) {
    if (looksTrueFalseOptions(options)) return 'true_false';
    if (checkbox) return 'multiple_choice';
    return 'single_choice';
  }
  if (inputs.length > 0) return 'fill_blank';
  if (UNSUPPORTED_TYPE_RE.test(title)) return 'unsupported';
  return 'unsupported';
}

function parseQuestion(
  root: Element,
  index: number,
  parts: {
    titleSelectors: readonly string[];
    typeSelectors: readonly string[];
    optionSelectors: readonly string[];
    fallbackTitle?: () => string;
    win?: Window | null;
  },
): PlatformQuizQuestion | null {
  let title = '';
  for (const selector of parts.titleSelectors) {
    try {
      const el = root.querySelector(selector);
      if (el) {
        title = quizText(el);
        if (title) break;
      }
    } catch {
      // ignore invalid selector
    }
  }
  if (!title && parts.fallbackTitle) title = parts.fallbackTitle();
  title = title.replace(/\s+/g, ' ').trim();
  let typeText = '';
  for (const selector of parts.typeSelectors) {
    try {
      const el = root.querySelector(selector);
      if (el) {
        typeText = quizText(el);
        if (typeText) break;
      }
    } catch {
      // ignore
    }
  }
  const options = collectOptions(root, parts.optionSelectors, parts.win);
  const inputs = collectInputs(root, parts.win);
  if (!title && !options.length && !inputs.length) return null;
  const type = guessType(
    typeText,
    title,
    options,
    inputs,
    hasCheckboxChoice(root, parts.win),
  );
  const id = `q${index + 1}`;
  return {
    id,
    index,
    type,
    typeText,
    title: title.slice(0, 2000),
    options,
    inputs,
    root,
  };
}

/** 解析知到课中弹题当前分页（`#playTopic-dialog` 等）。 */
export function parseZhidaoDialog(
  doc: Document | null,
  win?: Window | null,
  index = 0,
): PlatformQuizQuestion | null {
  if (!doc) return null;
  const selectors = [
    '#playTopic-dialog',
    '[class*="topic-dialog"]',
    '.ai-test-question-wrapper',
    '.ai-class-exercise-dialog .el-dialog',
  ];
  let root: Element | null = null;
  for (const selector of selectors) {
    let candidates: Element[] = [];
    try {
      candidates = [...doc.querySelectorAll(selector)];
    } catch {
      continue;
    }
    const visible = candidates.find((el) => isVisibleIn(el, win));
    if (visible) {
      root = visible;
      break;
    }
  }
  if (!root) return null;
  const question = parseQuestion(root, index, {
    titleSelectors: [
      '.topic-title',
      '.topic-content',
      '.question-topic',
      '.topic-question',
      '.el-dialog__body .question-topic',
    ],
    typeSelectors: ['.topic-type', '.subject_type', '.question-type'],
    optionSelectors: [
      '.topic .radio ul > li',
      'ul .topic-item',
      '.answerOption label',
      '.topic .checkbox ul > li',
      '.radio > label',
      '.checkbox > label',
      '.el-radio',
      '.el-checkbox',
      'ul li',
    ],
    win,
  });
  if (!question) return null;
  // 弹题容器里通常没有显式题型标签：由选项数与选项文本判断（多选按 checkbox 信号）
  if (!question.typeText && question.type === 'unsupported') {
    const hasInputs = question.inputs.length > 0;
    if (hasInputs) question.type = 'fill_blank';
  }
  return question;
}

function parseZhidaoHomework(
  doc: Document,
  win?: Window | null,
): PlatformQuizQuestion[] {
  const nodes = visibleList('.subject_node', doc, win);
  if (nodes.length) {
    return nodes
      .map((node, index) =>
        parseQuestion(node, index, {
          titleSelectors: ['.question-topic', '.subject_title', '.topic-title', '.topic-content'],
          typeSelectors: ['.subject_type', '.question-type', '.subject-type'],
          optionSelectors: ['.nodeLab', '.label.clearfix', 'label'],
          win,
        }),
      )
      .filter((q): q is PlatformQuizQuestion => Boolean(q));
  }
  // 兜底：没有 .subject_node 时用 .question-topic 向上找容器
  const topics = visibleList('.question-topic', doc, win);
  return topics
    .map((topic, index) => {
      const container = topic.closest('.subject_node') ?? topic.parentElement ?? topic;
      return parseQuestion(container, index, {
        titleSelectors: ['.question-topic', '.subject_title', '.topic-title'],
        typeSelectors: ['.subject_type', '.question-type'],
        optionSelectors: ['.nodeLab', '.label.clearfix', 'label'],
        win,
      });
    })
    .filter((q): q is PlatformQuizQuestion => Boolean(q));
}

function parseZhidaoHike(doc: Document, win?: Window | null): PlatformQuizQuestion[] {
  const scope = visibleList('.q_main', doc, win)[0] ?? doc.body ?? doc.documentElement;
  // 优先按题目容器（.question-item / .q_item / .question）；没有时退回 .question-topic
  const containers = keepInnermost(
    visibleList('.question-item, .q_item, .question', scope, win).filter((el) =>
      Boolean(el.querySelector('.question-topic, .question-title, .topic-title, label, textarea, input')),
    ),
  );
  const roots = containers.length
    ? containers
    : keepInnermost(visibleList('.question-topic', scope, win)).map(
        (topic) => topic.closest('.question-item, .q_item, .question') ?? topic.parentElement ?? topic,
      );
  return roots
    .map((root, index) =>
      parseQuestion(root, index, {
        titleSelectors: ['.question-topic', '.question-title', '.topic-title'],
        typeSelectors: ['.question-type', '.subject_type', '.question_score'],
        optionSelectors: ['label', '.nodeLab', '.option-item'],
        win,
      }),
    )
    .filter((q): q is PlatformQuizQuestion => Boolean(q));
}

function yuketangQuestionBody(root: Element, win?: Window | null): Element {
  const itemType = root.querySelector('.item-type');
  if (itemType?.parentElement && isVisibleIn(itemType.parentElement, win)) {
    return itemType.parentElement;
  }
  for (const selector of [
    '.item-body',
    '.problem-content',
    '.question-content',
    '.problem-main',
    '.problem-body',
    '.question-body',
  ]) {
    let match: Element | null = null;
    try {
      match = [...root.querySelectorAll(selector)].find((el) => isVisibleIn(el, win)) ?? null;
    } catch {
      match = null;
    }
    if (match) return match;
  }
  return root;
}

function parseYuketangExercise(doc: Document, win?: Window | null): PlatformQuizQuestion[] {
  let root: Element | null = null;
  for (const selector of [
    '.container-problem',
    '.problem-box',
    '.subject-item .item-body',
    '.item-body',
  ]) {
    let candidates: Element[] = [];
    try {
      candidates = [...doc.querySelectorAll(selector)];
    } catch {
      continue;
    }
    const visible = candidates.find((el) => isVisibleIn(el, win));
    if (visible) {
      root = visible;
      break;
    }
  }
  if (!root) return [];
  const body = yuketangQuestionBody(root, win);
  const itemTypeEl = root.querySelector('.item-type');
  const typeText = quizText(itemTypeEl);
  const question = parseQuestion(body, 0, {
    titleSelectors: [
      '.problem-content',
      '.question-content',
      '.problem-main',
      '.problem-body',
      '.question-body',
      '.item-body',
      '.item-type + *',
    ],
    typeSelectors: ['.item-type', '.question-type'],
    optionSelectors: [
      ':scope > .option-item',
      ':scope > .answer-item',
      '.el-radio.homeworkElRadio',
      '.el-checkbox',
      '.option-item',
      '.answer-item',
      'ul.list-unstyled-radio > li',
      'ul.list-unstyled > li',
      'ul > li',
    ],
    fallbackTitle: () => {
      const full = quizText(body);
      return typeText ? cleanText(full.replace(typeText, '')) : full;
    },
    win,
  });
  if (!question) return [];
  // .item-type 在 root 而非 body 内时，题目类型从 root 读取
  if (!question.typeText && typeText) {
    question.typeText = typeText;
    question.type = guessType(
      typeText,
      question.title,
      question.options,
      question.inputs,
      hasCheckboxChoice(body, win),
    );
  }
  return [question];
}

/** 按页面结构识别场景并采集题目。 */
export function parseQuizPage(
  doc: Document | null | undefined,
  win?: Window | null,
): ParsedQuizPage {
  if (!doc) return { scene: 'none', doc: null, questions: [] };
  const dialog = parseZhidaoDialog(doc, win, 0);
  if (dialog) {
    return { scene: 'zhidao_dialog', doc, questions: [dialog] };
  }
  const resolved = resolveQuizDocument(doc, win) ?? doc;
  const hasHomework = Boolean(resolved.querySelector('.subject_node'));
  if (hasHomework) {
    return {
      scene: 'zhidao_homework',
      doc: resolved,
      questions: parseZhidaoHomework(resolved, win),
    };
  }
  const hasHike = Boolean(resolved.querySelector('.q_main, .question-item'));
  if (hasHike) {
    const questions = parseZhidaoHike(resolved, win);
    if (questions.length) {
      return { scene: 'zhidao_hike', doc: resolved, questions };
    }
  }
  if (
    resolved.querySelector(
      '.container-problem, .problem-box, .subject-item .item-body, .item-type',
    )
  ) {
    return {
      scene: 'yuketang_exercise',
      doc: resolved,
      questions: parseYuketangExercise(resolved, win),
    };
  }
  return { scene: 'none', doc: resolved, questions: [] };
}
