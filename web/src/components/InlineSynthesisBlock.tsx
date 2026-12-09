import { Fragment, useState, type ReactNode } from 'react';
import type {
  CompanySynthesisView,
  SynthesisCitationRef,
  SynthesisHighlightTerm,
} from '../services/memory-client.js';
import { TOPIC_MAP, VERIFICATION_LABELS } from '../services/taxonomy.js';
import { ChevronDownIcon, ChevronUpIcon, SynthesisIcon } from './Icons.js';

const LEGACY_INLINE_TOKEN_RE =
  /(「[^」]+」|【[^】]+】|[+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:%|亿元|万元|万|亿|倍|pct))/g;

const VERDICT_ALERT_RE = /(?:争议|退市|摘牌|终止|风险|分歧|待定性|待复核)/;

function toneClassForHighlight(tone: SynthesisHighlightTerm['tone']): string {
  switch (tone) {
    case 'positive':
      return 'synth-hl-positive';
    case 'risk':
      return 'synth-hl-risk';
    case 'tracking':
      return 'synth-hl-tracking';
    default:
      return 'synth-hl-neutral';
  }
}

export function renderHighlightedSynthesisText(
  text: string,
  highlightTerms?: readonly SynthesisHighlightTerm[],
) {
  if (highlightTerms && highlightTerms.length > 0) {
    // Deduplicate by exact text (first occurrence wins) and scan literal occurrences deterministically
    // without regex backtracking or XSS risk. Overlapping spans resolve by (earliest start, longest match).
    const deduped = new Map<string, SynthesisHighlightTerm['tone']>();
    for (const item of highlightTerms) {
      if (item.text.trim().length === 0) continue;
      if (!deduped.has(item.text)) {
        deduped.set(item.text, item.tone);
      }
    }

    const candidates: Array<{
      start: number;
      end: number;
      text: string;
      tone: SynthesisHighlightTerm['tone'];
    }> = [];
    for (const [termText, tone] of deduped.entries()) {
      let fromIndex = 0;
      while (fromIndex < text.length) {
        const idx = text.indexOf(termText, fromIndex);
        if (idx < 0) break;
        candidates.push({ start: idx, end: idx + termText.length, text: termText, tone });
        fromIndex = idx + 1;
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        if (a.start !== b.start) return a.start - b.start;
        return b.end - b.start - (a.end - a.start);
      });

      const selected: typeof candidates = [];
      let cursor = 0;
      for (const c of candidates) {
        if (c.start < cursor) continue;
        selected.push(c);
        cursor = c.end;
      }

      const nodes: ReactNode[] = [];
      let pos = 0;
      let keyIdx = 0;
      for (const seg of selected) {
        if (seg.start > pos) {
          nodes.push(<Fragment key={keyIdx++}>{text.slice(pos, seg.start)}</Fragment>);
        }
        nodes.push(
          <strong key={keyIdx++} className={toneClassForHighlight(seg.tone)}>
            {text.slice(seg.start, seg.end)}
          </strong>,
        );
        pos = seg.end;
      }
      if (pos < text.length) {
        nodes.push(<Fragment key={keyIdx++}>{text.slice(pos)}</Fragment>);
      }
      return nodes;
    }
  }

  const parts = text.split(LEGACY_INLINE_TOKEN_RE);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('「') && part.endsWith('」')) {
      const inner = part.slice(1, -1);
      const tone = VERDICT_ALERT_RE.test(inner) ? 'is-alert' : 'is-calm';
      return (
        <strong key={idx} className={`synth-hl-verdict ${tone}`}>
          {inner}
        </strong>
      );
    }
    if (part.startsWith('【') && part.endsWith('】')) {
      const inner = part.slice(1, -1);
      return (
        <strong key={idx} className="synth-hl-risk">
          {inner}
        </strong>
      );
    }
    if (/^[+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:%|亿元|万元|万|亿|倍|pct)$/.test(part)) {
      return (
        <strong key={idx} className="synth-hl-positive">
          {part}
        </strong>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function citationChipTone(ref: SynthesisCitationRef): string {
  if (ref.verification_status === 'disputed') return 'is-disputed';
  if (ref.risk_status === 'identified' || ref.risk_status === 'under_review') return 'is-risk';
  if (ref.verification_status === 'pending') return 'is-pending';
  if (ref.verification_status === 'unverified') return 'is-unverified';
  return '';
}

function citationLabel(ref: SynthesisCitationRef): string {
  const topic = TOPIC_MAP[ref.topic_key]?.label ?? ref.topic_key;
  return `${topic} · ${ref.memory_id}@v${ref.version}`;
}

/**
 * Inline 6th-category Company Synthesis block placed directly under the company title.
 * Preserves V1.3 non-memory boundary, distinct semantic citation tones, and actionable analyst takeaways.
 */
export function InlineSynthesisBlock({
  synthesis,
  compact = false,
  singleLine = false,
  onOpenMemoryVersion,
}: {
  synthesis: CompanySynthesisView;
  compact?: boolean;
  singleLine?: boolean;
  onOpenMemoryVersion: (memoryId: string, version: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [textExpanded, setTextExpanded] = useState(false);

  const uniqueCautions = Array.from(
    new Map(synthesis.caution_memories.map((ref) => [`${ref.memory_id}@v${ref.version}`, ref])).values(),
  );

  const showFullText = expanded || textExpanded;
  const isSingleLineCollapsed = singleLine && !showFullText;
  const isLongStance = synthesis.overall_stance.length > 52;

  return (
    <div
      className={`inline-synth ${compact ? 'is-compact' : ''} ${singleLine ? 'is-single-line' : ''} ${expanded ? 'is-expanded' : ''} ${showFullText ? 'is-text-expanded' : ''}`}
      aria-label="第六类综合观察"
    >
      {isSingleLineCollapsed ? (
        <div className="inline-synth-single-row">
          <span className="inline-synth-tag" title={synthesis.disclaimer}>
            <SynthesisIcon size={12} />
            <span>综合观察</span>
          </span>
          {synthesis.company_theme && (
            <span className="inline-synth-theme">{synthesis.company_theme}</span>
          )}
          <p className="inline-synth-text is-clamped-one" title={synthesis.overall_stance}>
            {renderHighlightedSynthesisText(synthesis.overall_stance, synthesis.highlight_terms)}
          </p>
          <div className="inline-synth-actions">
            <button
              type="button"
              className="inline-synth-toggle"
              aria-expanded={showFullText}
              onClick={() => setTextExpanded(true)}
            >
              <span>展开全文</span>
              <ChevronDownIcon size={12} />
            </button>
            <button
              type="button"
              className="inline-synth-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              <span>引用依据 ({synthesis.source_memories.length} 条)</span>
              <ChevronDownIcon size={13} />
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="inline-synth-meta">
            <div className="inline-synth-meta-left">
              <span className="inline-synth-tag" title={synthesis.disclaimer}>
                <SynthesisIcon size={12} />
                <span>综合观察</span>
              </span>
              {synthesis.company_theme && (
                <span className="inline-synth-theme">{synthesis.company_theme}</span>
              )}
            </div>
            <div className="inline-synth-actions">
              {(isLongStance || singleLine) && !expanded && !compact && (
                <button
                  type="button"
                  className="inline-synth-toggle"
                  aria-expanded={textExpanded}
                  onClick={() => setTextExpanded((v) => !v)}
                >
                  <span>{textExpanded ? '收起全文' : '展开全文'}</span>
                  {textExpanded ? <ChevronUpIcon size={12} /> : <ChevronDownIcon size={12} />}
                </button>
              )}
              <button
                type="button"
                className="inline-synth-toggle"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                <span>{expanded ? '收起依据' : `引用依据 (${synthesis.source_memories.length} 条)`}</span>
                {expanded ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
              </button>
            </div>
          </div>

          <p className={`inline-synth-text ${showFullText ? 'is-unclamped' : ''}`}>
            {renderHighlightedSynthesisText(synthesis.overall_stance, synthesis.highlight_terms)}
          </p>
        </>
      )}

      {expanded && (
        <div className="inline-synth-drawer">
          <div className="inline-synth-note">
            基于以下引用记忆实时汇总生成：
          </div>

          {uniqueCautions.length > 0 && (
            <div className="badge-row" role="alert">
              <span className="inline-synth-caution-label">重点核验引用</span>
              {uniqueCautions.map((ref) => (
                <button
                  type="button"
                  key={`syn-caution-${ref.memory_id}@v${ref.version}`}
                  className={`memory-ref-chip ${citationChipTone(ref)}`}
                  onClick={() => onOpenMemoryVersion(ref.memory_id, ref.version)}
                >
                  {citationLabel(ref)}（{VERIFICATION_LABELS[ref.verification_status]}）
                </button>
              ))}
            </div>
          )}

          <div className={compact ? 'inline-synth-dims-stack' : 'inline-synth-dims-grid'}>
            {synthesis.dimensions.map((dim) => {
              const uniqueDimRefs = Array.from(
                new Map(dim.citations.map((ref) => [`${ref.memory_id}@v${ref.version}`, ref])).values(),
              );
              return (
                <div key={dim.key} className="inline-synth-dim">
                  <b>{dim.title}</b>
                  <p>{dim.summary}</p>
                  {uniqueDimRefs.length > 0 && (
                    <div className="badge-row">
                      {uniqueDimRefs.map((ref) => (
                        <button
                          type="button"
                          key={`syn-${dim.key}-${ref.memory_id}@v${ref.version}`}
                          className={`memory-ref-chip ${citationChipTone(ref)}`}
                          onClick={() => onOpenMemoryVersion(ref.memory_id, ref.version)}
                        >
                          {citationLabel(ref)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {synthesis.followup_directions.length > 0 && (
            <div className="inline-synth-followups">
              <b>建议后续核查重点</b>
              <ul>
                {synthesis.followup_directions.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
