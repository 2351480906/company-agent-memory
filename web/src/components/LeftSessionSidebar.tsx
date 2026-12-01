import type { ChatSessionView } from '../services/chat-types.js';
import type { CompanyOverview } from '../services/memory-client.js';
import { BseEmblemIcon, CloseIcon, PlusIcon, SynthesisIcon } from './Icons.js';

export function LeftSessionSidebar({
  workspaceMode,
  sessions,
  activeSessionId,
  companies,
  mobileOpen,
  onCloseMobile,
  onNewChat,
  onOpenLibrary,
  onSelectSession,
}: {
  workspaceMode: 'chat' | 'library';
  sessions: ChatSessionView[];
  activeSessionId: string;
  companies: CompanyOverview[];
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNewChat: () => void;
  onOpenLibrary: () => void;
  onSelectSession: (sessionId: string) => void;
}) {
  const companyNameOf = (id: string) => companies.find((c) => c.company_id === id)?.name ?? id;

  return (
    <>
      {mobileOpen && (
        <div
          className="mobile-nav-backdrop"
          aria-hidden="true"
          onClick={onCloseMobile}
        />
      )}
      <aside
        className={`left-sidebar ${mobileOpen ? 'is-mobile-open' : ''}`}
        aria-label="对话会话侧栏"
      >
        <div className="left-brand">
          <div className="left-brand-identity">
            <div className="brand-mark">
              <BseEmblemIcon size={16} />
            </div>
            <span className="brand-title">北交所研审 Agent</span>
          </div>
          <button
            type="button"
            className="mobile-close-btn"
            aria-label="关闭导航菜单"
            onClick={onCloseMobile}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="left-actions">
          <button type="button" className="new-chat-btn" onClick={onNewChat}>
            <PlusIcon size={14} />
            <span>新建对话</span>
          </button>

          <button
            type="button"
            className={`library-nav-btn ${workspaceMode === 'library' ? 'is-active' : ''}`}
            aria-current={workspaceMode === 'library' ? 'page' : undefined}
            onClick={onOpenLibrary}
          >
            <SynthesisIcon size={14} />
            <span>企业记忆库</span>
            <span className="library-nav-count">{companies.length} 家</span>
          </button>
        </div>

        <div className="left-scroll">
          <div className="left-group-label">对话历史</div>
          <nav className="session-list" aria-label="对话历史列表">
            {sessions
              .filter((session) => session.messages.length > 0)
              .map((session) => {
                const names = session.mentioned_company_ids.map(companyNameOf);
                const isCurrent = workspaceMode === 'chat' && session.id === activeSessionId;
                return (
                  <button
                    type="button"
                    key={session.id}
                    className={`session-item ${isCurrent ? 'is-active' : ''}`}
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={() => onSelectSession(session.id)}
                  >
                    <span className="session-item-title">{session.title}</span>
                    {names.length > 0 && (
                      <span className="session-tags">
                        {names.map((name) => (
                          <span key={name} className="session-company-tag">
                            {name}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
          </nav>
        </div>

        <div className="left-footer">
          <div className="user-row">
            <span className="user-avatar">审</span>
            <div>
              <strong>企业研审员</strong>
              <small>北交所上市审查工作台</small>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
