/**
 * Shared V1.3 frontend validation and temporal formatting helpers aligned with
 * src/domain/primitives.ts and src/domain/memory.ts.
 */

import type { MemorySnapshotView, ReportPeriod } from './memory-client.js';

export const REPORT_PERIOD_PATTERN = /^\d{4}(?:Q[1-4]|H[12])?$/;
export const UTC_MILLIS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function isValidReportPeriod(value: string): value is ReportPeriod {
  return REPORT_PERIOD_PATTERN.test(value);
}

/**
 * Parses a V1.3 frozen `utcSchema` timestamp (`YYYY-MM-DDTHH:mm:ss.SSSZ`, exact 3-digit milliseconds).
 * Verifies exact calendar date round-trip via `new Date(ms).toISOString() === value` so rolled-over
 * invalid dates like `2026-02-31T00:00:00.000Z` and non-millisecond timestamps are rejected.
 */
export function parseStrictUtcMillis(value: string): number | null {
  if (!UTC_MILLIS_PATTERN.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  if (new Date(ms).toISOString() !== value) return null;
  return ms;
}

export function isValidUtcMillis(value: string): boolean {
  return parseStrictUtcMillis(value) !== null;
}

/**
 * Compares two UTC ISO timestamps numerically by parsed epoch milliseconds (never raw lexicographical order).
 */
export function compareUtcTimestamps(a: string, b: string): number {
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (Number.isFinite(msA) && Number.isFinite(msB)) {
    return msA - msB;
  }
  return a.localeCompare(b);
}

/**
 * Formats a V1.3 UTC millisecond timestamp (or null) into a concise YYYY-MM-DD display label.
 */
export function formatUtcDateLabel(utcIso: string | null | undefined, fallback = '发布时间未注明'): string {
  if (!utcIso || !isValidUtcMillis(utcIso)) return fallback;
  return utcIso.slice(0, 10);
}

/**
 * Compares two ISO timestamps by parsed epoch milliseconds (never raw string lexicographical order).
 * Returns false if either timestamp cannot be parsed.
 */
export function isTimestampAtOrBefore(timestamp: string, asOf: string | null): boolean {
  if (!asOf) return true;
  const tsMs = Date.parse(timestamp);
  const asOfMs = Date.parse(asOf);
  if (!Number.isFinite(tsMs) || !Number.isFinite(asOfMs)) return false;
  return tsMs <= asOfMs;
}

/**
 * Escapes inline Markdown / HTML control characters in dynamic titles and metadata for safe profile export.
 */
export function escapeMarkdownInline(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/([\\`*_{}[\]()#+\-!|<>])/g, '\\$1');
}

/**
 * Sanitizes plain-text memory bodies for safe Markdown profile export:
 * escapes HTML angle brackets and neutralizes line-leading Markdown block structures
 * (ATX headings, thematic breaks / Setext underlines, fenced code blocks) while keeping
 * normal prose and [Sn] source citations readable.
 */
export function formatMarkdownMemoryBody(body: string): string {
  const htmlSafe = body.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return htmlSafe
    .split(/\r?\n/)
    .map((line) => {
      if (/^\s{0,3}#{1,6}(?:\s|$)/.test(line)) {
        return line.replace(/^(\s{0,3})(#+)/, '$1\\$2');
      }
      if (/^\s{0,3}(?:([-*_])(?:\s*\1){2,}|={2,})\s*$/.test(line)) {
        return line.replace(/^(\s{0,3})([-*_=])/, '$1\\$2');
      }
      if (/^\s{0,3}(?:`{3,}|~{3,})/.test(line)) {
        return line.replace(/^(\s{0,3})([`~])/, '$1\\$2');
      }
      return line;
    })
    .join('\n');
}

/**
 * Wraps multi-line source excerpts in safe Markdown blockquotes so embedded headings/HTML cannot break document structure.
 */
export function formatMarkdownBlockquote(text: string): string {
  const safe = text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return safe
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
}

export interface MemoryEditValidationResult {
  ok: boolean;
  error?: string;
}

/**
 * Mirrors V1.3 frozen src/domain/memory.ts body & [Sn] source marker validation:
 * - Non-blank body
 * - Must not start with YAML frontmatter ("---")
 * - Every [S<digits>] must be canonical 1-based integer within [1, sourceRefCount] (rejects [S0], [S01], out-of-range)
 */
export function validateMemoryEditContent(
  body: string,
  sourceRefCount: number,
): MemoryEditValidationResult {
  if (body.trim().length === 0) {
    return { ok: false, error: '记忆正文不能为空，请填写有来源依据的内容。' };
  }
  if (body.trimStart().startsWith('---')) {
    return { ok: false, error: '记忆正文不能以“---”开头，请勿包含文档头元数据块。' };
  }
  for (const match of body.matchAll(/\[S(\d+)\]/g)) {
    const raw = match[1]!;
    const idx = Number(raw);
    if (!Number.isSafeInteger(idx) || idx < 1 || idx > sourceRefCount || String(idx) !== raw) {
      return {
        ok: false,
        error:
          String(idx) !== raw
            ? `来源标记 [S${raw}] 格式不规范，须使用无前导零的标准格式（如 [S${Math.max(1, idx)}]）。`
            : `来源标记 [S${raw}] 超出当前版本来源范围（有效范围：1–${sourceRefCount}），请核对后再保存。`,
      };
    }
  }
  return { ok: true };
}

/**
 * Formats business time strictly by V1.3 memory category semantics.
 * Never fabricates "长期有效" when temporal metadata is missing.
 */
export function formatMemoryBusinessTime(snap: MemorySnapshotView): { label: string; value: string } {
  switch (snap.memory_category) {
    case 'company_profile': {
      if (snap.effective_from && snap.effective_to) {
        return { label: '生效时间区间', value: `${snap.effective_from} 至 ${snap.effective_to}` };
      }
      if (snap.effective_from) {
        return { label: '生效时间区间', value: `${snap.effective_from} 起生效` };
      }
      if (snap.effective_to) {
        return { label: '生效时间区间', value: `截至 ${snap.effective_to}` };
      }
      if (snap.report_periods.length > 0) {
        return { label: '关联报告期', value: snap.report_periods.join(' / ') };
      }
      return { label: '生效时间区间', value: '时间未注明' };
    }
    case 'financial_characteristics':
      return {
        label: '报告期',
        value: snap.report_periods.length > 0 ? snap.report_periods.join(' / ') : '时间未注明',
      };
    case 'major_event':
      return {
        label: '事件发生时间',
        value: snap.event_time ?? '时间未注明',
      };
    case 'tracking_issue': {
      const parts: string[] = [];
      if (snap.status_as_of) parts.push(`截至 ${snap.status_as_of}`);
      if (snap.report_periods.length > 0) parts.push(`报告期 ${snap.report_periods.join('/')}`);
      return {
        label: '状态观察时间',
        value: parts.length > 0 ? parts.join(' · ') : '时间未注明',
      };
    }
    case 'review_record':
      return {
        label: '审查工作时间',
        value: snap.work_time ?? '时间未注明',
      };
  }
}
