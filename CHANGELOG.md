# 更新日志

本文件记录 UnipusAI-Helper 各版本的更新与修复内容及社区致谢。返回项目主页请查看 [README.md](README.md)。

---

## Userscript v1.0.0-rc.18（2026-12-27）

文档分诊 AI 族网关路径修复 + rc.17 误判分诊真机闭环：

- `[fix]` docTriage AI 族网关路径漏 `stu/` 服务前缀：真机 Blind Dates 叶验证时分诊日志 `list-knowledge-resource 不可用（code -1）` 降级 DOM 兜底；页内探针复现网关实际回 **404**（响应体无 `code` 字段 → aiRequest 归一为 -1）。对照 fuckZHS 实证正确路径 `run/gateway/t/stu/resources/list-knowledge-resource`、`stu/knowledge-study/course-basic`、`stu/studyRecord/completed`、`stu/studyRecord/study`，docTriage.ts 五处调用点全部补齐前缀；修复后真机探针 `code 200 OK`，并证实 Blind Dates 资源服务端 `studyStatus=1`（rc.17 的 DOM 兜底点卡上报本就生效，树勾未亮只是 UI 刷新滞后）
- `[verified]` rc.17 误判分诊真机闭环：Blind Dates 叶批量复跑，日志链「文档分诊（来源 url）→ DOM 兜底点卡 → 已完成 → 全部已选任务处理完成」；同页 rc.16 旧标签对照仍为「已跳过：题型暂未适配」
- `[test]` 网关 `stu/` 前缀回归钉 1 项（全部请求 URL 断言前缀）；全量 `npm run check` 973/973 通过（21 个测试文件）

---

## Userscript v1.0.0-rc.17（2026-12-27）

文档叶真机验证收尾（Blind Dates 叶竞态回归）：

- `[fix]` 文档叶误判 quiz/document：learnPage 文档叶的资源卡/预览区命中 WEAK quiz 类（`[class*="question"]`）→ inferTaskKind=quiz 直接进 solveQuizPage，docTriage 分诊没机会跑 →「题型暂未适配」跳过；docTriage 适用的页面在 quiz/homework/document 路线前先分诊，分诊判 video/done/already_done 就跟分诊
- `[test]` 误判分诊回归 1 项；全量 `npm run check` 972/972 通过（21 个测试文件）
- `[chore]` 真机：rc.16 批量复跑——openTask 重定位重试生效（3 叶全部「重新定位→已打开」），Public Libraries / New York 经 docTriage 标记完成；Blind Dates 误判竞态由本修复闭环

---

## Userscript v1.0.0-rc.16（2026-12-27）

docTriage 真机验证暴露的两处缺口修复（AI 课程文档叶批量）：

- `[fix]` openTask 重定位竞态：上一任务点击后知识树正在重渲（折叠漂移/单元标签漂移），单次「展开+扫描」可能 id 与标题+单元两路全空 →「任务缺少可用链接，无法打开」×3；改为展开+扫描最多重试 3 次（间隔 1.5s），preScanExpand settle 350→600ms
- `[fix]` 文档叶门禁：learnPage 文档叶页无可见媒体，「处理当前页 / 仅挂当前页 / 混合续跑」被 `_isHybridMediaPage` 门禁拒绝；新增 `isDocTriageApplicable`（learnPage URL 三段 15+ 位 ID）与媒体探测并联放行
- `[test]` 门禁回归拆两例（learnPage 文档叶放行 / 非 learnPage 目录无媒体仍拦）；全量 `npm run check` 971/971 通过（21 个测试文件）

---

## Userscript v1.0.0-rc.15（2026-12-27）

智慧树 AI 课程考试页 / 文档叶 + 学习通 work/练习三条自动作答线落地（fuckZHS P2 逆向成果 userscript 化 + 真机侦察实证）：

- `[feat]` examloop 考试页自动作答（`examloop.ts` + `examloopApi.ts`，API 主路线 + DOM 回退）：考试族 `studentexamtest.zhihuishu.com/gateway/t/v1`（openExam / updateUserUsedTime 心跳 / getExamSheetInfo 探活 / getExamQuestionInfo / saveAnswer / submit courseType 8）+ AI 族 `kg-ai-run` 端点封装；`secretStr` AES-128-CBC 加密（`zhihuishuSecret.ts`，WebCrypto 优先、无 subtle 环境回退 ECB 原语手拼 CBC，密文与页内 PoC 逐字节一致）；API 路线 = sheet 探活全 answerState=2 → `already_done`（不依赖 DOM 横幅）→ 可答条目遍历（阅读父题按 parentId 剔除、子题独立作答语篇拼提示词）→ AI 批量（≤60/批，答案=选项 id，多选 `#@#` 连接）→ saveAnswer 逐题 3–5s → submit（aiKnlowledgeId 先透传 segment4 失败降 0 重试）；DOM 回退 = `.question-area-content` 题区 + 题头徽章定题型 + label 无 input 选项（选中态 `bg-mainBg text-white`，另收 aria-checked）+ 答题卡 `button.size-[44px]` 按类名分流；19 位 courseId 全程字符串防精度丢失；安全边界：探活/openExam 失败降 DOM、DOM 无题区 error、未适配题型 skipped_unsupported（不猜答案）、全部保存 + submit 确认才 done
- `[feat]` AI 课程文档叶分诊（`docTriage.ts`）：linkPlatform unknown 落点前 API 分诊——`resources/list-knowledge-resource` 按 resourcesDataType 分桶（外链 d6/d12/d23 且 channel≠7、文本 d1、pdf·ppt d4、视频 d3/d2）；全外链/文本·office 无视频 → `studyRecord/completed` + `studyRecord/study` 批量标记（与站方 PreviewModal `statusUpload()` / learningPageWrap `Ht()` 同构，PoC 200 实证）；完成判定双源：重拉列表全 st1 → done；completed 全 200 但 UI 勾滞后 → done 注明「服务端已收，勾可能滞后」（站方 40 分钟未翻实证，不以勾为准）；含视频桶 → 回落 playMediaToEnd；API 不可用 → `.resources-list > *` 逐个 click DOM 兜底；knowledgeId 取不到 → not_ready 不猜
- `[feat]` 学习通 work/练习自动作答（`chaoxingSolver.ts`，DOM 路线）：`solveCurrentPage` 三态分诊——作答页（`a.btnSubmit`「提交」，排除 `a.btnSave` 暂时保存）→ 作答；已批阅（`.myAnswerBx`/`.correctAnswerBx` 或无提交按钮+已批阅文案）→ `already_done` 并按 qId 缓存答案（GM `unipus.chaoxing.answers.v1`）；壳/未识别 → `skipped_unsupported`；作答前 `isExamPage` 硬拦截考试卷；studentstudy 壳页 work iframe 未挂载时走「章节测验 tab → jobid 壳 → frame_content work 页」点击链 `openChaoxingWork`（ktoken/enc 一次性凭据不能存深链，iframe 工作器新增 open-work 消息）；答案来源三级：已批阅视图缓存（按 `data=` 真实字母匹配，`#randomOptions=true` 乱序展示安全）→ AI 批量（>60 题自动分批）→ cxsecret 缺字无缓存计 failed 不猜不伪 done；提交成功信号 = URL 跳转/断连、`stuStatus==5` workPop 弹窗确认
- `[feat]` 学习通 font-cxsecret 字体混淆解码（`chaoxingSecretMap.ts`）：内联 TTF cmap 152 个混淆码位（U+5BAA..U+849D 区段）离线生成「码位→汉字」映射表（子集字形渲染 mask 与 NotoSansSC 同字重实例 20,976 个 CJK 候选逐字 24×24 alpha 匹配，152/152 命中）；页面字体 cmap 实时读取判缺字——cmap 内但表里缺 = 该页有新混淆码位，题目记入 missing 标记不可答不猜；cmap 读不到回退区段判定（宁误标不漏标）
- `[fix]` examGuard 补 examloop 与文本误判：强标记 `.question-area-content` 与 `.grid.grid-cols-7` 容器内答题卡 tile（无 exam 词元也直接判考试，examloop 分支漏网时不误入答题器）；`bodyVisibleText` 优先 innerText、jsdom 克隆 body 剔除 script/style/noscript/template——修内联脚本 I18N 串（「提交试卷」「考试」）误判考试页
- `[test]` 新增 examloop / docTriage / chaoxingSolver 三个测试文件；examGuard 强标记与 I18N 误判回归；全量 `npm run check` 970/970 通过（21 个测试文件）

---

## Userscript v1.0.0-rc.14（2026-12-27）

Tabbit Browser（Violentmonkey）端到端测试反馈：工作台层叠守护 + 空闲会话同步：

- `[fix]` 工作台被页面压住：AI 课程页 Vue 把 documentElement 内的游离节点搬进自己的容器（带 transform/filter），工作台宿主跟随陷入低层叠上下文，被资源列/播放器覆盖（工作台在但看不见）；宿主守护每拍检查 `parentElement === documentElement`，被搬走时拉回根层；宿主 z-index 提至 2147483647
- `[fix]` 空闲会话同步：心跳未跑时每 10s 从盘上同步，多标签页空闲态 run/owner/completed 脱节不再停留在启动快照
- `[test]` 守护 reparent 回归 1 项；runner_deep_link describe 层级归位；全量 `npm run check` 891/891 通过（18 个测试文件）
- `[chore]` Tabbit 真机端到端：rc.13 部署（VM 重装按钮）、preScanExpand 22→24 折叠头全展开/58 任务、批量链（done 混合跳过→打开→重载→深链续跑→文档叶跳过→全部处理完成）、工作台层叠根因真机定位

---

## Userscript v1.0.0-rc.13（2026-12-27）

Tabbit Browser（Violentmonkey）真机监测诊断与多标签页批量修复：

- `[feat]` 扫描前展开折叠树：知到 AI 课程知识模块/单元树懒挂载（刚加载时 DOM 里只有活动单元），未挂载单元的叶子既扫不到也重定位不到，学习/批量链路以「任务缺少可用链接，无法打开」整链中断；`preScanExpand` 在扫描/重定位前点击折叠头展开（多轮：模块头→单元头）
- `[fix]` 抢锁重试等待：多标签页同时重注入后 claim 重试仅 1.5s（owner 心跳 TTL 15s），任务页会落入「需要检查」终态；改为轮询重载会话最多 20s，等 owner 释放或心跳过期再抢锁
- `[fix]` 心跳拍会话同步：多标签页重注入后各自持有启动时的内存快照（run/owner/completed 互相脱节），心跳每拍比对 `updatedAt`，其他标签页写入（释放/记完成/停止）时采纳并通知
- `[test]` `platforms_calibration` 增加折叠展开回归；全量 `npm run check` 890/890 通过（18 个测试文件）
- `[chore]` 真机诊断（CDP 9222 实时监测）：learnPage/examloop 多标签所有权图、学习时长模式中断链、会话脱节根因全部定位并修复

---

## Userscript v1.0.0-rc.12（2026-12-26）

跨界面跳转的工作台存活补全：

- `[fix]` `@match` 增加 `polymas.com` / `*.polymas.com`：智慧树 AI 教学中心（hike-teaching-center.polymas.com）与智能体课程（coursehub.polymas.com）此前不在注入范围，从课程页跳转到这些界面时脚本不会重注入、工作台随之消失；现在全平台域名跳转均由脚本管理器自动重注入恢复
- `[test]` `bundle_smoke` 的 `REQUIRED_MATCH_HOSTS` 增加 polymas.com；全量 `npm run check` 889/889 通过（18 个测试文件）
- `[chore]` 工作台存活机制汇总：documentElement 层宿主 + Shadow DOM 隔离 + 断开守护 2.5s 重挂（SPA 重渲）+ 脚本管理器随页面加载自动重注入 + GM 会话/布局/账号恢复；配合 @match 全覆盖后，跨平台界面跳转不再丢工作台

---

## Userscript v1.0.0-rc.11（2026-12-26）

多视频批量连播真机测试修复（智慧树 AI 课程）：

- `[fix]` 同 URL 深链重载死循环：批量点击「已是活动叶子」的任务时整页重载但 URL 不变，`_resumeFromDirectory` 会反复点击同一项。现在目录分支在 URL 未偏离时最多等 5 秒媒体出现，屏内有可播放媒体即按混合任务页续跑（`_runActiveBatchTask`）
- `[fix]` 懒加载视频资源漏识别：AI 课程资源面板晚于页面就绪挂载 `<video>`，处理时刻一次性发现会误判「未识别的任务类型」。`playMediaToEnd` 新增媒体发现等待窗口（`mediaFindTimeoutMs`，默认 10s 轮询）
- `[fix]` 题型推断懒加载重推：`solveCurrentPage` 判为「未识别的任务类型」前最多等 8 秒轮询重推（`<video>` 晚挂载时重推为 video 并播放，不再直接跳过）
- `[test]` 新增同 URL 混合任务页续跑、懒加载媒体发现与题型重推回归 3 项；全量 `npm run check` 889/889 通过（18 个测试文件）
- `[chore]` 真机多视频批量连播验证：4 叶批量（点击→重载→深链续跑→卡片重定位→返回目录→下一项→全部处理完成）全链日志闭环

---

## Userscript v1.0.0-rc.10（2026-12-26）

混合目录页「处理当前页」门禁修复 + 播放全链真机验证：

- `[fix]` 智慧树 AI 课程学习页（判目录 + 屏内播放器）的「处理当前页 / 仅挂当前页」曾被 `PLAYER_KINDS` 门禁拦截（「当前页面不支持」）；现在目录页存在**可见可播放媒体**即放行（`media.ts` 导出 `hasPlayableMedia`，runner `_isHybridMediaPage` 统一放宽两处门禁）
- `[test]` 新增混合页门禁回归 2 项（有媒体放行 / 无媒体仍拦截）；全量 `npm run check` 886/886 通过（18 个测试文件）
- `[chore]` 真机全链验证（智慧树 AI 课程 773s 视频、4 倍速）：「处理当前页」→ 起播 → 进度 11s→773.4s 全程 4 倍速无中断 → `ended` → 日志「当前页面处理完成」；工作台宿主守护摘除重挂真机实证

---

## Userscript v1.0.0-rc.9（2026-12-26）

播放保障链加固 + 深链任务页批量续跑 + 工作台宿主守护（借鉴自动连播插件 v0.6.4 的真机踩坑史）：

- `[feat]` `media.ts` 播放保障链：`play()` 被拒/挂起后 2.5s 看门狗升级——播放按钮合成点击 → 静音代播（绕过自动播放策略，整页重载后无用户手势也能起播）→ 再点按钮，单次播放最多 3 轮升级；起播成功后 `ratechange` 夺回倍速、`media error` 自动 `load()` 重试一次
- `[feat]` 防暂停：平台失焦/鼠标移出自动暂停且非用户主动暂停时自动恢复（500ms 延迟 + 2.5s 节流）；用户暂停识别（播放器区域内 `isTrusted` 真实点击「在播→暂停」且不像播放控件 → 尊重暂停不抢回）；`visibilitychange` 回前台恢复已起播视频；视频元素被平台重建（防挂机）时轮询自动重新接管
- `[fix]` 深链任务页批量续跑：智慧树 AI 课程这类平台点击叶子后整页重载、页面仍被判为目录时，URL 已偏离目录 URL 且有活动任务 → 按任务页续跑（`_runActiveBatchTask`），不再回目录重挑任务把当前项跳过
- `[feat]` 工作台宿主断开守护：页面 SPA 重渲把 host 从 document 摘掉后 2.5s 自动重挂（宿主本就在 `documentElement` 层 + Shadow DOM 隔离，配合油猴每次加载自动重注入，工作台不再随页面交互/重渲消失）
- `[test]` 新增 `media_playback.test.ts`（升级链 / 防暂停 / 用户暂停识别 / 错误重试 4 项）与 `runner_deep_link.test.ts`（深链续跑 / 目录续跑 / 宿主守护 3 项）；全量 `npm run check` 884/884 通过（18 个测试文件）

---

## Userscript v1.0.0-rc.8（2026-12-26）

知到/智慧树 **AI 智慧课程（新形态课程）学习页**真机校准：

- `[feat]` AI 智慧课程适配：`ai-smart-course-student-pro.zhihuishu.com/learnPage/*`「知识模块/知识单元 + 播放器」混合页判为目录页（新增 `hybridCatalogSelectors`，明确目录树先于同屏视频），目录扫描与批量接力可用；真实页面实测扫描 56 项资源叶子
- `[feat]` 资源叶子扫描：`.section-item-collapse-info` 叶子（`.title-text` 标题、「必学 N/M」进度、`.checked-img` 完成勾）；折叠单元内叶子同样入扫（新增 `clickOnlyHiddenSelectors` 可见性白名单）；无链接卡片去重 key 拼入单元标签，不同单元的同名叶子（如「Language Points」）不再被合并
- `[fix]` `statusFromCard` 完成/锁定图标对白名单隐藏叶子不再要求可见；无任何进度标记的裸叶子不再被「单元标题容器」过滤误杀
- `[fix]` `unitOf` / `titleOf` 支持平台标题选择器与隐藏节点透传，单元归属与叶子标题不再粘连进度文本
- `[feat]` 登录态：AI 学伴欢迎语 `.wel-tooltip-title`（「Hi，姓名」）作为账号名信号；真机验证账号名、目录扫描、叶子点击打开（深链恢复 + 资源切换）全部正常
- `[test]` `platforms_calibration.test.ts` 新增 AI 智慧课程回归 2 项；全量 `npm run check` 877/877 通过（16 个测试文件）

---

## Userscript v1.0.0-rc.7（2026-12-26）

新增学习通（chaoxing）只读适配层：

- `[feat]` 新增 `platforms/chaoxing.ts`：域名 `chaoxing.com` / `chaoxing.net`；登录态识别（`_uid` / `UID` / `fid` / `uf` / `cx_p_token` / `xxtenc` cookie + 用户信息 DOM）；页面识别（登录 / 课程目录 / 任务 / 练习）
- `[feat]` 课程章节扫描：课程目录位于 `#frame_content-zj` iframe，新增 postMessage 桥（顶层发扫描/打开请求，iframe 工作器读取章节并回传）；真实页面实测扫描 65 项任务
- `[feat]` 练习只读：递归读取嵌套同源 iframe 中的 `.TiMu` 题目，统计单选/多选/判断题量；已提交页面返回 `already_done`，不重复作答；未提交返回 `skipped_unsupported`，不自动作答/提交；真实页面实测 29 题（10 单选 / 12 多选 / 7 判断）
- `[chore]` `@match` 增加 `chaoxing.com` / `*.chaoxing.com` / `*.chaoxing.net`；平台注册表、登录态存储与测试同步
- `[test]` 新增 `platforms_chaoxing.test.ts`（7 项）；全量 `npm run check` 875/875 通过（16 个测试文件）

> 学习通当前仅支持读取（章节 / 题目 / 答案 / 完成状态），不支持自动作答或提交。

---

## Userscript v1.0.0-rc.6（2026-12-26）

雨课堂真实已登录页面校准（学习空间 / studentLog 目录）：

- `[fix]` 登录态：雨课堂 `sessionid` 为 HttpOnly，`document.cookie` 读不到；新增 `user_profile` / `UserID` / `Auth` 存储信号与头像 `img[alt="头像"]` 可见信号，账号名优先取 `name`；真实页面已验证识别为已登录
- `[fix]` 页面类型：题目可能位于同源 iframe（`#iframeExerciseId`），`pageKind` / `inferTaskKind` 先解析答题文档再判断；`ai-workspace/.../exercise/` 现在判任务页；知到目录 `lessonList` 不再被 `lesson` 误判任务页
- `[fix]` 答题解析：同源 iframe 中的已提交题目可识别为 `already_done`（真实页面实测 `single_choice`，不重复作答/提交）
- `[fix]` 目录扫描：过滤单元/章节标题与课堂签到/公告/直播等非任务项；真实 studentLog 目录从 20 项（含 2 个单元标题）收敛到 15 项有效任务
- `[test]` 新增真实结构回归（HttpOnly 登录态、ai-workspace iframe 作业页）；全量 `npm run check` 868/868 通过（15 个测试文件）

> 真实页面只验证了「已提交题目不重复作答」和目录/登录态识别；未完成题目的真实自动填写与提交仍需单独测试。

---

## Userscript v1.0.0-rc.5（2026-12-26）

代码层加固（无需真机登录即可离线验证）：

- `[fix]` 提交结果校验：点击提交后等待「确认提交」弹窗并自动点确认，随后必须检测到提交成功状态（弹窗关闭/提交按钮隐藏或禁用/成功文案）；超时返回 `error`，不再把“只是点了一下提交按钮”当成 `done`
- `[fix]` 批量模式可点击卡片重定位：从任务页返回目录/刷新后，会话中的 `_element` 丢失时，按稳定 id（或标题+单元）在当前目录重新扫描定位卡片再点击，避免雨课堂 v2 / 知到卡片式目录从第二项起全部 `not_opened`
- `[fix]` 知到弹题分页节点重查：每页重新查询 `.el-pager .number` 并等待内容切换，避免 Vue 重渲染后使用已卸载节点；弹题提交同样需要成功状态确认
- `[fix]` 考试拦截误判收窄：`交卷` 不再单独作为考试信号，需配合考试/剩余时间/答题卡；普通带「交卷」按钮的练习页不会被误拦
- `[test]` 新增 `platforms_quiz_submit.test.ts`（3 项）与弹题分页/点击卡片回归；全量 `npm run check` 866/866 通过（15 个测试文件）

---

## Userscript v1.0.0-rc.4（2026-12-26）

考试页硬拦截：直接打开雨课堂/知到考试页时也不再按普通 quiz 自动作答或提交。

- `[fix]` 新增 `userscript/src/platforms/examGuard.ts`：通过 URL/hash/query（`exam`/`kaoshi`/`answer-exam`/`doexamination` 等）、考试专属 DOM（`exam-paper`/`examPaper`/`kaoshi`/`[data-exam]` 等）与可见文本（`交卷`/`提交试卷`/`答题卡`+`考试`/`剩余时间`）三类信号识别考试页，同时排除 `example` 等普通类名误判
- `[fix]` `solveQuizPage` 与平台 `solveCurrentPage` 双重拦截考试页，返回 `skipped_unsupported` 并记录原因；不调用 AI、不点击提交
- `[test]` 新增 `userscript/tests/platforms_exam_guard.test.ts`（8 项）；全量 `npm run check` 861/861 通过

---

## Userscript v1.0.0-rc.3（2026-12-24）

基于上游 `YSJohnson/UnipusAI-Helper` 最新 `main`（`d920616`，2026-12-21）核对后的独立魔改版重发。

- `[chore]` 逐文件归一化比对上游 `main` 与独立维护版：rc.1 之后的 9 个上游提交（含 `#193` 口语题异步加载切题、v2 讨论题异步评论框、v2 共享材料阅读上下文、学习时长挂满后提交与恢复门控、内联 favicon 图标与 README 访问量徽章）已全部包含，无上游功能或修复遗漏；未恢复上游提交历史、co-author 或共创者列表
- `[chore]` 保留独立维护版魔改与来源声明：雨课堂/知到目录校准与选择/判断/填空答题 MVP、多账号本地记录、文本字数上限增强；`@namespace` / `@downloadURL` / `@homepageURL` / `@supportURL`、`LICENSE`（AGPL-3.0）与 `@copyright` 均指向本独立构建
- `[docs]` 同步 README 与官网版本徽标至 `v1.0.0-rc.3`；更新 `多平台适配-遗留与下一步.md` 的上游同步基线

---

## Userscript v1.0.0-rc.2（2026-12-24）

多平台适配（实验）完成目录与答题页结构校准，新增选择/判断/填空题自动答题 MVP、多账号本地记录与切换入口，并补齐文本字数上限处理。

- `[feat]` 多平台适配层（实验）：内置雨课堂/知到适配器（页面识别、独立登录态持久化、目录卡片扫描、标准 HTML5 视频自动播放与学习时长）；平台改版主要调整 `userscript/src/platforms/yuketang.ts` / `zhidao.ts` 配置
- `[feat]` 雨课堂/知到目录校准：支持无 `<a href>` 的可点击卡片与题号/标签（`雨课堂 .logs-list/.tag use[xlink:href]`、`.activity__wrap`、新版学习空间；`知到 .child-info.hasvideo`、`.file-item`、`.clearfix.video`、卡片式与 fusion），识别数字进度/百分比/完成图标/锁定图标，排除导航设置、考试与外层重复容器
- `[feat]` 雨课堂/知到自动答题 MVP：支持单选、多选、判断、填空（含知到课中弹题分页、知到作业与雨课堂练习 iframe），复用工作台已配置的大模型给出结构化 JSON 答案并校验选项选中/填空写入后提交；未适配题型、文档/课件、考试区域与未配置 AI 均明确跳过或报错，不伪造完成
- `[feat]` 登录态校准与多账号记录：雨课堂仅以 `sessionid` 为登录凭据、知到排除匿名 `uuid/acw_tc`；每平台保存多条非敏感账号元数据（兼容旧版单账号数据），新增油猴菜单「切换平台活动账号（仅本地记录）」与工作台徽标提示（真实登录态切换仍需用户在浏览器重新登录，不读取/不写入 token 或 cookie 值）
- `[fix]` 修复文本 / 简答题答案超过平台字数上限时原地卡死：同时读取 `maxlength` 与自身/祖先/兄弟 `data-count` 并取最小值，支持中文句末标点与英文词边界截断，截断下沉到 `_fillInputs` / `_answerFill`，`_fillMyVoiceText` 的 500 字上限改为 `min(500, 声明上限)`（不再写死 500；`course-v2` 与 `course-v3` 同步）
- `[feat]` 学习时长模式新增「挂满后提交」选项：每段停留时长挂满后在当前页面自动作答并提交，提交完成后再推进到下一题（边刷时长边提交）；支持目录批量与「仅挂当前页」，刷新 / 断点续挂可原地续提交且不重复计时或重复提交，默认关闭不影响原有行为

---

## Userscript v1.0.0-rc.1（2026-12-15）

很高兴向大家宣布，**UnipusAI-Helper userscript版今天正式发布 `v1.0.0-rc.1`**！经过十余个早期版本的持续迭代与社区反馈，userscript版已正式成为项目唯一主线，原 Python 桌面版同步转入维护模式。欢迎升级体验并反馈细节问题，一起把 `v1.0.0` 正式版打磨完善。

本版本补齐 `course-v2` 限时自主口语题适配，并修复开放口语复读、角色扮演提交及提交限流处理问题：

- `[feat]` 适配 `course-v2` 限时自主口语题（`.p-oral-personal-state`），支持识别录音时限、自动启动与等待开始录音及停录收尾
- `[fix]` 修复开放口语题复读题干并反复重录的问题：按题目指令区分跟读与自主回答、在意图不明时由 AI 判定并按时限生成回答稿，同时在 `course-v2` 按新评分复核低分录音并区分内容重写与时序重试（[#180](https://github.com/YSJohnson/UnipusAI-Helper/issues/180)）
- `[fix]` 适配角色扮演题的录音图标点击触发，并在页面存在可用提交按钮时执行整页自动提交
- `[fix]` 识别 `course-v2` 与 `course-v3` 提交限流回执（`600001` / `600002`），触发限流时立即停止批量任务、保留剩余勾选并提示稍后手动续跑（[#181](https://github.com/YSJohnson/UnipusAI-Helper/issues/181)）

---

## Userscript v0.2.0（2026-12-12）

在 500 项任务、500 条日志的工作台渲染基准中，勾选和分数刷新耗时的中位数均降低约 90%，日志面板打开时的追加耗时降低约 82%；脚本安装包由 1.21 MiB 缩至 639 KiB（约小 48%），并新增标签切换和勾选反馈动效。

- `[feat]` 更新工作台顶栏、任务分组和交互动效，默认使用浅色，可在设置中切换深色；滚动区域保留滚动操作，适配窄屏
- `[feat]` 日志默认跟随最新消息，向上滚动时暂停跟随，滚回底部或点击「回到最新」即可恢复
- `[perf]` 按变化增量更新任务状态、选中项、分数和日志，按需渲染隐藏面板，并让拖动与浏览器绘制帧同步
- `[perf]` 构建时压缩脚本正文，保留油猴安装元数据
- `[fix]` 服务商、语音预设和模型变更先保留为草稿，「放弃修改」恢复上次保存的配置
- `[fix]` 切换教材时清空旧教材的扫描结果、选择与进度；新扫描从空选择开始，保留必修任务快捷选择
- `[fix]` 保留的日志中，同一版本的「工作台已就绪」提示只显示一次
- `[fix]` 完善页面结构快照、日志和官方答案诊断信息的密钥脱敏（[PR #168](https://github.com/YSJohnson/UnipusAI-Helper/pull/168)，提交 `2627592`）

---

## Userscript v0.1.9（2026-12-10）

新增学习时长模式并整理悬浮工作台界面，同步修复目录跳转中断误报、指定弹窗自动关闭及登录跳转识别问题。

- `[feat]` 新增学习时长模式，支持英雄卡「自动作答 / 学习时长」双模式切换、目标时长预设与自定义输入、自然波动分段与护栏抽样/多轮轮播、仅挂当前页、暂停/继续、跳过本题动态重分摊、断点续挂、静音媒体自动播放及温和保活
- `[fix]` 新增长时间未操作继续使用提示与学习截止期非计分提示的安全自动关闭，同时保留提交、交卷、重做等危险确认弹窗的严格拦截
- `[fix]` 修复 `*.unipus.cn` 下显式 SSO/登录路径识别及登录页维持「等待登录」与进度保留，避免目录页隐藏登录表单造成误判
- `[fix]` 修复目录跳转过程中因页面卸载中断触发的任务打开误报（[#177](https://github.com/YSJohnson/UnipusAI-Helper/issues/177)）
- `[refactor]` 整理悬浮工作台界面，移除顶栏被挤压的页面类型胶囊并统一活动横幅与顶栏进度的时间制展示

---

## Userscript v0.1.8（2026-12-09）

修复 v3 任务得分与答案解析串读、自评量表作答、题组状态识别及长画布连线问题。

- `[fix]` 按当前任务范围内的题组汇总得分并读取答案解析，避免混入同章其他任务的结果（[#175](https://github.com/YSJohnson/UnipusAI-Helper/issues/175)）
- `[fix]` 修复 `evaluation_group` 自评量表的重复星级文本、多小题数字答案切分与选中状态确认（[#175](https://github.com/YSJohnson/UnipusAI-Helper/issues/175)）
- `[fix]` 正确识别已提交的题组，并在滚回任务锚点后按当前任务范围重扫，识别 `Critical thinking` 等小节内延迟挂载的题组（[#175](https://github.com/YSJohnson/UnipusAI-Helper/issues/175)）
- `[fix]` 长画布连线时分别滚动定位源端点与目标端点，并按实际配对确认新连线、等量换线和已有连线（[#175](https://github.com/YSJohnson/UnipusAI-Helper/issues/175)）

---

## Userscript v0.1.7（2026-12-08）

修复 v3 选词填空词库芯片导致的小题数不符拦截、v2 `dialog-follow` 对话挖空口语题解析与录音停录误判，以及目录加载与切单元稳态问题。

- `[fix]` `TaskOrchestrator.solveV3InDocument` 的小题数校验与单元测试预扫描、`PublishQuestionParser.groupKey` 及 `domSnapshot.captureV3` 统一改用 `topLevelQuestionNodes`，避免选词填空词库芯片（`[data-option-value]`）及嵌套 `[data-question-id]` 被误计为小题触发「小题数不符」（[#162](https://github.com/YSJohnson/UnipusAI-Helper/issues/162)）
- `[fix]` `blankSpeaking` 新增 `extractFiberRecordAudioUrl` 提取 `contents[].relevance[].path` 中的待录角色原声并扩展 `extractFiberReferenceText` 支持 `recordConfig` 与 `rule` 参考句；`v2Parser` 将 `.dialog-follow-question-wrapper` 纳入录音题容器与单按钮对话上下文，在已有原声 URL 时不再误标 `needs_speech_script`（[#161](https://github.com/YSJohnson/UnipusAI-Helper/issues/161)）
- `[fix]` `speakingSolvers` 新增 `recordActiveState`，优先读取 React Fiber `isRecording` 并排除空闲态 0 进度环（`stroke-dashoffset="0"`），修复录音结束时误触发二次点击的问题（[#161](https://github.com/YSJohnson/UnipusAI-Helper/issues/161)）
- `[fix]` `courseCatalog.selectCourseUnit` 仅统计当前可见旧任务节点；`navigator.openCatalogTask` 将单元列表等待上限提高至 20s 并在切单元后为延迟渲染任务补充短轮询窗口，提升批量处理稳态（[#161](https://github.com/YSJohnson/UnipusAI-Helper/issues/161)）
- **致谢**：感谢 [@canye1949](https://github.com/canye1949)（[#162](https://github.com/YSJohnson/UnipusAI-Helper/issues/162)）与 [@qqwe99176-art](https://github.com/qqwe99176-art)（[#161](https://github.com/YSJohnson/UnipusAI-Helper/issues/161)）。

---

## Userscript v0.1.6（2026-12-08）

修复近期合并后出现的 v3 任务作用域越界、提交回执与单元测试答题卡过严校验、目录占位锁定误判及 v2 纯视频边界干扰问题。

- `[fix]` 为 v3 `PublishTaskScope.select()` 补齐懒加载同级/上级标题上界动态重算，防止后续未勾选小节题组与音视频被越界处理
- `[fix]` `inspectSubmitResponse` 兼容 `{ code: 200 }` / `{ success: true }` 响应，且 `waitForSubmitComplete` 在无错误且非评测状态时识别页面明确「提交成功」提示，避免已提交任务误判失败
- `[fix]` 修复 v3 单元测试页面缺少「答题卡共计」文案时拒绝提交的问题（回退核对 `executedQuestions >= totalQuestions`）、修复 `rich_text_read_group` / `discussion_group` 内嵌媒体被任务级跳过的问题，补齐提交按钮 DOM 节点兜底与 `idleReveals` 守卫递增
- `[fix]` `openCatalogTask` 恢复 `settleTimeoutMs: 3000` 并对扫描非锁定任务的瞬间占位「已锁定」等待刷新，删除 `generateQuestionsSignature` 中重复的 `VIDEO/AUDIO` 签名代码，排除 `<input type="range">`、`.vjs-control-bar` 与页眉控件对纯视频页识别的干扰，并支持单元测试重做同分时按「最近提交时间/提交次数」确认回执

---

## v3.9.23（2026-12-08）

修复旧版 `course-v2` 教材被误判未打开与占位锁定退出的严重回归，并加固 v3 音视频完成判定、工作台未确认提示与配置页接口探测异常处理。

- `[fix]` `TASK_PAGE_MARKER_JS` 补齐 `course-v2`（`ucontent.unipus.cn`）与 `iTest` 页面容器标记，`_wait_task_page_opened` 兼容仅 hash 变化的 SPA 路由跳转，修复《新视野大学英语 视听说教程 2》等原有教材误报「任务页未打开」的问题
- `[fix]` `_process_selected_tab` 恢复 `select_course_unit(..., settle_timeout=3.0)` 并对扫描期非锁定任务的瞬间占位「已锁定」轮询等待刷新，修复退回目录时误报「任务仍未解锁」的问题
- `[fix]` `_publish_try_play` 绑定 `ended` 事件监听 `__ucEnded` 防止播完归零漏检，懒加载封面兜底仅匹配新挂载媒体防止跨小节误抓旧视频，并将 `hasPopup` 收窄为带作答控件/测验弹窗类名的弹窗且限制 90s 宽限上限
- `[fix]` 细化 `WorkbenchController._task_unconfirmed` 日志原因（区分停止、核对异常与平台未确认），并为 `_probe_api_worker` / `_fetch_models_worker` 增加兜底异常捕获防止检测状态永久卡死

---

## Userscript v0.1.5（2026-12-07）

优化新版模型与服务商配置、日志作用域管理，并集中修复 v2 多选与 v3 口语录音、题组媒体及连线题作答问题。

- `[feat]` 设置页将「选择提供商」调整至大模型 API 首位（首项为「自定义 OpenAI 兼容接口」，内置 DeepSeek / OpenAI / OpenRouter / 阿里云百炼 / 硅基流动 5 家预设），新增「拉取模型清单」（`GET /models`）与可选模型下拉框，并在 `@connect` 补充 `openrouter.ai`（issue #152）
- `[fix]` 兼容新版 OpenAI 模型参数，在接口拒绝 `max_tokens` 或自定义 `temperature` 时自动降级为 `max_completion_tokens` / 省略温度并记住当前会话策略；补充 HTTP 403 地区受限识别与错误摘要展示（issue #152）
- `[refactor]` 精简 STT / TTS 预设并补齐关闭 STT 选项，跨域名切换服务商时自动清空旧密钥与旧模型 ID
- `[fix]` 持久化日志改为按标签页作用域隔离并加入过期淘汰机制，修复关闭标签页重开后残留历史日志的问题
- `[fix]` 泛化旧版播放器多选题 CSS Modules 选择器，补全内层复选框点击、选中态校验与 `.ant-checkbox-wrapper` 题干剥离，阻止纯视频容器吞并混合页多选题（PR #154）
- `[fix]` 剥离 `<audio>` / `<video>` 回退提示文案，避免朗读与语音合成误读浏览器提示文本，并补充 `debug_mode` 下的语音合成失败诊断信息（issue #123）
- `[feat]` 课程扫描补充学习记录差集检测，对网页目录无入口的未完成必修/计分任务给出告警提示（issue #87）
- `[fix]` 修复 v3 多录音小题中途 DOM 重渲染后沿用脱离文档旧引用导致仅完成第一题或停止录音失败的问题（issue #141）
- `[fix]` 修复 v3 题组内长音频在查答案前静默播完导致的长时间阻塞，改为仅对题组外任务级媒体播完并补充播放日志、题组内媒体短预播 3 秒
- `[fix]` 修复 v3 React Flow 连线题在沙箱环境下构造鼠标/指针事件 `view` 参数报错导致连线无响应的问题，补充全 realm PointerCapture 打桩、滚动定位与双轮拖拽重试，并优先取题组说明避免无障碍提示混入题干
- **致谢**：感谢 [@JieZhiF](https://github.com/JieZhiF)（PR #154）、[@Site02](https://github.com/Site02)（issue #152）、[@t2x-f5i](https://github.com/t2x-f5i)（issue #141）、[@dotfrankruan](https://github.com/dotfrankruan)（issue #123）与 [@Kaiserunix](https://github.com/Kaiserunix)（issue #87）。

---

## v3.9.22（2026-12-07）

兼容 OpenAI 新一代模型参数，补齐学习记录未挂接任务告警，并修复 v3 多录音小题失效与无题干听力选择题丢题问题。

- `[fix]` 主作答、视频弹窗题分析与配置页探活支持 `max_tokens` 自动降级为 `max_completion_tokens`、自动省略不支持的 `temperature` 并记住当前会话策略，补充 HTTP 403 地区受限识别与 400 错误摘要展示（issue #152）
- `[feat]` 课程目录扫描新增学习记录差集检测，对网页目录无入口的未完成必修/计分任务输出告警提示（issue #87）
- `[fix]` 修复 v3 无文字题干的多小题听力单选/多选题被整组丢弃的问题（issue #141）
- `[fix]` 为 v3 录音题补充题组与小题 ID 重定位恢复机制，提交前无条件按 key 重新定位题组，并在视口已达标时跳过 `setDeviceMetricsOverride`，修复多录音小题元素失效及仅完成第一题的问题（issue #141）
- **致谢**：感谢 [@Site02](https://github.com/Site02)（issue #152）、[@t2x-f5i](https://github.com/t2x-f5i)（issue #141）与 [@Kaiserunix](https://github.com/Kaiserunix)（issue #87）。

---

## Userscript v0.1.4（2026-12-07）

- `[fix]` 修复《新视野大学英语（第四版）视听说教程2》前置配音任务无法完成的问题，按每句台词的时间段截取教材原声，并识别开放口语题干和录音倒计时（issue #93）
- `[feat]` 支持按词库补全挖空口语题和合并朗读多行对话，跳过录音时同时跳过口语材料准备（PR #146）
- `[fix]` 修复角色扮演未选角时漏识别题目及角色名相近时混入其他角色台词的问题（PR #147）
- `[fix]` 适配 Firefox 的虚拟麦克风和音频解码（PR #118）
- `[feat]` 支持旧版 U 校园目录，按单元和章节定位任务，批量打开前检查实时锁定状态（issue #93、PR #128）
- `[fix]` 修复相邻页题干相似时翻页误判、顶部页签漏做及单选题干富文本丢失的问题（PR #120、#131）
- `[fix]` 修复图片下拉选错仍判成功、空位填写顺序错误及隐藏提交标记导致跳题的问题（PR #119、#121）
- `[fix]` 适配新版样式的填空、单选和富文本简答框，并支持隐藏音频转写（PR #129）
- `[feat]` 支持旧版单元测试跨域试卷中的听力与听写，关闭弹窗后核对本轮提交结果（PR #142）
- `[fix]` 修复新版单元测试复用其他任务的试卷及试卷内容替换后仍读取旧页面的问题（PR #122）
- `[fix]` 按当前小节播放懒加载媒体并读取 VTT/SRT 字幕，修复相邻小节材料混入题目上下文的问题（PR #143）
- `[fix]` 支持富文本官方答案和判断改错双空，按当前题组定位课程树中的答案（PR #144）
- `[feat]` 新增模型、语音识别和语音合成服务预设，切换服务时清空旧服务密钥（PR #127）
- `[fix]` 统一编号答案的输出格式（PR #89）
- **致谢**：感谢 [@Map1e-Suk1](https://github.com/Map1e-Suk1)（PR #118–#122、#143、#144、#146、#147）、[@JieZhiF](https://github.com/JieZhiF)（PR #127–#129、#131、#142）、[@wocwang](https://github.com/wocwang)（PR #89）与 [@Zzy-114514](https://github.com/Zzy-114514)（issue #93）。

---

## v3.9.21（2026-12-07）

- `[fix]` 修复视频配音原声定位及旧播放器首屏尚未加载就跳过任务的问题，打开前检查任务是否已解锁（issue #93）
- `[fix]` 修复阅读器锚点缺失或目录点击未生效时任务定位失败的问题（PR #88、#89）
- `[fix]` 修复填空答案以数字或小数开头时被截断、句首大写误触发及模型说明文字混入答案的问题（issue #92、PR #86、#106）
- `[fix]` 修复官方答案接口异常、主观题回退、判断题否定词和选项选中态识别问题（PR #83、#84）
- `[fix]` 修复懒加载小节边界导致测验卡片错配的问题，支持横向轮播小测并核对本轮判分与成绩提交结果（PR #107、#113）
- `[fix]` 修复连线尚未生成就判定失败的问题，超时后按原方向重试（PR #108）
- `[fix]` 支持精读模式和列表正文，关闭精读遮罩后继续处理后续题组（PR #115）
- `[fix]` 按任务范围逐个播放视频并等待播放结束，支持懒加载续播和官方字幕，区分词汇发音与短听力材料（PR #114、#140）
- `[fix]` 非选择题按截图开关附图，模型拒绝可选配图时回退到纯文本作答（PR #116）
- `[feat]` 工作台展示平台叶子进度和待上传任务，优先按平台目录行状态核对完成结果（PR #134、#135、#148）
- `[feat]` 新增目录扫描统计和题组诊断日志，区分未渲染、没有题组和解析为空（PR #133）
- `[feat]` 配置界面支持检测 API、拉取并滚动选择模型，开发模式支持界面热重载（PR #136、#137、#148）
- `[feat]` 启动时可检查桌面版更新，遇到油猴版 Release 时从主线读取桌面版本号（PR #145）
- **致谢**：感谢 [@Kaiserunix](https://github.com/Kaiserunix)（PR #83、#84、#86、#106–#108、#113–#116）、[@wocwang](https://github.com/wocwang)（PR #88、#89、#133–#137、#140、#145、#148）与 [@Zzy-114514](https://github.com/Zzy-114514)（issue #93）。

---

## Userscript v0.1.3（2026-12-05）

- `[fix]` 修复《新视野大学英语（第四版）读写教程1》下拉填空重复计数、菜单定位及选项映射异常的问题，填写后确认实际选中状态
- `[fix]` 修复音频播放器覆盖静音与倍速设置的问题，保持配置速率播放至自然结束
- `[fix]` 修复《新视野大学英语（第四版）读写教程3》含中文注释的词库填空被误识别为词汇单选题的问题
- `[fix]` 修复多页词库填空提前消费后续答案的问题，按实际题组切换对齐官方答案
- `[fix]` 修复平台限频等业务失败被误报提交成功的问题，并等待本次答题小结刷新后读取成绩
- `[fix]` 修复视频弹题读取分数与提交平均分不一致的问题，完善媒体任务完成日志
- `[fix]` 修复《新视野大学英语（第四版）视听说教程2》词汇跟读重录时漏读外层评分、反复录制第一条的问题，并补齐录音页自动提交（issue #95）
- **致谢**：感谢 [@radiohead436](https://github.com/radiohead436)（issue #95）的反馈与协助。

---

## Userscript v0.1.2（2026-12-05）

- `[fix]` 修复视频播放完成后后续翻页题目被跳过的问题（issue #82）
- `[fix]` 修复选择式选词填空（Banked cloze）卡死或无法作答的问题（issue #82）
- `[fix]` 修复含小数、数字或时间的填空答案被误删前缀及官方答案拆分异常的问题（issue #92）
- **致谢**：感谢 [@Rin10X](https://github.com/Rin10X)（issue #82）与 [@xhtx123138](https://github.com/xhtx123138)（issue #92）的反馈与协助。

---

## Userscript v0.1.1（2026-12-04）

- `[feat]` 新增量表评分 / 滑块自我评估题型自动作答与提交
- `[feat]` 新增多文件 / 附件上传题与已提交解析视图自动识别并跳过
- `[fix]` 修复拖拽排序题误判顺序导致 0 分交卷的问题
- `[fix]` 修复弹窗答题视频播完后漏点提交的问题，并支持官方答案与 AI 优先作答
- `[fix]` 修复新版 UAI BBS 讨论区发帖失败的问题
- `[fix]` 修复目录页批量点击任务误报无反应及播放器重复初始化的问题
- `[fix]` 修复音频精读页缺少日志、进度归零及切页报错的问题
- `[fix]` 修复跨页材料上下文残留、过期单元误判重做及词汇跟读手动停止状态误报的问题

---

## Userscript v0.1（2026-12-01 · 早期测试）

- `[feat]` 推出浏览器油猴 / 脚本猫版，无需安装 Python 与浏览器驱动，单文件即装即用
- `[feat]` 内置可拖动、折叠与隐藏的悬浮工作台，支持按单元分组扫描、任务筛选、批量处理与跨页断点续跑
- `[feat]` 适配新旧双代播放器及主流题型（选择、判断、各类填空、匹配、排序、连线、阅读问答、翻译、写作、讨论区、自评/闪卡、音视频与口语录音）
- `[feat]` 支持官方答案接口优先、AI 大模型兜底、目标正确率控制、录音跳过策略与词汇跟读开关
- `[feat]` 支持纯浏览器虚拟麦克风录音注入、在线音频转写与一键导出脱敏日志/页面结构

---

## v3.9.20（2026-11-30）

- `[fix]` 修复浏览器切后台或最小化时任务卡顿、节流与断联的问题（issue #79、PR #81）
- `[fix]` 修复多教材目录扫描状态错乱及部分新版课程计分与进度识别异常（PR #76）
- `[fix]` 修复页面分数误匹配导致误重做及后台词汇跟读翻页卡死的问题（PR #77）
- `[fix]` 修复内嵌下拉填空多空作答与官方答案选项匹配异常的问题（PR #80）
- **致谢**：感谢 [@Irris251](https://github.com/Irris251)（PR #76、#77、#81）、[@wocwang](https://github.com/wocwang)（PR #80）与 [@xmzzmark](https://github.com/xmzzmark)（issue #79）。

---

## v3.9.19（2026-11-27）

- `[fix]` 修复长文本框无法自动聚焦输入及写入校验失败的问题（issue #75）
- `[fix]` 修复视频任务重复播放两遍的问题（issue #75）
- `[feat]` 新增新版单元测试选词填空与翻译题型适配，并修复翻译方向与多空切片问题（issue #74）
- **致谢**：感谢 [@xmzzmark](https://github.com/xmzzmark)（issue #75）。

---

## v3.9.18（2026-11-26）

- `[fix]` 修复批量处理时课程目录加载与切换单元超时跳题的问题（issue #73）
- `[fix]` 修复简答、写作及 My Voice 等长文本页面提交确认超时与弹窗误判的问题（issue #73）
- `[fix]` 修复 My Voice 附件未上传完成即提前提交的问题（issue #73）
- **致谢**：感谢 [@xmzzmark](https://github.com/xmzzmark)（issue #73）。

---

## v3.9.17（2026-11-26）

- `[feat]` 新增实验性官方答案接口（默认开启），客观题优先填写官方答案并按天缓存，未命中或失败时自动回落至 AI 作答
- `[feat]` AI 接口配置改为可选项，未配置 AI 时也可完成官方答案覆盖的客观题；模型连通性检测改为手动触发
- `[feat]` 配置界面新增官方答案接口开关

---

## v3.9.16（2026-11-25）

- `[feat]` 新增客观题目标正确率控制（支持单值或区间配置，主观题与录音题不受影响）（issue #66）
- `[feat]` 新增三档跟读/录音任务自动跳过策略（不跳过 / 仅跳过跟读 / 跳过全部录音）（issue #66）
- `[feat]` 配置界面新增目标正确率与录音跳过选项
- **致谢**：感谢 [@RexChen2008](https://github.com/RexChen2008)（issue #66）。

---

## v3.9.15（2026-11-25）

- `[feat]` 新增纯展示/示例页自动跳过，单任务失败时继续处理后续任务并输出汇总（issue #71）
- `[fix]` 修复自提交类录音题型被误判提交失败及提交确认误判的问题（issue #71）
- `[fix]` 修复视频中途弹窗答题超时、答完不续播及弹窗模型参数异常的问题（issue #71）
- **致谢**：感谢 [@xmzzmark](https://github.com/xmzzmark)（issue #71）。

---

## v3.9.14（2026-11-24）

- `[fix]` 修复搭配填空多空错位与题面已给首字母重复输入的问题（issue #68）
- `[fix]` 修复搭配题关联学习材料无法正确读取的问题（issue #68）
- **致谢**：感谢 [@cmby666](https://github.com/cmby666)（issue #68）。

---

## v3.9.13（2026-11-23）

- `[feat]` 新增自动重做达标分配置（默认录音类 70 分、其余题型 80 分，可在配置文件或设置界面修改）（issue #67）

---

## v3.9.12（2026-11-22）

- `[fix]` 修复旧版播放器排序题无法自动作答的问题（issue #62）
- **致谢**：感谢 [@MaiYidai](https://github.com/MaiYidai)（issue #62）。

---

## v3.9.11（2026-11-21）

- `[fix]` 修复切换任务或重做后听力音频上下文丢失的问题（issue #63）
- `[fix]` 修复带题型标签的选择题答案无法正确解析的问题（issue #63）
- **致谢**：感谢 [@WisteriaRecollection](https://github.com/WisteriaRecollection)（issue #63）。

---

## v3.9.10（2026-11-21）

- `[feat]` 适配《新一代大学英语（第二版）视听说教程3（思政版）》排序题、词汇跟读与翻译录音题
- `[fix]` 修复音视频延迟加载导致的播放卡顿问题
- **致谢**：感谢 [@Hamburg-Sheep](https://github.com/Hamburg-Sheep)。

---

## v3.9.9（2026-11-15）

- `[feat]` 适配《新探索研究生英语（提高级）视听说教程》分页口语录音题及带图口语题

---

## v3.9.8（2026-11-15）

- `[fix]` 修复词汇跟读切卡漏录及阅读问答页面重绘后漏题的问题（issue #57）
- `[feat]` 句子跟读支持优先使用页面参考音频

---

## v3.9.7（2026-11-13）

- `[feat]` 适配新版视听说课程的自评量表题、独立单元测试及学习进度记录
- `[fix]` 修复新版播放器窄窗口下录音异常的问题

---

## v3.9.6（2026-11-09）

- `[feat]` 全新升级原生桌面工作台界面，新增任务进度概览、整行勾选、搜索恢复与处理完成后自动导航
- `[fix]` 修复开启「排除不计分题目」后仍可误选不计分任务的问题
- `[chore]` 整理项目目录结构

---

## v3.9.5（2026-11-09）

- `[feat]` 新增段落信息匹配与词汇卡跟读题型适配（#49、#52）
- `[feat]` 新增计分状态识别与「排除不计分题目」筛选开关
- **致谢**：感谢 [@NovaJuly](https://github.com/NovaJuly)（#49、#52）与 [@longbeize](https://github.com/longbeize)。

---

## v3.9.4（2026-11-08）

- `[feat]` 适配《新一代大学英语（提高篇）视听说教程 1》纯音频练习与段落跟读题（issue #41）
- `[fix]` 修复录音结果误判及 AI 返回空内容后不再重试的问题（issue #41）
- **致谢**：感谢 [@HackerWang119](https://github.com/HackerWang119)（issue #41）。

---

## v3.9.3（2026-11-05）

- `[feat]` 适配《理解当代中国》新版播放器目录扫描、口语录音、样音跟读与音视频材料预处理（issue #30）
- `[fix]` 修复快速处理定位偏差、失败任务误标已完成及旧版语音服务报错问题（issue #30）

---

## v3.9.2（2026-11-03）

- `[feat]` 新增 macOS 运行适配，支持原生窗口控制与快捷键（[#35](https://github.com/YSJohnson/UnipusAI-Helper/pull/35)）
- `[fix]` 修复非 Windows 环境启动崩溃、Edge 检测及启动脚本异常关闭问题
- **致谢**：感谢 [@Twiikeyee](https://github.com/Twiikeyee)（[#35](https://github.com/YSJohnson/UnipusAI-Helper/pull/35)）。

---

## v3.9.1（2026-10-29）

- `[feat]` 任务列表升级为多层可折叠目录树，支持整条路径搜索
- `[feat]` 优化必修/选修视觉徽章区分、放大任务字号并统一为深色主题

---

## v3.9.0（2026-10-28）

- `[feat]` 新增中文括注填空词汇对照复用与主观录音题 TTS 自动作答（issue #29）
- `[feat]` 新增在线与本地双 TTS 语音引擎支持
- `[fix]` 修复部分录音按钮无法识别及主观录音评分判定异常的问题
- **致谢**：感谢 [@mctea01](https://github.com/mctea01)（issue #29）。

---

## v3.8.0（2026-10-28）

- `[feat]` 新增新版视听说课程跟读/朗读录音题自动作答（issue #26）

---

## v3.7.1（2026-10）

- `[fix]` 优化「扫描当前单元」交互、按钮层级与重新扫描时的列表清理问题

---

## v3.7.0（2026-10）

- `[feat]` 新增任务完成状态显示、默认仅勾选未完成必修、单单元扫描与断点续跑
- `[feat]` 新增人物匹配、翻译段落、首字母搭配填空、视频总结、自评清单与讨论区发帖题型适配
- `[feat]` 新增作答完成后自动提交功能，优化界面字号与日志格式
- **致谢**：感谢 [@iceqi717](https://github.com/iceqi717)。

---

## v3.6.0（2026-10）

- `[feat]` 初步适配新版播放器教材（单选、多选、判断、各类填空、简答、翻译、写作与连线匹配）
- **致谢**：感谢 [@Miku196](https://github.com/Miku196)。

---

## v3.5.x 及更早

- **2026-10-07**：修复多选题判定与选项点击（#20）；兼容新版课程目录结构（#16）
- **2026-09-24**：适配 U校园 AI 版 5.0，修复 Python 3.13+ 依赖安装失败
- **2026-09-18**：修复同名任务定位与停止响应问题
- **2026-09-09**：精简冗余代码与依赖
- **2026-09-04**：修复音频转写本地模式报错问题
- **2026-07-05**：v3.5.0 题型更新
- **2026-06-07**：更换 Fluent UI 界面
