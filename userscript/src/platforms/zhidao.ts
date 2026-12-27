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
 * - AI 智慧课程（新形态课程，2026-12 真机校准）：
 *   `ai-smart-course-student-pro.zhihuishu.com/learnPage/*`，「知识模块/知识单元 + 播放器」混合页：
 *   模块头 `.theme-name`、单元头 `.sub-theme-name`（`.el-collapse-item__header`），
 *   资源叶子 `.section-item-collapse-info`（当前 `.active`），标题 `.title-text`，
 *   进度 `.collapse-info-progress .progress-text`（「必学 N/M」），完成勾 `.checked-img`；
 *   AI 学伴欢迎语 `.wel-tooltip-title`（「Hi，姓名」）可作账号名信号。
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
    // AI 智慧课程学习页的 AI 学伴欢迎语（「Hi，姓名」）
    '[class*="wel-tooltip-title"]',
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
    // AI 智慧课程学习页的资源叶子（知识模块/单元树内）
    '.section-item-collapse-info',
  ],
  // 「目录树 + 播放器」混合页：这些标记可见即判目录，不被同屏 video 抢先进成任务页
  hybridCatalogSelectors: [
    '.section-item-collapse-info',
    '.child-info.hasvideo',
    '.file-item',
    '.clearfix.video',
  ],
  // 未展开的知识单元里叶子是隐藏节点，但点击仍会加载资源：扫描时放开可见性
  clickOnlyHiddenSelectors: ['.section-item-collapse-info'],
  // 知识模块/单元树懒挂载：扫描/重定位前展开折叠头（多轮：模块头→单元头）
  preScanExpand: {
    selector: '.el-collapse-item__header',
    rounds: 3,
    settleMs: 350,
  },
  titleSelectors: [
    // AI 智慧课程：单元/模块头在前（unitOf 也复用这组选择器），叶子标题 .title-text 在后
    '.sub-theme-name',
    '.theme-name',
    '.title-text',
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
    // AI 智慧课程：叶子向上找 .el-collapse-item（单元/模块容器），标题用 .sub-theme-name/.theme-name
    '.el-collapse-item',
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
    // 'document'：AI 智慧课程文档/外链叶经 docTriage API 分诊批量标记完成
    supportedTaskKinds: ['video', 'quiz', 'homework', 'document'],
  },
});
