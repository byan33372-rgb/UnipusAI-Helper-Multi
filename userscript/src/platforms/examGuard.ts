/**
 * 考试页硬拦截。
 *
 * 目录扫描会把标题/类型含「考试」的任务按未适配处理；但用户直接打开考试页时，
 * 仍可能被当成普通 quiz 自动作答。这里用三类信号兜底：
 * - URL / hash / query 含 exam / kaoshi / answer-exam / doexamination 等；
 * - 可见的考试专属 DOM（exam-paper / examPaper / kaoshi / [data-exam]）；
 * - 可见文本含「交卷 / 提交试卷」，或「考试」配合「剩余时间 / 答题卡」。
 *
 * 注意避免把 `example`、`examined` 等普通类名误判成考试。
 */

import { isReallyVisible } from '../browser/domUtils';
import { compactText } from './dom';
import { currentHref } from './url';

/** URL 路径 / hash / query 中的考试标识。 */
const EXAM_URL_RE =
  /(?:^|[/#?&._=-])(?:exam|exams|examination|kaoshi)(?:[/#?&._=-]|$)|(?:answer-exam|stu-exam|doexamination|stuexamweb|exam[-_]?paper|examId|exam_id)/i;

/**
 * class / id 词元里明确以 exam / kaoshi 开头的标识：
 * exam、exam-paper、examPaper、exam_page、kaoshi、kaoshi-list 命中；
 * example、examine 这类后面跟小写字母的不命中。
 */
const EXAM_TOKEN_RE = /(?:^|[-_])(?:exam|exams|examination|kaoshi)(?:$|[-_]|[A-Z0-9])/;

const EXAM_DOM_SELECTOR = [
  '[class*="exam"]',
  '[class*="Exam"]',
  '[class*="EXAM"]',
  '[class*="kaoshi"]',
  '[class*="Kaoshi"]',
  '[id*="exam"]',
  '[id*="Exam"]',
  '[id*="kaoshi"]',
  '[data-exam]',
  '[data-exam-id]',
  '[data-exam-paper-id]',
  '[data-kaoshi]',
  // examloop（智慧树 AI 课程考试，Tailwind 重写页无任何 exam/kaoshi 类名）：
  // 题目区与答题卡 tile 是仅有的稳定标记，命中即判考试（见 domLooksLikeExam 强标记）。
  '.question-area-content',
  'button[class*="size-[44px]"]',
].join(', ');

/**
 * examloop 专属强标记：`.question-area-content` 直接命中；答题卡 tile
 * `button.size-[44px]` 须在 `.grid.grid-cols-7` 容器内才命中（避免其它页面
 * 同尺寸按钮误伤）。这些元素没有 exam 词元，EXAM_TOKEN_RE 拦不住，单独放行。
 */
const EXAM_STRONG_DOM_SELECTOR = '.question-area-content, button[class*="size-[44px]"]';
const EXAMLOOP_TILE_GRID_SELECTOR = '.grid.grid-cols-7';

const EXAM_SUBMIT_TEXT_RE = /提交试卷/;
const EXAM_HAND_IN_RE = /交卷/;
const EXAM_STRONG_TEXT_RE = /答题卡/;
const EXAM_TIME_TEXT_RE = /剩余时间|考试时间/;
const EXAM_WORD_RE = /考试/;

function urlLooksLikeExam(href: string): boolean {
  const raw = String(href ?? '').trim();
  if (!raw) return false;
  let target = raw;
  try {
    const url = new URL(raw);
    target = `${url.pathname}${url.search}${url.hash}`;
  } catch {
    // 非完整 URL 时直接匹配原始字符串
  }
  return EXAM_URL_RE.test(target);
}

function domLooksLikeExam(doc: Document | null, win: Window | null): boolean {
  if (!doc) return false;
  // examloop 强标记（无 exam 词元也直接判）
  try {
    for (const element of doc.querySelectorAll(EXAM_STRONG_DOM_SELECTOR)) {
      if (!isReallyVisible(element, win)) continue;
      if (element.matches('.question-area-content')) return true;
      if (element.matches('button[class*="size-[44px]"]')) {
        const grid = element.closest?.(EXAMLOOP_TILE_GRID_SELECTOR);
        if (grid && isReallyVisible(grid, win)) return true;
      }
    }
  } catch {
    // 选择器不被支持时落到通用候选循环
  }
  let candidates: Element[];
  try {
    candidates = [...doc.querySelectorAll(EXAM_DOM_SELECTOR)];
  } catch {
    candidates = [];
  }
  for (const element of candidates) {
    if (!isReallyVisible(element, win)) continue;
    const tokens = [element.id, ...element.classList].filter(Boolean).join(' ');
    if (tokens && EXAM_TOKEN_RE.test(tokens)) return true;
    if (
      element.hasAttribute('data-exam') ||
      element.hasAttribute('data-exam-id') ||
      element.hasAttribute('data-exam-paper-id') ||
      element.hasAttribute('data-kaoshi')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 页面可见文本：优先 innerText（真实浏览器已排除 script/style）；jsdom 无
 * innerText 时克隆 body 剔除 `<script>/<style>/<noscript>/<template>` 再取
 * textContent——修内联脚本里 I18N 串（「提交试卷」「考试」等）误判考试页。
 */
function bodyVisibleText(doc: Document): string {
  const html = doc.body as HTMLElement | null;
  try {
    const inner = html?.innerText;
    if (typeof inner === 'string' && inner) return inner.replace(/\s+/g, ' ').trim();
  } catch {
    // ignore
  }
  try {
    if (html) {
      const clone = html.cloneNode(true) as HTMLElement;
      for (const noise of clone.querySelectorAll('script, style, noscript, template')) {
        noise.remove();
      }
      return String(clone.textContent ?? '').replace(/\s+/g, ' ').trim();
    }
  } catch {
    // ignore
  }
  return compactText(doc.body);
}

function textLooksLikeExam(doc: Document | null): boolean {
  if (!doc?.body) return false;
  const text = bodyVisibleText(doc);
  if (!text) return false;
  if (EXAM_SUBMIT_TEXT_RE.test(text)) return true;
  // 「交卷」在普通练习里也可能出现，必须配合考试/剩余时间/答题卡等上下文才判考试页
  if (
    EXAM_HAND_IN_RE.test(text) &&
    (EXAM_WORD_RE.test(text) || EXAM_TIME_TEXT_RE.test(text) || EXAM_STRONG_TEXT_RE.test(text))
  ) {
    return true;
  }
  if (EXAM_STRONG_TEXT_RE.test(text) && (EXAM_WORD_RE.test(text) || EXAM_TIME_TEXT_RE.test(text))) {
    return true;
  }
  if (EXAM_WORD_RE.test(text) && EXAM_TIME_TEXT_RE.test(text)) return true;
  return false;
}

/** 当前页面是否应判定为「考试页并禁止自动作答」。 */
export function isExamPage(
  doc: Document | null | undefined,
  win: Window | null | undefined,
): boolean {
  const targetDoc = doc ?? null;
  const targetWin = (win ?? targetDoc?.defaultView ?? null) as Window | null;
  if (urlLooksLikeExam(currentHref(targetWin))) return true;
  if (domLooksLikeExam(targetDoc, targetWin)) return true;
  if (textLooksLikeExam(targetDoc)) return true;
  return false;
}
