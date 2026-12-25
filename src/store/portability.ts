/**
 * Data portability: JSON backup/restore,
 * ultra-compact Base64URL Bitset profile share codes, URL hash query sharing,
 * and optional File System Access API local file backup.
 */

import { CHARACTER_ID_LEDGER } from "../data";
import { compareCodePoint } from "../engine/bitset";
import { getNodeCountForDepth, MAX_UI_TREE_DEPTH, MIN_TREE_DEPTH } from "../engine/puzzle";
import type { SearchObjective, TreeSlotNodeId } from "../engine/types";
import { CodedError, type NonJaLocaleCode } from "../i18n";
import {
  createId,
  CURRENT_SCHEMA_VERSION,
  isSafeObjectKey,
  normalizeUserStore,
  type UserProfile,
  type UserStoreV1,
} from "./schema";

export const CURRENT_BACKUP_FORMAT = "umaffinity-pwa-backup" as const;
export const LEGACY_BACKUP_FORMATS = [
  "umacompatcalc-pwa-backup",
  "umasearch-pwa-backup",
] as const;
const ACCEPTED_BACKUP_FORMATS: ReadonlySet<string> = new Set([
  CURRENT_BACKUP_FORMAT,
  ...LEGACY_BACKUP_FORMATS,
]);

export interface PwaBackupEnvelope {
  format: typeof CURRENT_BACKUP_FORMAT | (typeof LEGACY_BACKUP_FORMATS)[number];
  version: 1;
  exportedAt: string;
  data: UserStoreV1;
}

export interface ImportResult {
  store: UserStoreV1;
  sourceFormat: "pwa-backup";
  importedProfiles: number;
  importedG1Overrides: number;
}

export interface SharedProfilePayload {
  version: number;
  characters: string[];
  /** Count of set bit IDs beyond the current ledger (forward compatibility). */
  unknownIdCount: number;
}

export interface ShareableSearchState {
  /** Tree depth >= 2; omitted when 2 for full backward compatibility with PWA/main URLs. */
  depth?: number;
  /** Optimization objective for depth >= 3; omitted when "total" for backward compatibility. */
  objective?: SearchObjective;
  root: string;
  fixed?: Partial<Record<TreeSlotNodeId, string>>;
  allowDuplicates?: boolean;
  maxPerParent?: number;
  maxResults?: number;
  useRaceBonus?: boolean;
}

// ============================================================================
// Base64URL helpers (UTF-8 & binary safe, works in Browser and Node)
// ============================================================================

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded =
    b64url.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** Compute standard IEEE 802.3 CRC-32 checksum over bytes[0 .. length). */
export function computeCrc32(bytes: Uint8Array, length = bytes.length): number {
  let crc = 0xffffffff;
  for (let i = 0; i < length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function strictBase64UrlToBytes(b64url: string): Uint8Array {
  if (!b64url || b64url.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(b64url)) {
    throw new CodedError(
      "err.share.invalid_chars",
      undefined,
      "共有コードに不正な文字または長さエラーが含まれています。",
    );
  }
  const bytes = base64UrlToBytes(b64url);
  // Reject non-canonical trailing padding bits (tampered last char)
  if (bytesToBase64Url(bytes) !== b64url) {
    throw new CodedError(
      "err.share.invalid_encoding",
      undefined,
      "共有コードのエンコード形式が不正です。",
    );
  }
  return bytes;
}

// ============================================================================
// 1. JSON Backup / Restore
// ============================================================================

export function exportBackupJson(store: UserStoreV1): string {
  const envelope: PwaBackupEnvelope = {
    format: CURRENT_BACKUP_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    data: normalizeUserStore(store),
  };
  return JSON.stringify(envelope, null, 2) + "\n";
}

function isPwaEnvelope(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.format === "string" &&
    ACCEPTED_BACKUP_FORMATS.has(obj.format) &&
    typeof obj.data === "object" &&
    obj.data !== null
  );
}

function isRawUserStoreV1(obj: Record<string, unknown>): boolean {
  return obj.schemaVersion === CURRENT_SCHEMA_VERSION && typeof obj.settings === "object";
}

/**
 * Import JSON from a PWA backup file.
 */
export function importBackupJson(
  jsonText: string,
  currentStore: UserStoreV1,
  mode: "replace" | "merge" = "merge",
): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new CodedError(
      "err.backup.json_parse",
      { detail },
      `JSON の解析に失敗しました: ${detail}`,
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CodedError(
      "err.backup.invalid_format",
      undefined,
      "不正なバックアップファイル形式です。",
    );
  }

  const obj = parsed as Record<string, unknown>;

  if (isPwaEnvelope(obj) || isRawUserStoreV1(obj)) {
    const incomingRaw = isPwaEnvelope(obj) ? obj.data : obj;
    const incoming = normalizeUserStore(incomingRaw);

    if (mode === "replace") {
      return {
        store: incoming,
        sourceFormat: "pwa-backup",
        importedProfiles: Object.keys(incoming.profiles).length,
        importedG1Overrides: Object.keys(incoming.g1RaceOverrides).length,
      };
    }

    // Merge mode: preserve existing profiles/overrides and merge incoming by name/key
    const merged = normalizeUserStore(currentStore);
    const nameToExistingId = new Map<string, string>();
    for (const p of Object.values(merged.profiles)) {
      nameToExistingId.set(p.name, p.id);
    }

    let importedProfiles = 0;
    for (const incProfile of Object.values(incoming.profiles)) {
      const existingIdByName = nameToExistingId.get(incProfile.name);
      let targetId: string;
      if (existingIdByName !== undefined) {
        targetId = existingIdByName;
      } else if (
        !isSafeObjectKey(incProfile.id) ||
        Object.prototype.hasOwnProperty.call(merged.profiles, incProfile.id)
      ) {
        // Avoid overwriting an existing differently-named profile on ID collision (e.g. "default-exclude")
        targetId = createId();
      } else {
        targetId = incProfile.id;
      }
      const nextProf: UserProfile = { ...incProfile, id: targetId };
      merged.profiles[targetId] = nextProf;
      nameToExistingId.set(nextProf.name, targetId);
      importedProfiles++;
    }

    if (incoming.activeExcludeProfileId) {
      const incActive = incoming.profiles[incoming.activeExcludeProfileId];
      if (incActive) {
        const mappedId = nameToExistingId.get(incActive.name);
        if (mappedId) merged.activeExcludeProfileId = mappedId;
      }
    }

    let importedG1Overrides = 0;
    for (const [chara, races] of Object.entries(incoming.g1RaceOverrides)) {
      if (!isSafeObjectKey(chara)) continue;
      merged.g1RaceOverrides[chara] = races.slice();
      importedG1Overrides++;
    }

    for (const [loc, map] of Object.entries(incoming.charaNameOverrides)) {
      if (!map) continue;
      const locKey = loc as NonJaLocaleCode;
      const nextMap: Record<string, string> = {
        ...(merged.charaNameOverrides[locKey] ?? {}),
      };
      for (const [jpName, customName] of Object.entries(map)) {
        if (!isSafeObjectKey(jpName)) continue;
        nextMap[jpName] = customName;
      }
      if (Object.keys(nextMap).length > 0) {
        merged.charaNameOverrides[locKey] = nextMap;
      }
    }

    for (const [loc, map] of Object.entries(incoming.raceNameOverrides)) {
      if (!map) continue;
      const locKey = loc as NonJaLocaleCode;
      const nextMap: Record<string, string> = {
        ...(merged.raceNameOverrides[locKey] ?? {}),
      };
      for (const [raceName, customName] of Object.entries(map)) {
        if (!isSafeObjectKey(raceName)) continue;
        nextMap[raceName] = customName;
      }
      if (Object.keys(nextMap).length > 0) {
        merged.raceNameOverrides[locKey] = nextMap;
      }
    }

    merged.settings = {
      ...merged.settings,
      locale: incoming.settings.locale,
      theme: incoming.settings.theme,
      useRaceBonus: incoming.settings.useRaceBonus,
      instantSearch: incoming.settings.instantSearch,
      showExcludeUntranslatedOption: incoming.settings.showExcludeUntranslatedOption,
      excludeUntranslated:
        incoming.settings.showExcludeUntranslatedOption &&
        incoming.settings.excludeUntranslated,
      showCharaNameEditorTab: incoming.settings.showCharaNameEditorTab,
      showRaceNameEditorTab: incoming.settings.showRaceNameEditorTab,
    };
    merged.updatedAt = new Date().toISOString();

    return {
      store: merged,
      sourceFormat: "pwa-backup",
      importedProfiles,
      importedG1Overrides,
    };
  }

  throw new CodedError(
    "err.backup.unknown_schema",
    undefined,
    "Umaffinity のバックアップファイル形式ではありません。",
  );
}

// ============================================================================
// 2. Versioned Single-Token Binary Profile Share Code (UMA01..UMA99 + CRC-32)
// ============================================================================

export const SHARE_CODE_MAGIC = "UMA";
export const CURRENT_SHARE_CODE_VERSION = 1;

const SHARE_CODE_PATTERN = /^UMA(\d{2})([A-Za-z0-9_-]+)$/;
const FLAG_HAS_EXTRA_NAMES = 0x01;
const FLAG_RESERVED_MASK = 0xfe;
const MAX_BITSET_BYTES = 4096;
const MAX_EXTRA_NAMES = 255;
const MAX_EXTRA_NAME_BYTES = 128;
const EXTRA_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

/**
 * Encode a character selection into a compact single-token versioned binary share code:
 *   UMA<2-digit-ver><Base64URL(version|flags|bitByteLen|bitset|[extra]|crc32)>
 *
 * Profile names are intentionally excluded so codes stay ultra-short (<= 40 chars for 137 chars),
 * deterministic across identical selections, and friendly for cross-device sync.
 * Uses the append-only CHARACTER_ID_LEDGER so existing character bit positions NEVER shift
 * when new characters are added in future releases.
 */
export function encodeProfileShareCode(
  selectedCharacters: Iterable<string>,
  ledger: readonly (string | null)[] = CHARACTER_ID_LEDGER,
): string {
  const ledgerIndex = new Map<string, number>();
  for (let i = 0; i < ledger.length; i++) {
    const name = ledger[i];
    if (name !== null) {
      ledgerIndex.set(name, i);
    }
  }

  const maxByteLen = Math.ceil(ledger.length / 8);
  const rawBits = new Uint8Array(maxByteLen);
  const extraSet = new Set<string>();
  let highestByte = -1;

  for (const rawChar of selectedCharacters) {
    const c = rawChar.trim();
    if (!c) continue;
    const id = ledgerIndex.get(c);
    if (id !== undefined) {
      const byteIdx = id >>> 3;
      rawBits[byteIdx] |= 1 << (id & 7);
      if (byteIdx > highestByte) highestByte = byteIdx;
    } else {
      extraSet.add(c);
    }
  }

  // Trim trailing zero bytes from bitset to keep codes compact
  const bitByteLen = highestByte + 1;
  const bitBytes = rawBits.subarray(0, bitByteLen);

  const extraNames = Array.from(extraSet).sort(compareCodePoint);
  if (extraNames.length > MAX_EXTRA_NAMES) {
    throw new CodedError(
      "err.share.too_many_extra",
      { max: MAX_EXTRA_NAMES },
      `台帳未登録キャラ数が上限 (${MAX_EXTRA_NAMES}) を超えています。`,
    );
  }

  const extraEncoded: Uint8Array[] = [];
  let extraSectionBytes = 0;
  if (extraNames.length > 0) {
    extraSectionBytes = 1; // uint8 extraCount
    for (const ex of extraNames) {
      const enc = textEncoder.encode(ex);
      if (enc.length === 0 || enc.length > MAX_EXTRA_NAME_BYTES) {
        throw new CodedError(
          "err.share.invalid_extra_char",
          { name: ex },
          `不正なキャラクター名です: ${ex}`,
        );
      }
      extraEncoded.push(enc);
      extraSectionBytes += 1 + enc.length;
    }
  }

  const flags = extraNames.length > 0 ? FLAG_HAS_EXTRA_NAMES : 0;
  // Frame: version(1) + flags(1) + bitByteLen(2) + bitset(B) + extra + crc32(4)
  const payloadLen = 4 + bitByteLen + extraSectionBytes;
  const frame = new Uint8Array(payloadLen + 4);
  const view = new DataView(frame.buffer);

  let offset = 0;
  frame[offset++] = CURRENT_SHARE_CODE_VERSION;
  frame[offset++] = flags;
  view.setUint16(offset, bitByteLen, false);
  offset += 2;
  frame.set(bitBytes, offset);
  offset += bitByteLen;

  if (extraEncoded.length > 0) {
    frame[offset++] = extraEncoded.length;
    for (const enc of extraEncoded) {
      frame[offset++] = enc.length;
      frame.set(enc, offset);
      offset += enc.length;
    }
  }

  const crc = computeCrc32(frame, payloadLen);
  view.setUint32(payloadLen, crc, false);

  const verStr = String(CURRENT_SHARE_CODE_VERSION).padStart(2, "0");
  return `${SHARE_CODE_MAGIC}${verStr}${bytesToBase64Url(frame)}`;
}

function decodeV1Frame(
  frame: Uint8Array,
  payloadEnd: number,
  ledger: readonly (string | null)[],
): SharedProfilePayload {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  let offset = 1; // byte 0 is version (already verified === 1)

  if (payloadEnd < 4) {
    throw new CodedError("err.share.truncated", undefined, "共有コードのデータ長が不足しています。");
  }

  const flags = frame[offset++];
  if ((flags & FLAG_RESERVED_MASK) !== 0) {
    throw new CodedError("err.share.invalid_flags", undefined, "共有コードのフラグが不正です。");
  }

  const bitByteLen = view.getUint16(offset, false);
  offset += 2;
  if (bitByteLen > MAX_BITSET_BYTES || offset + bitByteLen > payloadEnd) {
    throw new CodedError(
      "err.share.invalid_bitset_len",
      undefined,
      "共有コードのビットデータ長が不正です。",
    );
  }

  const bitBytes = frame.subarray(offset, offset + bitByteLen);
  offset += bitByteLen;

  const extraNames: string[] = [];
  if ((flags & FLAG_HAS_EXTRA_NAMES) !== 0) {
    if (offset >= payloadEnd) {
      throw new CodedError(
        "err.share.corrupt_extra",
        undefined,
        "共有コードの拡張キャラ領域が破損しています。",
      );
    }
    const extraCount = frame[offset++];
    if (extraCount === 0) {
      throw new CodedError(
        "err.share.corrupt_extra",
        undefined,
        "共有コードの拡張キャラ数が不正です。",
      );
    }
    for (let i = 0; i < extraCount; i++) {
      if (offset >= payloadEnd) {
        throw new CodedError(
          "err.share.corrupt_extra",
          undefined,
          "共有コードの拡張キャラ領域が途中で終了しています。",
        );
      }
      const len = frame[offset++];
      if (len === 0 || len > MAX_EXTRA_NAME_BYTES || offset + len > payloadEnd) {
        throw new CodedError(
          "err.share.corrupt_extra",
          undefined,
          "共有コードの拡張キャラ名長が不正です。",
        );
      }
      let exName: string;
      try {
        exName = strictUtf8Decoder.decode(frame.subarray(offset, offset + len));
      } catch {
        throw new CodedError(
          "err.share.corrupt_extra",
          undefined,
          "共有コードの拡張キャラ名に不正な文字が含まれています。",
        );
      }
      offset += len;
      const trimmedEx = exName.trim();
      if (!trimmedEx || EXTRA_CONTROL_CHAR_PATTERN.test(trimmedEx)) {
        throw new CodedError(
          "err.share.corrupt_extra",
          undefined,
          "共有コードの拡張キャラ名が不正です。",
        );
      }
      extraNames.push(trimmedEx);
    }
  }

  if (offset !== payloadEnd) {
    throw new CodedError(
      "err.share.trailing_data",
      undefined,
      "共有コードに余分なデータが含まれています。",
    );
  }

  const charSet = new Set<string>();
  let unknownIdCount = 0;
  const totalBits = bitByteLen * 8;
  for (let id = 0; id < totalBits; id++) {
    if ((bitBytes[id >>> 3] & (1 << (id & 7))) === 0) continue;
    if (id < ledger.length) {
      const charName = ledger[id];
      if (charName !== null) {
        charSet.add(charName);
      } else {
        unknownIdCount++;
      }
    } else {
      unknownIdCount++;
    }
  }

  for (const ex of extraNames) {
    charSet.add(ex);
  }

  const characters = Array.from(charSet).sort(compareCodePoint);
  return {
    version: 1,
    characters,
    unknownIdCount,
  };
}

/**
 * Decode and strictly validate a UMA01..UMA99 single-token character-selection share code.
 * Verifies prefix, Base64URL canonical form, CRC-32 checksum, header version match,
 * exact frame byte length, and strict UTF-8 on any extra names.
 */
export function decodeProfileShareCode(
  code: string,
  ledger: readonly (string | null)[] = CHARACTER_ID_LEDGER,
): SharedProfilePayload {
  const trimmed = code.trim();
  const match = SHARE_CODE_PATTERN.exec(trimmed);
  if (!match) {
    throw new CodedError(
      "err.share.invalid_format",
      undefined,
      "共有コードの形式が正しくありません（UMA...）。",
    );
  }

  const prefixVersion = Number.parseInt(match[1], 10);
  if (prefixVersion < 1) {
    throw new CodedError(
      "err.share.invalid_version",
      undefined,
      "共有コードのバージョン番号が不正です。",
    );
  }
  if (prefixVersion > CURRENT_SHARE_CODE_VERSION) {
    throw new CodedError(
      "err.share.future_version",
      { version: match[1] },
      `この共有コードは新しいバージョン (v${match[1]}) で作成されています。アプリを更新してください。`,
    );
  }

  const frame = strictBase64UrlToBytes(match[2]);
  if (frame.length < 8) {
    throw new CodedError(
      "err.share.too_short",
      undefined,
      "共有コードが短すぎます（破損または不正な文字列です）。",
    );
  }

  const payloadEnd = frame.length - 4;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const expectedCrc = view.getUint32(payloadEnd, false);
  const actualCrc = computeCrc32(frame, payloadEnd);
  if (expectedCrc !== actualCrc) {
    throw new CodedError(
      "err.share.crc_mismatch",
      undefined,
      "共有コードの検証（CRC-32）に失敗しました。コードが破損しているか不正な文字列です。",
    );
  }

  const innerVersion = frame[0];
  if (innerVersion !== prefixVersion) {
    throw new CodedError(
      "err.share.version_mismatch",
      undefined,
      "共有コードのバージョン情報が一致しません（改ざんまたは破損）。",
    );
  }

  switch (innerVersion) {
    case 1:
      return decodeV1Frame(frame, payloadEnd, ledger);
    default:
      throw new CodedError(
        "err.share.unsupported_version",
        { version: innerVersion },
        `未対応の共有コードバージョンです (v${innerVersion})。`,
      );
  }
}

// ============================================================================
// 3. URL Hash Sharing (Search Query & Profile Import Links)
// ============================================================================

export function encodeSearchStateToHash(state: ShareableSearchState): string {
  const payload: ShareableSearchState = { ...state };
  if (payload.depth !== undefined && payload.depth <= MIN_TREE_DEPTH) {
    delete payload.depth;
  }
  if (payload.objective === undefined || payload.objective === "total") {
    delete payload.objective;
  }
  const json = JSON.stringify(payload);
  const encoded = bytesToBase64Url(textEncoder.encode(json));
  return `#q=${encoded}`;
}

export function decodeSearchStateFromHash(hash: string): ShareableSearchState | null {
  const clean = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(clean);
  const rawQ = params.get("q");
  if (!rawQ) return null;
  try {
    const decoded = textDecoder.decode(base64UrlToBytes(rawQ));
    const parsed: unknown = JSON.parse(decoded);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.root !== "string" || !obj.root.trim()) {
      return null;
    }

    const out: ShareableSearchState = { root: obj.root.trim() };

    let resolvedDepth = MIN_TREE_DEPTH;
    if (
      typeof obj.depth === "number" &&
      Number.isFinite(obj.depth) &&
      Math.floor(obj.depth) >= MIN_TREE_DEPTH
    ) {
      resolvedDepth = Math.min(MAX_UI_TREE_DEPTH, Math.floor(obj.depth));
      if (resolvedDepth > MIN_TREE_DEPTH) {
        out.depth = resolvedDepth;
      }
    }

    if (obj.fixed && typeof obj.fixed === "object" && !Array.isArray(obj.fixed)) {
      const rawFixed = obj.fixed as Record<string, unknown>;
      const maxSlotId = getNodeCountForDepth(resolvedDepth);
      const fixed: Partial<Record<TreeSlotNodeId, string>> = {};
      for (const [k, val] of Object.entries(rawFixed)) {
        if (!/^\d+$/.test(k)) continue;
        const slot = Number.parseInt(k, 10);
        if (slot < 2 || slot > maxSlotId) continue;
        if (typeof val === "string" && val.trim()) {
          fixed[slot] = val.trim();
        }
      }
      if (Object.keys(fixed).length > 0) {
        out.fixed = fixed;
      }
    }

    if (typeof obj.allowDuplicates === "boolean") {
      out.allowDuplicates = obj.allowDuplicates;
    }
    if (
      typeof obj.maxPerParent === "number" &&
      Number.isFinite(obj.maxPerParent) &&
      obj.maxPerParent >= 1
    ) {
      out.maxPerParent = Math.floor(obj.maxPerParent);
    }
    if (
      typeof obj.maxResults === "number" &&
      Number.isFinite(obj.maxResults) &&
      obj.maxResults >= 1
    ) {
      out.maxResults = Math.floor(obj.maxResults);
    }
    if (typeof obj.useRaceBonus === "boolean") {
      out.useRaceBonus = obj.useRaceBonus;
    }
    if (obj.objective === "child-first" || obj.objective === "min-151") {
      out.objective = obj.objective;
    }

    return out;
  } catch {
    return null;
  }
}

export function extractProfileShareCodeFromHash(hash: string): string | null {
  const clean = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(clean);
  const code = params.get("p");
  return code && SHARE_CODE_PATTERN.test(code) ? code : null;
}

// ============================================================================
// 4. Optional File System Access API (Chrome/Edge Desktop Local JSON Sync)
// ============================================================================

interface FileSystemWritableStreamLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemFileHandleLike {
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritableStreamLike>;
}

interface WindowWithFS {
  showSaveFilePicker?: (opts?: unknown) => Promise<FileSystemFileHandleLike>;
  showOpenFilePicker?: (opts?: unknown) => Promise<FileSystemFileHandleLike[]>;
}

export function isFileSystemAccessSupported(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as WindowWithFS;
  return (
    typeof w.showSaveFilePicker === "function" &&
    typeof w.showOpenFilePicker === "function"
  );
}

function isAbortError(err: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      err instanceof DOMException &&
      err.name === "AbortError") ||
    (typeof err === "object" &&
      err !== null &&
      "name" in err &&
      (err as { name?: unknown }).name === "AbortError")
  );
}

export async function saveBackupViaFilePicker(
  jsonText: string,
  suggestedName = "umaffinity-backup.json",
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const w = window as unknown as WindowWithFS;
  if (typeof w.showSaveFilePicker === "function") {
    try {
      const handle = await w.showSaveFilePicker({
        suggestedName,
        types: [
          {
            description: "Umaffinity JSON Backup",
            accept: { "application/json": [".json"] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(jsonText);
      await writable.close();
      return true;
    } catch (err) {
      if (isAbortError(err)) {
        return false;
      }
      throw err;
    }
  }
  // Standard browser download fallback
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

export async function loadBackupTextViaFilePicker(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  const w = window as unknown as WindowWithFS;
  if (typeof w.showOpenFilePicker === "function") {
    try {
      const [handle] = await w.showOpenFilePicker({
        multiple: false,
        types: [
          {
            description: "Umaffinity JSON Backup",
            accept: { "application/json": [".json"] },
          },
        ],
      });
      if (!handle) return null;
      const file = await handle.getFile();
      return await file.text();
    } catch (err) {
      if (isAbortError(err)) {
        return null;
      }
      throw err;
    }
  }
  return null;
}
