/**
 * 知到 / 智慧树（zhihuishu.com）适配器配置。
 *
 * 当前支持：页面识别、登录态、目录卡片扫描、标准 HTML5 视频自动播放、
 * 选择题/判断题/填空题自动作答（MVP，含课中弹题与作业页）。
 * 文档/课件与未适配题型会明确返回 skipped_unsupported。
 *
 * 选择器/路径基于 2026-12 开源项目真机侦察校准（多套并存页面结构）：
 * - 目录/学习页：
 *   - 智慧版共享课：`.child-info.hasvideo`（当前 `.current`、完成 `.child-check`、标题 `.child-name`、进度 `[role=progressbar][aria-valuenow]`）
 *   - 翻转课：`.chapter-item`（当前 `.chapter-content-second.current`、完成 `.finish-icon`、标题 `.item-name`）
 *   - 新形态 hike：`.file-item`（当前 `.active`、完成 `.icon-finish`、标题 `span[title]`、进度 `.rate`）
 *   - 旧版共享课：`.clearfix.video`（当前 `.current_play`、完成 `.time_icofinish`、标题 `#lessonOrder`、进度 `.progress-num`）
 *   - 2025 卡片式：`[class*="card-container"]`（完成 `.finished-icon`、标题 `.video-title`）
 *   学习页：`studyvideoh5.zhihuishu.com/stuStudy`、`studyplush5`、`studywisdomh5`、
 *   `fusioncourseh5`、`hike.zhihuishu.com/aidedteaching/*`、`onlineweb.zhihuishu.com/onlinestuh5`、
 *   `hike-teaching-center.polymas.com/stu-hike/agent-course-hike/ai-course-center`
 * - 答题页：
 *   - 课中弹题：`#playTopic-dialog`（`.topic-title` / `.el-pager .number` / `.topic .radio ul > li` / `.btn`）
 *   - 共享课作业：`www.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework`（`.subject_node` /
 *     `.question-topic` / `.subject_type` / `.nodeLab, .label.clearfix, label`）
 *   - hike 作业：`/stu/answer-homework`、`/stu-exam/answer-exam`（`.q_main` / `.question-topic` / `label`）
 */

import { createLinkPlatform } from './linkPlatform';

export const zhidaoPlatform = createLinkPlatform({
  id: 'zhidao',
  displayName: '知到',
  hosts: ['zhihuishu.com', 'hike-teaching-center.polymas.com'],

  // CASLOGC / SESSION / vstoken 是知到登录后的常见 cookie；不把匿名 uuid / acw_tc 当登录态。
  cookieNames: ['CASLOGC', 'SESSION', 'vstoken', 'caslogin'],
  storageKeys: ['userInfo', 'user_info', 'zhihuishuUser', 'zhihuishu_user'],
  userSelectors: [
    '[class*="userName"]',
    '[class*="user-name"]',
    '[class*="nickname"]',
    '[class*="avatar"]',
    '[class*="userInfo"]',
    '.user-info',
    '.user-name',
    '.nickname',
    '.my-name',
  ],
  loginPathRe: /\/(?:login|signin|passport|sso|auth|cas)(?:\/|$)/i,
  // 目录/学习页关键字；「study」不单独入内，避免把 videoStudy 任务页误判成目录
  catalogPathRe:
    /(?:course|catalogue|catalog|chapter|learn|aidedteaching|onlineweb|onlinestuh5|ai-course-center|stuStudy|lessonList)/i,
  // 任务/答题页关键字（hash 路由也要匹配：dohomework / doexamination 等）；
  // 目录页 lessonList 不能被笼统的 lesson 命中，因此只保留明确任务路径。
  taskPathRe:
    /(?:videoStudy|studyVideo|\/video(?:\/|$|\?)|\/lesson(?:\/|$|\?)|\/homework(?:\/|$|\?)|\/exam(?:\/|$|\?)|\/quiz(?:\/|$|\?)|\/task(?:\/|$|\?)|\/courseware(?:\/|$|\?)|dohomework|doexamination|answer-homework|answer-exam|stuExamWeb)/i,

  catalogSelectors: [
    // 智慧版共享课 / 翻转课 / 新形态 hike / 旧版共享课 / 2025 卡片式
    '.child-info.hasvideo',
    '.chapter-item',
    '.file-item',
    '.clearfix.video',
    '[class*="card-container"]',
    // 通用结构（保留启发式兜底）
    '[class*="chapter"]',
    '[class*="section"]',
    '[class*="lesson"]',
    '[class*="video"]',
    '[class*="task"]',
    '[class*="catalogue"]',
    '[class*="catalog"]',
    '[class*="clearfix"]',
    '[class*="knowledge"]',
    '[class*="point"]',
    'li[class]',
  ],
  // 知到多版本目录项（学习页内嵌目录 / SPA 树节点）：可能没有 <a href>，靠点击切换任务
  clickOnlySelectors: [
    '.child-info.hasvideo',
    '.file-item',
    '.clearfix.video',
    '[class*="card-container"]',
    '.chapter-item',
    '.chapter-content-second',
  ],
  titleSelectors: [
    '.child-name',
    '#lessonOrder',
    '.catalogue_title',
    '.file-name span[title]',
    'span[title]',
    '.item-name',
    '.video-title',
    '.common-text',
    '.title',
    '.name',
    '[class*="title"]',
    '[class*="name"]',
    '[class*="text"]',
    'span',
    'a',
  ],
  statusSelectors: [
    '.progress-num',
    '.rate',
    '.collapse-info-progress .progress-text',
    '[role="progressbar"]',
    '.status',
    '.state',
    '[class*="progress"]',
    '[class*="finish"]',
    '[class*="complete"]',
    '[class*="status"]',
  ],
  unitSelectors: [
    '.chapter-group',
    '.chapter-name',
    '.section-name',
    '.section-item-collapse-info',
    '[data-unit]',
    '[data-unit-name]',
    '[data-chapter]',
    '[data-section]',
    '[class*="chapter"]',
    '[class*="unit"]',
    '[class*="section"]',
  ],
  urlAllow:
    /(?:course|chapter|lesson|video|study|homework|exam|quiz|task|learn|aidedteaching|onlineweb|onlinestuh5|ai-course-center|catalogue|catalog|studentCards|answer-homework|answer-exam|stuExamWeb)/i,
  maxTasks: 400,

  quizReason: '知到当前页面题型暂未适配（仅支持选择/判断/填空）',
  documentReason: '知到文档/课件任务暂未适配，请手动阅读',
  capabilities: {
    supportedTaskKinds: ['video', 'quiz', 'homework'],
  },
});
