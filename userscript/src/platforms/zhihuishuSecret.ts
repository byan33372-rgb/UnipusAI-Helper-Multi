/**
 * 智慧树 secretStr 参数加密（AES-128-CBC + PKCS#7）。
 *
 * 真机侦察（2026-12-27，examloop 标签页内 WebCrypto PoC）实证：
 * - IV `1g3qqdh4jvbskb9x`，考试族密钥 EXAM `onbfhdyvz8x7otrp`，AI 课程族密钥
 *   AI `hw2fdlwcj4cs1mx7`（fuckZHS zd_utils.py Cipher）；
 * - GET 请求形：`?secretStr=<base64>&dateFormate=<秒×1000>`；
 * - POST 请求形：JSON body `{"secretStr": "...", "dateFormate": ...}`；
 * - 页面自身请求可用同密钥解回明文 JSON（含 19 位 courseId 字符串）。
 *
 * 实现：优先 WebCrypto（与页内 PoC 完全一致）；无 `crypto.subtle` 的环境
 * （jsdom / 非安全上下文）回退到 core/crypto 的 AES-128-ECB 原语 + IV 链式
 * 异或手动拼 CBC，密文与 WebCrypto 逐字节一致（标准 AES-128-CBC + PKCS#7）。
 */

import { aes128EcbDecrypt, aes128EcbEncrypt, base64Encode, base64UrlDecode, utf8Encode } from '../core/crypto';

/** 智慧树 secretStr 固定 IV（16 字节 ASCII）。 */
export const ZHS_SECRET_IV = '1g3qqdh4jvbskb9x';
/** 考试族（studentexamtest.zhihuishu.com）密钥。 */
export const ZHS_EXAM_SECRET_KEY = 'onbfhdyvz8x7otrp';
/** AI 课程族（kg-ai-run.zhihuishu.com）密钥。 */
export const ZHS_AI_SECRET_KEY = 'hw2fdlwcj4cs1mx7';

export interface ZhsSecretParams {
  /** base64 密文（标准字母表，含 `=` padding）。 */
  secretStr: string;
  /** 秒级时间戳 × 1000（对齐 fuckZHS `int(time.time())*1000`）。 */
  dateFormate: number;
}

/** 秒×1000 时间戳；`nowMs` 可注入（测试用）。 */
export function zhsTimestamp(nowMs?: number): number {
  const ms = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  return Math.floor(ms / 1000) * 1000;
}

function getSubtleCrypto(): SubtleCrypto | null {
  try {
    const candidate =
      (globalThis as { crypto?: Crypto }).crypto ??
      (typeof window !== 'undefined' ? (window as { crypto?: Crypto }).crypto : undefined);
    if (candidate?.subtle) return candidate.subtle;
  } catch {
    // ignore
  }
  return null;
}

function keyBytes(key: string): Uint8Array {
  const bytes = utf8Encode(key);
  if (bytes.length !== 16) {
    throw new Error(`智慧树 secretStr 密钥必须为 16 字节，实际 ${bytes.length}`);
  }
  return bytes;
}

function ivBytes(): Uint8Array {
  return utf8Encode(ZHS_SECRET_IV);
}

/** PKCS#7 填充（WebCrypto 路径由 AES-CBC 自动完成，仅回退路径使用）。 */
function pkcs7Pad(data: Uint8Array): Uint8Array {
  const pad = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + pad);
  out.set(data);
  out.fill(pad, data.length);
  return out;
}

function pkcs7Unpad(data: Uint8Array): Uint8Array {
  if (!data.length) return data;
  const pad = data[data.length - 1];
  if (pad < 1 || pad > 16 || pad > data.length) return data;
  return data.subarray(0, data.length - pad);
}

function decodeB64(secretStr: string): Uint8Array {
  // base64UrlDecode 兼容标准 base64 的 `+` `/` `=`（core/crypto B64_LOOKUP 覆盖）
  return base64UrlDecode(String(secretStr ?? '').trim());
}

async function aesCbcEncryptB64(plain: string, key: string): Promise<string> {
  const data = utf8Encode(plain);
  const subtle = getSubtleCrypto();
  if (subtle) {
    try {
      const cryptoKey = await subtle.importKey(
        'raw',
        keyBytes(key) as unknown as ArrayBuffer,
        { name: 'AES-CBC' },
        false,
        ['encrypt'],
      );
      const out = await subtle.encrypt(
        { name: 'AES-CBC', iv: ivBytes() as unknown as ArrayBuffer },
        cryptoKey,
        data as unknown as ArrayBuffer,
      );
      return base64Encode(new Uint8Array(out));
    } catch {
      // 回退纯 TS 实现（跨 realm Buffer/ArrayBuffer 兼容问题等）
    }
  }
  const padded = pkcs7Pad(data);
  const keyArr = keyBytes(key);
  const iv = ivBytes();
  const out = new Uint8Array(padded.length);
  let prev = iv;
  for (let offset = 0; offset < padded.length; offset += 16) {
    const block = padded.subarray(offset, offset + 16);
    const xored = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) xored[i] = block[i] ^ prev[i];
    const encrypted = aes128EcbEncrypt(xored, keyArr);
    out.set(encrypted, offset);
    prev = encrypted;
  }
  return base64Encode(out);
}

async function aesCbcDecryptText(secretStr: string, key: string): Promise<string> {
  const cipher = decodeB64(secretStr);
  const subtle = getSubtleCrypto();
  if (subtle && cipher.length && cipher.length % 16 === 0) {
    try {
      const cryptoKey = await subtle.importKey(
        'raw',
        keyBytes(key) as unknown as ArrayBuffer,
        { name: 'AES-CBC' },
        false,
        ['decrypt'],
      );
      const out = await subtle.decrypt(
        { name: 'AES-CBC', iv: ivBytes() as unknown as ArrayBuffer },
        cryptoKey,
        cipher as unknown as ArrayBuffer,
      );
      return new TextDecoder().decode(new Uint8Array(out));
    } catch {
      // 回退纯 TS 实现
    }
  }
  const keyArr = keyBytes(key);
  const iv = ivBytes();
  const out = new Uint8Array(cipher.length);
  let prev = iv;
  for (let offset = 0; offset + 16 <= cipher.length; offset += 16) {
    const block = cipher.subarray(offset, offset + 16);
    const decrypted = aes128EcbDecrypt(block, keyArr);
    for (let i = 0; i < 16; i += 1) out[offset + i] = decrypted[i] ^ prev[i];
    prev = block;
  }
  return new TextDecoder().decode(pkcs7Unpad(out));
}

/** 宽容 JSON 解析：整体 → `{...}` 截取 → 去尾部控制字符（侦察存证的 jsonOf 式）。 */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // try next
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      // try next
    }
  }
  let trimmed = text;
  while (trimmed.length && (trimmed.charCodeAt(trimmed.length - 1) ?? 0) < 32) {
    trimmed = trimmed.slice(0, -1);
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/**
 * 构造一组 secretStr 参数：payload JSON 加密为 secretStr，附 dateFormate（秒×1000）。
 * GET 用 `?secretStr=…&dateFormate=…`，POST 用 `{secretStr, dateFormate}` JSON body。
 */
export async function zhsSecretEncrypt(
  payload: Record<string, unknown>,
  key: string,
  dateFormate?: number,
): Promise<ZhsSecretParams> {
  const ts = zhsTimestamp(dateFormate);
  const secretStr = await aesCbcEncryptB64(JSON.stringify(payload), key);
  return { secretStr, dateFormate: ts };
}

/** 解密 secretStr 为明文文本（调试/侦察用）。 */
export async function zhsSecretDecryptText(secretStr: string, key: string): Promise<string> {
  return aesCbcDecryptText(secretStr, key);
}

/** 解密 secretStr 并解析为 JSON（失败返回 undefined）。 */
export async function zhsSecretDecrypt(
  secretStr: string,
  key: string,
): Promise<unknown | undefined> {
  const text = await aesCbcDecryptText(secretStr, key);
  return jsonOf(text);
}