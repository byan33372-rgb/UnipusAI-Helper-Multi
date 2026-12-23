/**
 * 知到 / 智慧树（zhihuishu.com）适配器配置。
 *
 * 当前 MVP 支持：页面识别、登录态、目录卡片扫描、标准 HTML5 视频自动播放。
 * 自动答题 / 文档课件完成暂不在范围内，会明确返回 skipped_unsupported。
 */

import { createLinkPlatform } from './linkPlatform';

export const zhidaoPlatform = createLinkPlatform({
  id: 'zhidao',
  displayName: '知到',
  hosts: ['zhihuishu.com'],

  // CASLOGC / SESSION / vstoken 是知到登录后的常见 cookie；不把匿名 uuid 当登录态。
  cookieNames: ['CASLOGC', 'SESSION', 'vstoken', 'caslogin'],
  storageKeys: ['userInfo', 'user_info', 'zhihuishuUser', 'zhihuishu_user'],
  userSelectors: [
    '[class*="userName"]',
    '[class*="user-name"]',
    '[class*="nickname"]',
    '[class*="avatar"]',
    '[class*="userInfo"]',
    '.user-info',
  ],
  loginPathRe: /\/(?:login|signin|passport|sso|auth|cas)(?:\/|$)/i,
  // 「study」不在目录正则里，避免把 videoStudy 任务页误判成目录
  catalogPathRe: /(?:course|catalogue|catalog|chapter|learn|aidedteaching|onlineweb)/i,
  taskPathRe: /(?:videoStudy|studyVideo|video|lesson|chapter|homework|exam|quiz|task|courseware)/i,

  catalogSelectors: [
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
  titleSelectors: ['[class*="title"]', '[class*="name"]', '[class*="text"]', '.title', '.name', 'span', 'a'],
  urlAllow: /(?:course|chapter|lesson|video|study|homework|exam|quiz|task|learn)/i,
  maxTasks: 400,

  quizReason: '知到自动答题暂未适配；当前适配层只自动完成标准 HTML5 视频任务',
  documentReason: '知到文档/课件任务暂未自动完成，请手动阅读',
  capabilities: {
    supportedTaskKinds: ['video'],
  },
});
