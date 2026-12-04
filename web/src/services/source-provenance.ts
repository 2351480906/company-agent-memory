/**
 * Pure, zero-demo source anchor resolution and structured provenance classification helpers.
 * Safe for import in both production read-only builds and demo showcase builds without pulling
 * DemoMemoryClient or demo-data.ts into the module dependency graph.
 */

import type {
  ResolvedAnchor,
  SourceDataOrigin,
  SourceDocumentView,
} from './memory-client.js';

/** Pure helper to resolve an anchor strictly within already as_of-filtered sources. */
export function resolveAnchorFromSources(
  sources: readonly SourceDocumentView[],
  anchor: string,
): ResolvedAnchor | undefined {
  for (const source of sources) {
    const segment = source.segments.find((item) => item.anchor === anchor);
    if (segment) return { source, segment };
  }
  return undefined;
}

/**
 * Classifies source provenance strictly from structured `data_origin` and `synthetic` metadata.
 * Free-text `synthetic_note` can NEVER override a synthetic or unknown classification to appear real.
 *
 * For legacy sources without structured fields (built-in demo-data.ts or trusted backend HTTP responses):
 * - Non-empty `synthetic_note` is treated strictly as `'synthetic'`.
 * - Empty `synthetic_note` is only treated as `'real_disclosure'` when no external bundle flagged `'unknown'`.
 */
export function classifySourceProvenance(
  source: Pick<SourceDocumentView, 'data_origin' | 'synthetic' | 'synthetic_note'>,
): SourceDataOrigin {
  if (source.synthetic === true || source.data_origin === 'synthetic') {
    return 'synthetic';
  }
  if (source.data_origin === 'real_disclosure' && source.synthetic === false) {
    return 'real_disclosure';
  }
  if (source.data_origin === 'unknown') {
    return 'unknown';
  }
  if (source.data_origin !== undefined || source.synthetic !== undefined) {
    return 'unknown';
  }
  // Structured fields omitted (built-in demo-data.ts or trusted HTTP backend)
  if (typeof source.synthetic_note === 'string' && source.synthetic_note.trim().length > 0) {
    return 'synthetic';
  }
  return 'real_disclosure';
}

/**
 * Deterministic display prefix for source titles across provenance views, drawers, and exports.
 * - Synthetic/demo sources ALWAYS display `【虚构材料】` regardless of free-text notes.
 * - External sources without explicit structured real-disclosure provenance display `【来源待核验】`.
 * - Only structurally declared real disclosures (or trusted backend docs with empty synthetic_note) return `''`.
 */
export function getSourceProvenancePrefix(
  source: Pick<SourceDocumentView, 'data_origin' | 'synthetic' | 'synthetic_note'>,
): '【虚构材料】' | '【来源待核验】' | '' {
  const origin = classifySourceProvenance(source);
  if (origin === 'synthetic') return '【虚构材料】';
  if (origin === 'unknown') return '【来源待核验】';
  return '';
}
