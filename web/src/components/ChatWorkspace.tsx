import { Fragment, useEffect, useRef, useState } from 'react';
import type { ChatSessionView } from '../services/chat-types.js';
import type { CompanyOverview, MemoryRecordView } from '../services/memory-client.js';
import { EVENT_ACTION_LABELS, isActiveRisk, TOPIC_MAP } from '../services/taxonomy.js';
import { getPreferredScrollBehavior } from '../services/viz-metrics.js';
import {
  AttachIcon,
  BseEmblemIcon,
  ChevronRightIcon,
  CloseIcon,
  MenuIcon,
  PanelRightIcon,
  SendIcon,
  SparkleIcon,
} from './Icons.js';

const HOME_SUGGESTIONS: readonly { label: string; prompt: string }[] = [
  {
    label: '对比旭阳新材与清禾毛利率与风险',
    prompt: '对比旭阳新材和清禾精密材料的毛利率与风险',
  },
  {
    label: '追问旭阳并购传闻状态',
    prompt: '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？',
  },
  {
    label: '补充旭阳 2026Q1 调研记录',
    prompt: '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点',
  },
];

function renderInlineStatusTags(line: string) {
  const parts = line.split(/(\[(?:已失效|争议|风险|待复核|已闭环·未证实)\])/g);
  return parts.map((part, idx) => {
    if (part === '[已失效]') {
      return (
        <span key={idx} className="inline-msg-tag tone-invalidated">
          {part}
        </span>
      );
    }
    if (part === '[争议]') {
      return (
        <span key={idx} className="inline-msg-tag tone-disputed">
          {part}
        </span>
      );
    }
    if (part === '[风险]') {
      return (
        <span key={idx} className="inline-msg-tag tone-risk">
          {part}
        </span>
      );
    }
    if (part === '[待复核]') {
      return (
        <span key={idx} className="inline-msg-tag tone-pending">
          {part}
        </span>
      );
    }
    if (part === '[已闭环·未证实]') {
      return (
        <span key={idx} className="inline-msg-tag tone-unverified">
          {part}
        </span>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function renderFormattedAssistantText(text: string) {
  const lines = text.split('\n');
  return lines.map((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return <div key={i} className="msg-spacer" />;
    }
    if (/^【.+】$/.test(trimmed)) {
      return (
        <div key={i} className="msg-company-heading">
          {trimmed}
        </div>
      );
    }
    if (trimmed.startsWith('注：') || trimmed.startsWith('核验提示：')) {
      return (
        <div key={i} className="msg-footnote">
          {trimmed}
        </div>
      );
    }
    return (
      <div key={i} className="msg-line">
        {renderInlineStatusTags(line)}
      </div>
    );
  });
}

export function ChatWorkspace({
  session,
  companies,
  panelOpen,
  isGenerating = false,
  pdfUploading,
  attachmentsSupported = true,
  readOnlyResearch = false,
  notice,
  onClearNotice,
  onOpenMobileNav,
  onTogglePanel,
  onSendMessage,
  onUploadFileFromChat,
  onCancelPdfUpload,
  onOpenMemoryRecord,
  onOpenMemoryVersion,
  onFocusCaptureEvent,
}: {
  session: ChatSessionView;
  companies: CompanyOverview[];
  panelOpen: boolean;
  isGenerating?: boolean;
  pdfUploading: boolean;
  attachmentsSupported?: boolean;
  readOnlyResearch?: boolean;
  notice: string;
  onClearNotice: () => void;
  onOpenMobileNav: () => void;
  onTogglePanel: () => void;
  onSendMessage: (text: string) => void;
  onUploadFileFromChat: (file: File) => Promise<void>;
  onCancelPdfUpload: () => void;
  onOpenMemoryRecord: (record: MemoryRecordView) => void;
  onOpenMemoryVersion: (companyId: string, memoryId: string, version: number) => void;
  onFocusCaptureEvent: (companyId: string, eventId: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const chatFileRef = useRef<HTMLInputElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView?.({ behavior: getPreferredScrollBehavior() });
  }, [session.messages.length, session.id]);

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || isGenerating) return;
    onSendMessage(trimmed);
    setDraft('');
  };

  const companyShortOf = (cid: string) => companies.find((c) => c.company_id === cid)?.short_name ?? cid;
  const boundCompanyId = session.mentioned_company_ids.length === 1 ? session.mentioned_company_ids[0] : null;

  const activeSuggestions = (() => {
    if (readOnlyResearch && companies.length === 0) return [];
    const isDefaultDemo = !readOnlyResearch && companies.some((c) => c.company_id === 'COMP-XUYANG');
    if (isDefaultDemo || companies.length === 0) return HOME_SUGGESTIONS;
    const first = companies[0]!;
    const second = companies[1];
    const items: Array<{ label: string; prompt: string }> = [];
    if (second) {
      items.push({
        label: `对比${first.short_name || first.name}与${second.short_name || second.name}核心财务与风险`,
        prompt: `对比${first.name}和${second.name}的财务表现与风险跟踪进展`,
      });
    } else {
      items.push({
        label: `查询${first.short_name || first.name}核心财务与风险`,
        prompt: `${first.name}的营收盈利与核心风险进展如何？`,
      });
    }
    const targetForHistory = companies[1] ?? first;
    items.push({
      label: `追问${targetForHistory.short_name || targetForHistory.name}历史争议或关键进展`,
      prompt: `${targetForHistory.name}历史上有哪些争议、纠错或重大事件进展？`,
    });
    const targetForSynth = companies[2] ?? first;
    items.push({
      label: `生成${targetForSynth.short_name || targetForSynth.name}综合观察`,
      prompt: `请生成${targetForSynth.name}的综合观察`,
    });
    return items;
  })();

  const renderInputBox = () => (
    <div className="chat-input-shell">
      <textarea
        className="chat-textarea"
        aria-label="向企业研审 Agent 提问或输入新调研信息"
        placeholder={readOnlyResearch
          ? boundCompanyId ? '继续提问；跨企业查询请新建对话并写明企业名称…' : '首次提问请写出企业目录中的一个企业名称…'
          : '输入企业问题，或直接补充调研信息（自动沉淀记忆）…'}
        rows={2}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submitDraft();
          }
        }}
      />
      <div className="chat-input-bar">
        {attachmentsSupported && <div className="chat-input-tools">
          <button
            type="button"
            className="attach-btn"
            disabled={pdfUploading}
            onClick={() => chatFileRef.current?.click()}
          >
            <AttachIcon size={14} />
            <span>{pdfUploading ? '解析中…' : '上传文档'}</span>
          </button>
          {pdfUploading && (
            <button type="button" className="link-button" onClick={onCancelPdfUpload}>
              取消上传
            </button>
          )}
          <input
            ref={chatFileRef}
            className="visually-hidden"
            type="file"
            accept=".pdf,.txt,.md"
            disabled={pdfUploading}
            aria-label="在对话中上传 PDF 或本地文本"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              await onUploadFileFromChat(file);
            }}
          />
        </div>}

        <button
          type="button"
          className="send-btn"
          aria-label="发送消息"
          disabled={!draft.trim() || isGenerating}
          onClick={submitDraft}
        >
          <SendIcon size={15} />
        </button>
      </div>
    </div>
  );

  const isEmpty = session.messages.length === 0 && !isGenerating;

  return (
    <main className="chat-main">
      <header className="chat-topbar">
        <div className="chat-topbar-left">
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label="打开导航菜单"
            onClick={onOpenMobileNav}
          >
            <MenuIcon size={16} />
          </button>
          <span className="chat-topbar-title">{isEmpty ? '' : session.title}</span>
        </div>

        <div className="chat-topbar-right">
          <button
            type="button"
            className={`panel-toggle-btn ${panelOpen ? 'is-open' : ''}`}
            aria-label={panelOpen ? '收起记忆面板' : '展开记忆面板'}
            onClick={onTogglePanel}
          >
            <PanelRightIcon size={14} />
            <span>{panelOpen ? '收起面板' : '企业记忆'}</span>
          </button>
        </div>
      </header>

      {readOnlyResearch && (
        <div className="action-notice" role="status">
          {boundCompanyId
            ? `当前对话企业：${companyShortOf(boundCompanyId)}。跨企业查询请点击“新建对话”，并在首问中写明企业名称。`
            : '当前对话尚未绑定企业。请在首问中写明企业目录中的一个企业名称；无匹配或多家歧义时不会发起查询。'}
        </div>
      )}

      {notice && (
        <div className="action-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="icon-dismiss-btn" aria-label="关闭提示" onClick={onClearNotice}>
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {isEmpty ? (
        <section className="welcome-minimal" aria-label="欢迎界面">
          <div className="welcome-emblem">
            <BseEmblemIcon size={22} />
          </div>
          <h1>今天想研审哪家企业？</h1>
          <div className="welcome-input-wrap">{renderInputBox()}</div>
          {!readOnlyResearch && (
            <div className="welcome-suggestions" aria-label="快捷示例提问">
              {activeSuggestions.map((item) => (
                <button
                  type="button"
                  key={item.label}
                  className="welcome-suggestion-pill"
                  disabled={isGenerating}
                  onClick={() => {
                    if (!isGenerating) onSendMessage(item.prompt);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          <div className="chat-body">
            <div className="message-thread" aria-label="对话消息记录">
              {session.messages.map((msg) => {
                const recalledCompanySet = new Set((msg.recalled_memories ?? []).map((r) => r.company_id));
                const isMultiCompany = recalledCompanySet.size > 1;
                const showRecalledChips =
                  msg.answer_kind !== 'memory_capture' &&
                  msg.recalled_memories &&
                  msg.recalled_memories.length > 0;

                return (
                  <article
                    key={msg.id}
                    className={`msg-row ${msg.role === 'user' ? 'is-user' : 'is-assistant'}`}
                  >
                    <div className="msg-avatar" aria-hidden="true">
                      {msg.role === 'user' ? '我' : <BseEmblemIcon size={15} />}
                    </div>
                    <div className="msg-content">
                      {msg.role === 'assistant' && msg.answer_kind === 'company_synthesis' && (
                        <span className="trace-badge is-synthesis" title="基于引用记忆按需生成，不直接写入正式记忆库">
                          综合观察
                        </span>
                      )}
                      {msg.role === 'assistant' && msg.answer_kind === 'memory_gap' && (
                        <span className="trace-badge is-fallback">长期记忆缺口</span>
                      )}
                      {msg.role === 'assistant' && msg.answer_kind === 'retrieval_error' && (
                        <span className="trace-badge is-error">检索服务异常（未归类为记忆缺口）</span>
                      )}
                      {msg.role === 'assistant' && msg.answer_kind === 'source_evidence' && (
                        <span className="trace-badge is-fallback" title="来自原始资料或用户研究记录，不是正式长期记忆">原始资料证据（非长期记忆）</span>
                      )}
                      {msg.role === 'assistant' && msg.result_status === 'NO_MATCH' && (
                        <span className="trace-badge is-fallback" role="status">未找到匹配内容</span>
                      )}
                      {msg.role === 'assistant' && msg.result_status === 'PARTIAL' && (
                        <span className="trace-badge is-fallback" role="status">部分结果</span>
                      )}
                      {msg.role === 'assistant' &&
                        msg.answer_kind !== 'retrieval_error' &&
                        msg.partial_warnings &&
                        msg.partial_warnings.length > 0 && (
                          <span className="trace-badge is-fallback" role="status">
                            部分结果 · 含异常提示
                          </span>
                        )}

                      <div className="msg-bubble">
                        {msg.role === 'assistant' ? renderFormattedAssistantText(msg.text) : msg.text}
                      </div>

                      {msg.role === 'assistant' && msg.citations && msg.citations.length > 0 && (
                        <div className="badge-row" aria-label="回答引用">
                          {msg.citations.map((citation) => (
                            <span className="memory-ref-chip" key={`${msg.id}-${citation.company_id}-${citation.citation_id}`} title={citation.excerpt}>
                              {companyShortOf(citation.company_id)} · {citation.citation_id} · {citation.source_kind === 'long_term_memory'
                                ? `长期记忆 ${citation.memory_id}@v${citation.version}`
                                : '原始资料证据'} · {citation.source_ref?.kind === 'document_chunk'
                                  ? `${citation.source_ref.document_id}/${citation.source_ref.chunk_id}`
                                  : citation.source_ref?.kind === 'context_message'
                                    ? `${citation.source_ref.context_id}/${citation.source_ref.message_id}`
                                    : citation.source_title}
                            </span>
                          ))}
                        </div>
                      )}

                      {msg.role === 'assistant' &&
                        msg.partial_warnings &&
                        msg.partial_warnings.length > 0 && (
                          <div className="edit-warning" role="status">
                            {msg.partial_warnings.join('；')}
                          </div>
                        )}

                      {msg.auto_captures && msg.auto_captures.length > 0 && (
                        <div className="capture-stack">
                          {msg.auto_captures.map((cap) => (
                            <button
                              type="button"
                              key={cap.event_id}
                              className="auto-capture-pill"
                              onClick={() => onFocusCaptureEvent(cap.company_id, cap.event_id)}
                            >
                              <span className="inline-icon-label">
                                <SparkleIcon size={13} />
                                <span>
                                  {EVENT_ACTION_LABELS[cap.action]} · {cap.company_name}（{cap.memory_id} v
                                  {cap.to_version}）
                                </span>
                              </span>
                              <span className="inline-icon-label">
                                <span>查看对比</span>
                                <ChevronRightIcon size={13} />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {showRecalledChips && (
                        <div className="badge-row">
                          {msg.recalled_memories!.map((rec) => {
                            const snap = rec.current;
                            const chipTone =
                              snap.lifecycle_status === 'invalidated'
                                ? 'is-invalidated'
                                : snap.verification_status === 'disputed'
                                  ? 'is-disputed'
                                  : isActiveRisk(snap.memory_type, snap.risk_status)
                                    ? 'is-risk'
                                    : snap.verification_status === 'pending'
                                      ? 'is-pending'
                                      : '';
                            const topicLabel = TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key;
                            const prefix = isMultiCompany ? `${companyShortOf(rec.company_id)} · ` : '';
                            return (
                              <button
                                type="button"
                                key={`${msg.id}-${rec.company_id}-${rec.memory_id}`}
                                className={`memory-ref-chip ${chipTone}`}
                                onClick={() => onOpenMemoryRecord(rec)}
                              >
                                {prefix}
                                {topicLabel} · {rec.memory_id}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {msg.synthesis_refs && msg.synthesis_refs.length > 0 && (
                        <div className="badge-row">
                          {msg.synthesis_refs.map((ref) => {
                            const chipTone =
                              ref.verification_status === 'disputed'
                                ? 'is-disputed'
                                : ref.risk_status === 'identified' || ref.risk_status === 'under_review'
                                  ? 'is-risk'
                                  : ref.verification_status === 'pending'
                                    ? 'is-pending'
                                    : '';
                            const topicLabel = TOPIC_MAP[ref.topic_key]?.label ?? ref.topic_key;
                            return (
                              <button
                                type="button"
                                key={`${msg.id}-syn-${ref.company_id}-${ref.memory_id}@v${ref.version}`}
                                className={`memory-ref-chip ${chipTone}`}
                                onClick={() => onOpenMemoryVersion(ref.company_id, ref.memory_id, ref.version)}
                              >
                                {topicLabel} · {ref.memory_id}@v{ref.version}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
              {isGenerating && (
                <article className="msg-row is-assistant" aria-live="polite">
                  <div className="msg-avatar" aria-hidden="true">
                    <BseEmblemIcon size={15} />
                  </div>
                  <div className="msg-content">
                    <div className="msg-thinking-pill">
                      <span className="pipeline-pulse-dot" aria-hidden="true" />
                      <span>正在检索企业长期记忆并组织回复…</span>
                    </div>
                  </div>
                </article>
              )}
              <div ref={threadEndRef} />
            </div>
          </div>

          <div className="chat-dock">{renderInputBox()}</div>
        </>
      )}
    </main>
  );
}
