/**
 * 雨课堂（yuketang.cn）适配器配置。
 *
 * 当前 MVP 支持：页面识别、登录态、目录卡片扫描、标准 HTML5 视频自动播放。
 * 自动答题 / 文档课件完成暂不在范围内，会明确返回 skipped_unsupported。
 */

import { createLinkPlatform } from './linkPlatform';

export const yuketangPlatform = createLinkPlatform({
  id: 'yuketang',
  displayName: '雨课堂',
  hosts: ['yuketang.cn', 'yuketang.com'],

  // 只检查存在性，不读取值。雨课堂登录后通常至少带 sessionid/university_id。
  cookieNames: ['sessionid', 'university_id', 'user_id', 'csrftoken'],
  storageKeys: ['YX_USER_INFO', 'yx_user_info', 'userInfo', 'user_info', 'yx-login-info'],
  userSelectors: [
    '[class*="userName"]',
    '[class*="user-name"]',
    '[class*="nickname"]',
    '[class*="avatar"]',
    '[class*="userInfo"]',
    '.user-info',
  ],
  loginPathRe: /\/(?:login|signin|sign-in|passport|sso|auth)(?:\/|$)/i,
  catalogPathRe: /(?:course-list|courselist|mycourse|course-detail|\/course\/|\/learn\/)/i,
  taskPathRe: /(?:video|lesson|chapter|task|homework|quiz|exam|study|activity)/i,

  catalogSelectors: [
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
  titleSelectors: ['[class*="title"]', '[class*="name"]', '[class*="text"]', '.title', '.name', 'span', 'a'],
  urlAllow: /(?:course|lesson|chapter|task|video|study|homework|quiz|exam|learn|content)/i,
  maxTasks: 400,

  quizReason: '雨课堂自动答题暂未适配；当前适配层只自动完成标准 HTML5 视频任务',
  documentReason: '雨课堂文档/课件任务暂未自动完成，请手动阅读',
  capabilities: {
    supportedTaskKinds: ['video'],
  },
});
