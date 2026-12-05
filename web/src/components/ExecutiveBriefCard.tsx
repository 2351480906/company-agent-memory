import { useMemo, useState } from 'react';
import type {
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  SynthesisCitationRef,
} from '../services/memory-client.js';
import { TOPIC_MAP, VERIFICATION_LABELS } from '../services/taxonomy.js';
import {
  buildExecutiveBriefModel,
  buildKeyMilestoneTracks,
  type BriefBulletItem,
} from '../services/viz-metrics.js';
import { ChevronDownIcon, ChevronUpIcon, SynthesisIcon } from './Icons.js';
import { renderHighlightedSynthesisText } from './InlineSynthesisBlock.js';
import { KeyMilestoneTrackView } from './viz/KeyMilestoneTrack.js';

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

function bulletStatusClass(tone: BriefBulletItem['statusTone']): string {
  switch (tone) {
    case 'verified':
      return 'tone-verified';
    case 'disputed':
      return 'tone-disputed';
    case 'risk':
      return 'tone-risk';
    case 'tracking':
      return 'tone-tracking';
    case 'pending':
      return 'tone-pending';
    default:
      return 'tone-unverified';
  }
}

/**
 * Calm, reference-style One-Page Executive Brief for Level 2 primary view:
 *   - Formal Profile Brief (<article aria-label="企业核心简报">):
 *     Company Heading + Recent Focus, Overall Posture, verified-only Highlights,
 *     Primary Risks & Attention (with explicit textual status badges), Follow-up & Milestone Track.
 *   - Separate Derived 6th-Category Synthesis Strip (<section aria-label="第六类综合观察">):
 *     Explicitly separated from formal profile memories with non-memory disclaimer & citation drawer.
 */
export function ExecutiveBriefCard({
  profile,
  synthesis,
  synthesisPending = false,
  events,
  asOf,
  onOpenMemory,
  onOpenMemoryVersion,
  onGenerateSynthesis,
}: {
  profile: CompanyProfileView;
  synthesis: CompanySynthesisView | null;
  synthesisPending?: boolean;
  events: readonly MemoryEventView[];
  asOf: string | null;
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void;
  onOpenMemoryVersion: (memoryId: string, version: number) => void;
  onGenerateSynthesis?: (() => void) | undefined;
}) {
  const [citationsOpen, setCitationsOpen] = useState(false);

  const brief = useMemo(
    () => buildExecutiveBriefModel(profile, synthesis),
    [profile, synthesis],
  );
  const milestoneTracks = useMemo(
    () => buildKeyMilestoneTracks(profile, events, asOf),
    [profile, events, asOf],
  );

  const uniqueCautions = useMemo(
    () =>
      synthesis
        ? Array.from(
            new Map(
              synthesis.caution_memories.map((ref) => [`${ref.memory_id}@v${ref.version}`, ref]),
            ).values(),
          )
        : [],
    [synthesis],
  );

  return (
    <article className="exec-brief-card" aria-label="企业核心简报">
      {/* Top Identity & Recent Focus */}
      <header className="exec-brief-head">
        <div className="exec-brief-title-row">
          <div className="exec-brief-company-line">
            <span className="exec-brief-code">{brief.companyCode}</span>
            <span className="exec-brief-sep" aria-hidden="true">·</span>
            <span className="exec-brief-name">{brief.companyName}</span>
            <span
              className="exec-brief-kind-pill"
              title="基于前五类正式记忆提炼的一页研判速览，区别于下方第六类综合观察"
            >
              记忆速览
            </span>
          </div>

          {!synthesis && onGenerateSynthesis && (
            <div className="exec-brief-head-right">
              <button
                type="button"
                className="outline-button exec-brief-gen-btn"
                disabled={synthesisPending}
                onClick={onGenerateSynthesis}
              >
                {synthesisPending ? '生成中…' : '按需生成综合观察'}
              </button>
            </div>
          )}
        </div>

        <div className="exec-brief-focus-row">
          <span className="exec-brief-focus-label">近期重点关注</span>
          <strong className="exec-brief-focus-value">{brief.recentFocus}</strong>
        </div>
      </header>

      {/* Overall Posture */}
      <section className="exec-brief-section">
        <h3 className="exec-brief-sec-title">整体态势</h3>
        <p className="exec-brief-posture">{brief.overallPosture}</p>
      </section>

      {/* 2-Column Verified Highlights vs Risks & Attention */}
      {(brief.highlights.length > 0 || brief.risksAndConcerns.length > 0) && (
        <div className="exec-brief-two-col">
          <section className="exec-brief-col">
            <h3 className="exec-brief-sec-title">核心亮点</h3>
            {brief.highlights.length > 0 ? (
              <ul className="exec-brief-bullets">
                {brief.highlights.map((item) => (
                  <li key={`hi-${item.memoryId}`} className="exec-brief-bullet-item">
                    <span className="exec-bullet-dot is-positive" aria-hidden="true" />
                    <span className="exec-bullet-copy">
                      <span>{item.text}</span>
                      <button
                        type="button"
                        className="exec-bullet-ref"
                        title={`查看「${item.topicLabel}」v${item.version} 详情与原文（${item.statusLabel}）`}
                        onClick={() => onOpenMemory(item.record, 0)}
                      >
                        {item.topicLabel}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="exec-brief-muted">当前时点尚无已核实亮点条目。</p>
            )}
          </section>

          <section className="exec-brief-col is-risk-col">
            <h3 className="exec-brief-sec-title">主要风险与关注</h3>
            {brief.risksAndConcerns.length > 0 ? (
              <ul className="exec-brief-bullets">
                {brief.risksAndConcerns.map((item) => (
                  <li key={`rk-${item.memoryId}`} className="exec-brief-bullet-item">
                    <span className={`exec-bullet-dot is-${item.tone}`} aria-hidden="true" />
                    <span className="exec-bullet-copy">
                      <span
                        className={`status-badge exec-bullet-status ${bulletStatusClass(item.statusTone)}`}
                      >
                        {item.statusLabel}
                      </span>
                      <span>{item.text}</span>
                      <button
                        type="button"
                        className={`exec-bullet-ref is-${item.tone}`}
                        title={`查看「${item.topicLabel}」v${item.version} 详情与原文（${item.statusLabel}）`}
                        onClick={() => onOpenMemory(item.record, 0)}
                      >
                        {item.topicLabel}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="exec-brief-muted">当前时点暂未检出活跃风险或争议条目。</p>
            )}
          </section>
        </div>
      )}

      {/* Follow-up + Embedded Key Milestone Stage Track */}
      <section className="exec-brief-section">
        <div className="exec-brief-sec-head">
          <h3 className="exec-brief-sec-title">后续跟踪</h3>
          {brief.followupOrigin === 'company_synthesis' && (
            <span
              className="status-badge tone-synth"
              title="当前无已归档持续跟踪记忆，以下内容来自第六类综合观察生成的 AI 建议，不构成正式记忆。"
            >
              AI 建议 · 综合观察派生
            </span>
          )}
        </div>
        <p className="exec-brief-followup">{brief.followupText}</p>
        {milestoneTracks.length > 0 && (
          <KeyMilestoneTrackView
            tracks={milestoneTracks}
            onOpenMemoryVersion={onOpenMemoryVersion}
          />
        )}
      </section>

      {/* Explicitly Separated 6th-Category Derived Synthesis Section */}
      {synthesis && (
        <section className="exec-brief-synth-section" aria-label="第六类综合观察">
          <div className="exec-brief-synth-bar">
            <span className="inline-synth-tag" title={synthesis.disclaimer}>
              <SynthesisIcon size={12} />
              <span>综合观察</span>
            </span>
            {synthesis.company_theme && (
              <span className="inline-synth-theme">{synthesis.company_theme}</span>
            )}
            <p className="exec-brief-synth-stance">
              {renderHighlightedSynthesisText(synthesis.overall_stance, synthesis.highlight_terms)}
            </p>
            <button
              type="button"
              className="inline-synth-toggle"
              aria-expanded={citationsOpen}
              onClick={() => setCitationsOpen((v) => !v)}
            >
              <span>
                {citationsOpen
                  ? '收起依据'
                  : `引用依据 (${synthesis.source_memories.length} 条)`}
              </span>
              {citationsOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
            </button>
          </div>

          {citationsOpen && (
            <div className="inline-synth-drawer exec-brief-citations">
              <div className="inline-synth-note">
                基于以下引用记忆实时汇总生成（第六类派生观察，不直接写入正式记忆库）：
              </div>

              {uniqueCautions.length > 0 && (
                <div className="badge-row" role="alert">
                  <span className="inline-synth-caution-label">重点核验引用</span>
                  {uniqueCautions.map((ref) => (
                    <button
                      type="button"
                      key={`brief-caution-${ref.memory_id}@v${ref.version}`}
                      className={`memory-ref-chip ${citationChipTone(ref)}`}
                      onClick={() => onOpenMemoryVersion(ref.memory_id, ref.version)}
                    >
                      {citationLabel(ref)}（{VERIFICATION_LABELS[ref.verification_status]}）
                    </button>
                  ))}
                </div>
              )}

              <div className="inline-synth-dims-grid">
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
                              key={`brief-${dim.key}-${ref.memory_id}@v${ref.version}`}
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
            </div>
          )}
        </section>
      )}

      {/* Calm 1-Line Coverage Footer */}
      <footer className="exec-brief-foot">
        <span>资料覆盖至 {brief.cutoffLabel}</span>
        <span className="exec-foot-sep" aria-hidden="true">·</span>
        <span>
          沉淀 {brief.activeCount} 条有效记忆（已核实 {brief.verifiedCount}
          {brief.pendingCount > 0 ? ` · 待复核 ${brief.pendingCount}` : ''}
          {brief.unverifiedCount > 0 ? ` · 未核实 ${brief.unverifiedCount}` : ''}
          {brief.riskCount > 0 ? ` · 风险 ${brief.riskCount}` : ''}
          {brief.disputedCount > 0 ? ` · 争议 ${brief.disputedCount}` : ''}
          {brief.openTrackingCount > 0 ? ` · 跟踪 ${brief.openTrackingCount}` : ''}
          {brief.invalidatedCount > 0 ? ` · 已失效 ${brief.invalidatedCount}` : ''}）
        </span>
        <span className="exec-foot-sep" aria-hidden="true">·</span>
        <span>
          核心 P0 {brief.coreCovered}/{brief.coreTotal}
        </span>
      </footer>
    </article>
  );
}
