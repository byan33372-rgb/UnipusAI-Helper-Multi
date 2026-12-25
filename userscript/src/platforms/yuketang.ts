/**
 * 雨课堂（yuketang.cn / yuketang.com）适配器配置。
 *
 * 当前支持：页面识别、登录态、目录卡片扫描、标准 HTML5 视频自动播放、
 * 选择题/判断题/填空题自动作答（MVP）。
 * 文档/课件与未适配题型会明确返回 skipped_unsupported。
 *
 * 选择器/路径基于 2026-12 开源项目真机侦察校准（v2 经典版 / pro lms /
 * ai-workspace 新版学习空间）：
 * - 目录/学习页：`/web/course-list`、`/v2/web/studentLog/<classroomId>`（`.logs-list` 条目、
 *   `.activity__wrap` 子项、`h2` 标题、`.statistics-box .aside` 状态、`.tag use[xlink:href]` 类型）、
 *   `/pro/lms/.../studycontent`（`.leaf-detail` / `.leaf-title` / `[class*=yuanquangou]`）、
 *   `/ai-workspace/lms-graph/...`（`.nav-item-leaf-box` / `.leaf-item`）
 * - 任务页：`/v2/web/xcloud/video-student`（`.video-box` / `.progress-wrap .text`）、
 *   `/v2/web/iframe-exercise/...`（`.container-problem` / `.item-type` / `.list-unstyled-radio`）、
 *   `/v2/web/studentCards/...`（课件，跳过）、`/lesson/fullscreen/v3/...`（直播，跳过）
 * - 登录态：`sessionid` 单独即充分必要；`csrftoken` / `university_id` / `user_id` 匿名或
 *   退出后也可能残留，不再作为登录依据。localStorage 的 `Authorization` 只查存在性。
 */

import { createLinkPlatform } from './linkPlatform';

export const yuketangPlatform = createLinkPlatform({
  id: 'yuketang',
  displayName: '雨课堂',
  hosts: ['yuketang.cn', 'yuketang.com'],

  // 只检查存在性，不读取值；cookie 只认 sessionid，避免匿名 cookie 误判。
  cookieNames: ['sessionid'],
  storageKeys: [
    // 真实页面实测：sessionid 是 HttpOnly，document.cookie 读不到；
    // 登录态由 user_profile / UserID / Auth 与头像 DOM 兜底。
    'user_profile',
    'UserID',
    'Auth',
    'Authorization',
    'YX_USER_INFO',
    'yx_user_info',
    'userInfo',
    'user_info',
    'yx-login-info',
  ],
  userSelectors: [
    '[class*="userName"]',
    '[class*="user-name"]',
    '[class*="nickname"]',
    '[class*="avatar"]',
    '[class*="userInfo"]',
    '.user-info',
    '.user-name',
    '.nickname',
  ],
  // 无文本的登录信号：真实学习空间右上角头像 img[alt="头像"] 可见即已登录
  loggedInSelectors: ['img[alt="头像"]', '[class*="avatar"]'],
  loginPathRe: /\/(?:login|signin|sign-in|passport|sso|auth|pc\/login)(?:\/|$)/i,
  // 「studycontent / studentLog / ai-workspace」是目录/学习页；任务页（exercise/xcloud 等）不在其中
  catalogPathRe:
    /(?:course-list|courselist|mycourse|course-detail|\/course\/|\/learn\/|\/studentLog(?:\/|$)|\/studycontent(?:\/|$)|\/pro\/lms\/(?!.*studycontent)|\/ai-workspace\/lms-graph|\/v2\/web\/index(?:\/|$))/i,
  // 只保留明确的任务 URL 标记；ai-workspace/lms-graph 本身是目录，不能再笼统判任务页
  taskPathRe:
    /(?:\/exercise\/|\/exer(?:\/|$|\?)|[?&]node_id=|\/iframe-exercise\/|\/xcloud\/|\/video-student\/|\/studentCards\/|\/student-lesson-report\/|\/fullscreen\/|\/activity\/)/i,

  catalogSelectors: [
    // 雨课堂 v2 目录（studentLog）：每个条目里的 section 卡片 / 批量展开后的叶子节点
    '.logs-list .content-box section',
    '.activity__wrap',
    // 雨课堂 pro lms / ai-workspace / 直播页叶子节点
    '.leaf-detail',
    '.leaf-item',
    '.nav-item-leaf-box',
    // 通用结构（保留启发式兜底）
    '[class*="lesson-item"]',
    '[class*="lessonItem"]',
    '[class*="chapter-item"]',
    '[class*="chapterItem"]',
    '[class*="section-item"]',
    '[class*="sectionItem"]',
    '[class*="task-item"]',
    '[class*="taskItem"]',
    '[class*="courseware"]',
    '[class*="video-item"]',
    '[class*="videoItem"]',
    '[class*="knowledge"]',
    '[class*="leaf-node"]',
    '[class*="leafNode"]',
    '[class*="catalog-item"]',
    '[class*="catalogItem"]',
    '[class*="course-item"]',
    '[class*="courseItem"]',
    'li[class]',
  ],
  // 雨课堂 v2 目录 / 批量区子项 / 新版学习空间目录项：DOM 中常没有 <a href>，靠点击打开
  clickOnlySelectors: [
    '.logs-list .content-box section',
    '.leaf_list__wrap .activity__wrap',
    '.activity__wrap',
    '.leaf-detail',
    '.leaf-item',
    '.nav-item-leaf-box',
  ],
  titleSelectors: [
    'h2',
    '.leaf-title',
    '.leaf-item-title',
    '.title',
    '.name',
    '[class*="title"]',
    '[class*="name"]',
    '[class*="text"]',
    'span',
    'a',
  ],
  statusSelectors: [
    '.statistics-box .aside',
    '.progress-wrap .text',
    '.progress',
    '.status',
    '.state',
    '[class*="status"]',
    '[class*="state"]',
    '[class*="progress"]',
    '[class*="finish"]',
    '[class*="complete"]',
  ],
  urlAllow:
    /(?:course|lesson|chapter|task|video|study|homework|quiz|exam|learn|content|studentLog|studentCards|xcloud|iframe-exercise|ai-workspace|lms-graph|activity|fullscreen)/i,
  maxTasks: 400,

  quizReason: '雨课堂当前页面题型暂未适配（仅支持选择/判断/填空）',
  documentReason: '雨课堂文档/课件任务暂未适配，请手动阅读',
  capabilities: {
    supportedTaskKinds: ['video', 'quiz', 'homework'],
  },
});
