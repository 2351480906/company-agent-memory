import { useEffect, useState } from 'react';
import type { AutoMemoryCaptureView, LiveMemoryTraceView } from '../services/chat-types.js';
import { TOPIC_MAP, VERIFICATION_LABELS } from '../services/taxonomy.js';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from './Icons.js';

export function TurnMemoryTraceCard({
  trace,
  defaultExpanded,
  onQuickVerifyCapture,
  onOpenCompanyMemory,
  onOpenEvent,
}: {
  trace: LiveMemoryTraceView;
  defaultExpanded: boolean;
  onQuickVerifyCapture: (capture: AutoMemoryCaptureView) => void;
  onOpenCompanyMemory: (companyId: string, memoryId: string) => void;
  onOpenEvent: (eventId: string) => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    setExpanded(defaultExpanded);
  }, [defaultExpanded]);

  const isMultiCompany = new Set(trace.recalled_items.map((i) => i.company_id)).size > 1;
  const primaryCapture = trace.captures[0];

  const collapsedSummary = primaryCapture
    ? `${primaryCapture.action === 'ADD' ? '新增' : '更新'} ${
        TOPIC_MAP[primaryCapture.topic_key]?.label ?? primaryCapture.topic_key
      } ${primaryCapture.from_version ? `v${primaryCapture.from_version}→v${primaryCapture.to_version}` : 'v1'}`
    : trace.recalled_items.length > 0
      ? `召回 ${trace.recalled_items.length} 条 · 无更新`
      : '信息缺口 · 无更新';

  if (!defaultExpanded && !expanded) {
    return (
      <button
        type="button"
        className="turn-collapsed-row"
        onClick={() => setExpanded(true)}
      >
        <div className="turn-collapsed-left">
          <span className="turn-num-badge">第 {trace.turn_number} 轮</span>
          <span className="turn-collapsed-summary">{collapsedSummary}</span>
        </div>
        <span className="turn-collapsed-chev" aria-hidden="true">
          <ChevronDownIcon size={13} />
        </span>
      </button>
    );
  }

  return (
    <section
      className={`panel-card live-trace-card ${defaultExpanded ? 'is-latest' : 'is-history'}`}
      aria-label={defaultExpanded ? '实时记忆动态' : `第 ${trace.turn_number} 轮记忆动态`}
      aria-live={defaultExpanded ? 'polite' : undefined}
    >
      <div className="live-trace-head">
        <div className="inline-icon-label">
          <span className="turn-num-badge">第 {trace.turn_number} 轮</span>
          <span className="live-trace-query" title={trace.user_query}>
            {trace.user_query}
          </span>
        </div>

        <div className="inline-icon-label">
          <span
            className={`pipeline-stage-pill stage-${trace.stage} decision-${trace.decision.toLowerCase()}`}
          >
            {trace.stage === 'recalling'
              ? '召回记忆中'
              : trace.stage === 'updating'
                ? '评估更新中'
                : trace.decision === 'SKIP'
                  ? '无更新 · SKIP'
                  : `已更新 · ${trace.decision}`}
          </span>
          {!defaultExpanded && (
            <button
              type="button"
              className="icon-dismiss-btn"
              aria-label="收起历史轮次"
              onClick={() => setExpanded(false)}
            >
              <ChevronUpIcon size={13} />
            </button>
          )}
        </div>
      </div>

      {/* PHASE 1: Concrete Recalled Memories */}
      <div className="trace-phase">
        <div className="trace-phase-head">
          <span
            className={`trace-phase-icon ${trace.stage === 'recalling' ? 'is-active' : 'is-done'}`}
            aria-hidden="true"
          >
            {trace.stage === 'recalling' ? (
              <span className="pipeline-pulse-dot" />
            ) : (
              <CheckIcon size={10} />
            )}
          </span>
          <span className="trace-phase-label">
            {trace.stage === 'recalling'
              ? '正在提取本轮相关记忆'
              : trace.recalled_items.length > 0
                ? `本轮召回记忆（${trace.recalled_items.length} 条）`
                : '本轮召回结果'}
          </span>
        </div>

        {trace.recalled_items.length > 0 ? (
          <div className="live-recalled-list">
            {trace.recalled_items.map((item, idx) => (
              <button
                type="button"
                key={`${trace.turn_id}-${item.company_id}-${item.memory_id}`}
                className={`live-recalled-item ${
                  item.lifecycle_status === 'invalidated'
                    ? 'is-invalidated'
                    : item.verification_status === 'disputed'
                      ? 'is-disputed'
                      : item.is_active_risk
                        ? 'is-risk'
                        : ''
                }`}
                style={{ animationDelay: `${idx * 75}ms` }}
                onClick={() => onOpenCompanyMemory(item.company_id, item.memory_id)}
              >
                <div className="live-recalled-top">
                  <span className="live-recalled-topic">
                    {isMultiCompany ? `${item.company_name} · ` : ''}
                    {item.topic_label}
                  </span>
                  <span className="inline-icon-label">
                    {item.lifecycle_status === 'invalidated' && (
                      <span className="status-badge tone-invalidated">已失效</span>
                    )}
                    {item.verification_status === 'disputed' && (
                      <span className="status-badge tone-disputed">争议</span>
                    )}
                    {item.is_active_risk && <span className="status-badge tone-risk">风险</span>}
                    {item.verification_status === 'pending' && (
                      <span className="status-badge tone-pending">待复核</span>
                    )}
                    <span className="live-recalled-ver">v{item.version}</span>
                  </span>
                </div>
                <p className="live-recalled-impression">{item.impression}</p>
              </button>
            ))}
          </div>
        ) : (
          <div className="trace-gap-note">当前记忆库未命中匹配主题（保持信息缺口边界）</div>
        )}
      </div>

      {/* PHASE 2: Post-Turn Memory Extraction & Inline Diff */}
      <div className="trace-phase">
        <div className="trace-phase-head">
          <span
            className={`trace-phase-icon ${
              trace.stage === 'recalling'
                ? 'is-pending'
                : trace.stage === 'updating'
                  ? 'is-active'
                  : 'is-done'
            }`}
            aria-hidden="true"
          >
            {trace.stage === 'done' ? (
              <CheckIcon size={10} />
            ) : trace.stage === 'updating' ? (
              <span className="pipeline-pulse-dot" />
            ) : (
              <span className="pipeline-idle-dot" />
            )}
          </span>
          <span className="trace-phase-label">
            {trace.stage === 'recalling'
              ? '轮末更新待评估'
              : trace.stage === 'updating'
                ? '正在提取候选并评估记忆更新…'
                : trace.captures.length > 0
                  ? '本轮记忆更新明细'
                  : '轮末更新判定'}
          </span>
        </div>

        {trace.stage === 'updating' && primaryCapture && (
          <div className="trace-extracting-preview">
            已提取新增信息：「{primaryCapture.extracted_delta}」
          </div>
        )}

        {trace.stage === 'done' && trace.captures.length > 0 && (
          <div className="inline-diff-stack">
            {trace.captures.map((cap) => {
              const topicLabel = TOPIC_MAP[cap.topic_key]?.label ?? cap.topic_key;
              return (
                <div key={cap.event_id} className="inline-diff-card">
                  <div className="inline-diff-head">
                    <span className="inline-icon-label">
                      <span className="diff-op-badge">
                        {cap.action === 'ADD' ? '新增 · ADD' : '更新 · UPDATE'}
                      </span>
                      <b>{topicLabel}</b>
                    </span>
                    <span className="diff-version-tag">
                      {cap.memory_id}{' '}
                      {cap.from_version ? `v${cap.from_version}→v${cap.to_version}` : `v${cap.to_version}`}
                    </span>
                  </div>

                  <div className="inline-diff-lines">
                    {cap.before_impression && (
                      <div className="diff-line is-removed">
                        <span className="diff-sign" aria-label="原印象">
                          −
                        </span>
                        <span>{cap.before_impression}</span>
                      </div>
                    )}
                    <div className="diff-line is-added">
                      <span className="diff-sign" aria-label="本轮新增提取">
                        +
                      </span>
                      <span>{cap.extracted_delta}</span>
                    </div>
                  </div>

                  <div className="inline-diff-status">
                    <span>
                      核验状态：
                      {cap.before_verification
                        ? `${VERIFICATION_LABELS[cap.before_verification]} → `
                        : ''}
                      <b>{VERIFICATION_LABELS[cap.after_verification]}</b>
                    </span>
                  </div>

                  <div className="inline-diff-actions">
                    {cap.confirmed_verified ? (
                      <span className="diff-verified-tag">
                        <CheckIcon size={11} />
                        <span>已人工核实</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="primary-button is-compact-btn"
                        onClick={() => onQuickVerifyCapture(cap)}
                      >
                        <CheckIcon size={12} />
                        <span>确认核实</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="outline-button is-compact-btn"
                      onClick={() => onOpenCompanyMemory(cap.company_id, cap.memory_id)}
                    >
                      修订
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onOpenEvent(cap.event_id)}
                    >
                      <span>查看演进</span>
                      <ChevronRightIcon size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {trace.stage === 'done' && trace.captures.length === 0 && (
          <div className="trace-skip-row">
            <span>本轮无新增记忆变更（SKIP）</span>
            {trace.event_id && (
              <button
                type="button"
                className="link-button"
                onClick={() => onOpenEvent(trace.event_id!)}
              >
                <span>查看演进对比</span>
                <ChevronRightIcon size={12} />
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
