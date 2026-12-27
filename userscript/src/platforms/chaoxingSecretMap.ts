/**
 * 学习通 font-cxsecret 字体混淆「码位 → 汉字」映射表（离线生成，随脚本分发）。
 *
 * 真机侦察（2026-12-27，劳动教育 4.8 章 120 题 doHomeWorkNew 作答页实证）：
 * - 题干/选项文本被替换字形（约 85% 题目），容器类名 `font-cxsecret`；
 * - `@font-face` 内联 base64 TTF（Source Han Sans CN 子集，usWeightClass=350，
 *   34,340B）：cmap fmt4 共 152 个映射码位（U+5BAA..U+849D 区段），post fmt1.0
 *   无自定义名字、name 表无映射 → 混淆码位对应的「真实汉字」只能离线解码；
 * - 生成工装（Tabbit-扩展/cx-atlas.mjs）：子集 cmap 码位 → 子集字形渲染 mask，
 *   与 NotoSansSC-VF（思源黑体同设计）wght=350 实例渲染的 20,976 个 CJK 候选
 *   逐字 24×24 alpha mask 对称差匹配，152/152 命中（歧义 5 个均语境正确），
 *   120 题全量解码抽样语义通顺、585 个解码字全为常用字。
 *
 * 解码规则（`decodeChaoxingSecretText`）：
 * - 码位在映射表里 → 逐字还原为真实汉字；
 * - 码位不在表里 → 原样保留。缺字判定（`secretCodepoints`，页面字体 cmap 实时
 *   读取，见 chaoxingSolver.readChaoxingSecretCodepoints）：cmap 内但表里缺字 =
 *   该页字体有新混淆码位 → 记入 `missing`（题目标记不可答，不猜）；cmap 读不到
 *   时回退 RANGES 区段判定（安全方向：宁可误标不可漏标）。
 * - 注意：题目文本里还有一类「cmap 外码位」——它们不经 cxsecret 字体渲染，
 *   浏览器回退显示其本身（真实汉字），不能计缺字；RANGES 回退只在 cmap 读取
 *   失败时生效。
 */

/** 混淆码位（小写十六进制，不带 U+ 前缀）→ 真实汉字。 */
export const CHAOXING_SECRET_MAP: Readonly<Record<string, string>> = Object.freeze({
  '5baa': '现',
  '5e86': '献',
  '5fc6': '僵',
  '60af': '业',
  '60fe': '思',
  '60ff': '这',
  '6100': '来',
  '6102': '认',
  '6103': '活',
  '6104': '对',
  '6105': '种',
  '6106': '产',
  '6107': '命',
  '610a': '消',
  '610b': '耗',
  '610c': '浪',
  '610e': '压',
  '6110': '抑',
  '6111': '在',
  '6112': '马',
  '6113': '动',
  '6115': '义',
  '6116': '会',
  '6117': '为',
  '6118': '自',
  '6119': '觉',
  '611d': '由',
  '611e': '异',
  '6121': '展',
  '6122': '面',
  '6125': '主',
  '6129': '性',
  '612a': '小',
  '612b': '是',
  '612d': '最',
  '612e': '优',
  '612f': '两',
  '6130': '化',
  '6131': '极',
  '6132': '共',
  '6133': '裕',
  '6135': '同',
  '6136': '数',
  '6138': '人',
  '6139': '富',
  '613a': '平',
  '613b': '均',
  '613c': '出',
  '613d': '众',
  '6140': '府',
  '6141': '模',
  '6142': '障',
  '6143': '桥',
  '6145': '距',
  '6146': '代',
  '6149': '的',
  '614a': '统',
  '614d': '全',
  '614f': '级',
  '6150': '治',
  '6151': '劳',
  '6152': '知',
  '6153': '子',
  '6154': '识',
  '6156': '领',
  '6157': '部',
  '6159': '导',
  '615c': '精',
  '615d': '民',
  '615e': '要',
  '615f': '重',
  '6160': '包',
  '6161': '不',
  '6165': '感',
  '6166': '翁',
  '6167': '责',
  '6168': '任',
  '6169': '神',
  '616c': '创',
  '616f': '艰',
  '6171': '利',
  '6172': '算',
  '6174': '私',
  '6175': '奉',
  '6178': '无',
  '6179': '克',
  '617a': '值',
  '617b': '论',
  '617d': '资',
  '617e': '入',
  '617f': '本',
  '6180': '者',
  '6181': '系',
  '6183': '求',
  '6184': '市',
  '6185': '关',
  '6186': '源',
  '6187': '然',
  '6188': '心',
  '6189': '总',
  '618b': '书',
  '618c': '工',
  '618d': '呵',
  '618f': '树',
  '6190': '志',
  '6191': '广',
  '6192': '就',
  '6193': '观',
  '6194': '念',
  '6195': '诚',
  '6196': '合',
  '6197': '实',
  '6198': '营',
  '6199': '经',
  '619b': '投',
  '619d': '巧',
  '619e': '取',
  '619f': '机',
  '61a0': '获',
  '61a1': '而',
  '61a2': '怠',
  '61a3': '敷',
  '61a5': '事',
  '61a6': '了',
  '61a7': '好',
  '61a8': '恶',
  '61a9': '贪',
  '61aa': '逸',
  '61ac': '受',
  '61ad': '享',
  '61af': '开',
  '61b0': '宣',
  '61b1': '和',
  '61b3': '状',
  '61b4': '安',
  '61b5': '于',
  '61b8': '保',
  '61b9': '守',
  '61ba': '乐',
  '61bb': '作',
  '61bc': '图',
  '61bd': '尊',
  '61be': '指',
  '63c4': '生',
  '6817': '隔',
  '695e': '愿',
  '6bb7': '泽',
  '6c8b': '供',
  '6e63': '费',
  '6fe8': '表',
  '7494': '珍',
  '849d': '大',
});

/**
 * 已知混淆码位区段（cmap 观测范围 U+5BAA..U+849D）。仅在页面字体 cmap 读不到
 * 时作为缺字判定的回退：区段内、表里缺字的码位视为「未解码的混淆字」；区段外
 * 码位视为真实文本。
 */
export const CHAOXING_SECRET_RANGES: readonly (readonly [number, number])[] = [
  [0x5baa, 0x849d],
];

/** 码位是否落在已知混淆区段内（cmap 不可用时的缺字回退判定）。 */
export function isChaoxingSecretCodepoint(codepoint: number): boolean {
  return CHAOXING_SECRET_RANGES.some(
    ([lo, hi]) => codepoint >= lo && codepoint <= hi && Number.isFinite(codepoint),
  );
}

export interface ChaoxingSecretDecodeResult {
  /** 解码后文本（缺字码位原样保留，便于人工排查）。 */
  text: string;
  /** 页面字体 cmap 内但映射表缺字的码位（去重、升序）。 */
  missing: number[];
}

/**
 * 按 codepoint 逐字还原文本。
 * - `map` 可注入（测试用小型合成表）；默认全量表。
 * - `secretCodepoints`：页面字体 cmap 码位集合（chaoxingSolver 实时读取）；
 *   提供时缺字判定以它为准（精确），缺省回退 RANGES 区段判定。
 */
export function decodeChaoxingSecretText(
  text: string,
  map: Readonly<Record<string, string>> = CHAOXING_SECRET_MAP,
  secretCodepoints?: Set<number> | null,
): ChaoxingSecretDecodeResult {
  let out = '';
  const missing = new Set<number>();
  for (const ch of String(text ?? '')) {
    const cp = ch.codePointAt(0) ?? 0;
    const mapped = map[cp.toString(16)];
    if (mapped) {
      out += mapped;
      continue;
    }
    const isSecret = secretCodepoints
      ? secretCodepoints.has(cp)
      : isChaoxingSecretCodepoint(cp);
    if (isSecret) {
      missing.add(cp);
      out += ch;
      continue;
    }
    out += ch;
  }
  return { text: out, missing: [...missing].sort((a, b) => a - b) };
}