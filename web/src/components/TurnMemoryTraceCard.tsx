import { useEffect, useState } from 'react';
import type { AutoMemoryCaptureView, LiveMemoryTraceView } from '../services/chat-types.js';
import {
  EVENT_ACTION_LABELS,
  EVENT_SUBTYPE_LABELS,
  TOPIC_MAP,
  type EventAction,
} from '../services/taxonomy.js';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from './Icons.js';

function shortActionVerb(action: EventAction): string {
  switch (action) {
    case 'ADD':
      return '新增';
    case 'UPDATE':
      return '更新';
    case 'FLAG_DISPUTE':
      return '标记争议';
    case 'INVALIDATE':
      return '标记失效';
  }
}

function decisionPillText(trace: LiveMemoryTraceView): string {
  if (trace.stage === 'recalling') return '召回记忆中';
  if (trace.stage === 'updating') return '评估更新中';
  if (trace.stage === 'cancelled') return '已取消';
  if (trace.stage === 'error') return '执行异常';
  if (trace.answer_kind === 'company_synthesis' && trace.decision === 'SKIP') return '综合复盘 · 无更新';
  switch (trace.decision) {
    case 'SKIP':
      return '本轮无更新';
    case 'ADD':
      return '已新增';
    case 'UPDATE':
      return '已更新';
    case 'FLAG_DISPUTE':
      return '标记争议';
    case 'INVALIDATE':
      return '标记失效';
    default:
      return '待判定';
  }
}

function actionBadgeTone(action: EventAction): string {
  switch (action) {
    case 'ADD':
      return 'tone-add';
    case 'UPDATE':
      return 'tone-update';
    case 'FLAG_DISPUTE':
      return 'tone-dispute';
    case 'INVALIDATE':
      return 'tone-invalidate';
  }
}

export function TurnMemoryTraceCard({
  trace,
  defaultExpanded,
  onOpenCompanyMemory,
  onOpenEvent,
}: {
  trace: LiveMemoryTraceView;
  defaultExpanded: boolean;
  onQuickVerifyCapture?: (capture: AutoMemoryCaptureView, reviewNote: string) => Promise<string | null> | void;
  onOpenCompanyMemory: (companyId: string, memoryId: string) => void;
  onOpenEvent: (eventId: string) => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [expandedDiffIds, setExpandedDiffIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setExpanded(defaultExpanded);
  }, [defaultExpanded]);

  const isMultiCompany = new Set(trace.recalled_items.map((i) => i.company_id)).size > 1;
  const primaryCapture = trace.captures[0];

  const collapsedSummary =
    trace.stage === 'error'
      ? '检索/执行异常'
      : trace.stage === 'cancelled'
        ? '已取消'
        : primaryCapture
          ? `${shortActionVerb(primaryCapture.action)} ${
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
      className={`panel-card live-trace-card is-slim-trace ${defaultExpanded ? 'is-latest' : 'is-history'}`}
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
            {decisionPillText(trace)}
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

      {/* PHASE 1: Compact 1-Line Recalled Memory Chips */}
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
              ? '正在召回相关长期记忆'
              : trace.recalled_items.length > 0
                ? `本轮召回（${trace.recalled_items.length} 条）`
                : '本轮召回结果'}
          </span>
        </div>

        {trace.recalled_items.length > 0 ? (
          <div className="live-recalled-list">
            {trace.recalled_items.map((item, idx) => (
              <button
                type="button"
                key={`${trace.turn_id}-${item.company_id}-${item.memory_id}`}
                className={`live-recalled-item is-compact-row ${
                  item.lifecycle_status === 'invalidated'
                    ? 'is-invalidated'
                    : item.verification_status === 'disputed'
                      ? 'is-disputed'
                      : item.is_active_risk
                        ? 'is-risk'
                        : ''
                }`}
                style={{ animationDelay: `${idx * 60}ms` }}
                title={item.impression}
                onClick={() => onOpenCompanyMemory(item.company_id, item.memory_id)}
              >
                <span className="live-recalled-topic">
                  {isMultiCompany ? `${item.company_name} · ` : ''}
                  {item.topic_label}
                </span>
                <span className="live-recalled-summary-inline">{item.impression}</span>
                <span className="inline-icon-label" style={{ flexShrink: 0 }}>
                  {item.lifecycle_status === 'invalidated' && (
                    <span className="status-badge tone-invalidated">已失效</span>
                  )}
                  {item.verification_status === 'disputed' && (
                    <span className="status-badge tone-disputed">争议</span>
                  )}
                  {item.is_active_risk && <span className="status-badge tone-risk">风险</span>}
                  <span className="live-recalled-ver">v{item.version}</span>
                </span>
              </button>
            ))}
          </div>
        ) : trace.stage === 'error' ? (
          <div className="trace-gap-note" role="alert">
            {trace.error_message ?? '检索或执行返回异常，未将其归类为信息缺口。'}
          </div>
        ) : trace.stage === 'done' ? (
          <div className="trace-gap-note">暂无匹配记忆（信息缺口）</div>
        ) : null}
        {trace.partial_warnings && trace.partial_warnings.length > 0 && (
          <div className="edit-warning" role="status">
            {trace.partial_warnings.join('；')}
          </div>
        )}
      </div>

      {/* PHASE 2: Compact Extraction & Update Summary (Expandable for Full -/+ Diff, No Approval Gate) */}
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
              ? '等待提取与更新判定'
              : trace.stage === 'updating'
                ? '正在提取候选并评估更新…'
                : trace.stage === 'error'
                  ? '本轮更新中止'
                  : trace.stage === 'cancelled'
                    ? '本轮更新已取消'
                    : trace.captures.length > 0
                      ? `本轮提取与更新概况（${trace.captures.length} 项）`
                      : '轮末更新判定'}
          </span>
        </div>

        {trace.stage === 'updating' && primaryCapture && (
          <div className="trace-extracting-preview">
            提取候选：「{primaryCapture.extracted_delta}」
          </div>
        )}

        {trace.stage === 'done' && trace.captures.length > 0 && (
          <div className="inline-diff-stack">
            {trace.captures.map((cap) => {
              const topicLabel = TOPIC_MAP[cap.topic_key]?.label ?? cap.topic_key;
              const isDispute = cap.action === 'FLAG_DISPUTE';
              const isInvalidate = cap.action === 'INVALIDATE';
              const isDiffOpen = isDispute || isInvalidate || Boolean(expandedDiffIds[cap.event_id]);

              return (
                <div
                  key={cap.event_id}
                  className={`inline-diff-card is-compact-diff ${isDispute ? 'is-dispute' : isInvalidate ? 'is-invalidate' : ''}`}
                >
                  <div className="inline-diff-head">
                    <span className="inline-icon-label">
                      <span className={`diff-op-badge ${actionBadgeTone(cap.action)}`}>
                        {EVENT_ACTION_LABELS[cap.action]} · {EVENT_SUBTYPE_LABELS[cap.subtype]}
                      </span>
                      <b>{topicLabel}</b>
                    </span>
                    <span className="diff-version-tag">
                      {cap.memory_id}{' '}
                      {cap.from_version ? `v${cap.from_version}→v${cap.to_version}` : `v${cap.to_version}`}
                    </span>
                  </div>

                  {/* Concise 1-line summary by default; click to reveal full before/after diff */}
                  {!isDiffOpen ? (
                    <div className="trace-compact-delta" title={cap.extracted_delta}>
                      <span className="diff-sign" aria-label="本轮新增提取">
                        {isDispute ? '争' : isInvalidate ? '失' : '+'}
                      </span>
                      <span className="trace-compact-delta-text">
                        {isInvalidate ? (cap.invalidation_reason ?? cap.extracted_delta) : cap.extracted_delta}
                      </span>
                    </div>
                  ) : isDispute ? (
                    <div className="inline-dispute-box">
                      <div className="inline-dispute-note">
                        检测到多源事实分歧，已保留双方口径与来源并置为「存在争议」：
                      </div>
                      {cap.dispute_sides && cap.dispute_sides.length > 0 ? (
                        <div className="inline-dispute-sides">
                          {cap.dispute_sides.map((side) => (
                            <div key={side.label} className="inline-dispute-side">
                              <b>{side.label}</b>
                              <span>{side.stance}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="inline-diff-lines">
                          {cap.before_impression && (
                            <div className="diff-line is-removed">
                              <span className="diff-sign" aria-label="原有口径">
                                原
                              </span>
                              <span>{cap.before_impression}</span>
                            </div>
                          )}
                          <div className="diff-line is-dispute">
                            <span className="diff-sign" aria-label="冲突观点">
                              争
                            </span>
                            <span>{cap.extracted_delta}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : isInvalidate ? (
                    <div className="inline-invalidate-box">
                      <div className="inline-invalidate-reason">
                        <b>失效原因与依据：</b>
                        <span>{cap.invalidation_reason ?? cap.extracted_delta}</span>
                      </div>
                      <div className="inline-invalidate-meta">
                        已标记为「已失效」，不再进入当前有效画像；
                        {cap.from_version ? `历史版本 v${cap.from_version} 已完整保留可回溯。` : '历史快照完整保留。'}
                      </div>
                    </div>
                  ) : (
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
                  )}

                  <div className="inline-diff-actions">
                    {!isDispute && !isInvalidate && (
                      <button
                        type="button"
                        className="outline-button is-compact-btn"
                        aria-expanded={isDiffOpen}
                        onClick={() =>
                          setExpandedDiffIds((prev) => ({
                            ...prev,
                            [cap.event_id]: !prev[cap.event_id],
                          }))
                        }
                      >
                        <span>{isDiffOpen ? '收起明细' : '展开对照'}</span>
                      </button>
                    )}
                    {!isInvalidate && (
                      <button
                        type="button"
                        className="outline-button is-compact-btn"
                        onClick={() => onOpenCompanyMemory(cap.company_id, cap.memory_id)}
                      >
                        {isDispute ? '核查详情' : '查看详情'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onOpenEvent(cap.event_id)}
                    >
                      <span>演进对比</span>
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
            <span>本轮无新增记忆变更</span>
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
