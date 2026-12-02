import { useEffect, useRef, useState } from 'react';
import type { ChatSessionView } from '../services/chat-types.js';
import type { CompanyOverview } from '../services/memory-client.js';
import { BseEmblemIcon, CloseIcon, PlusIcon, SynthesisIcon } from './Icons.js';

function readIsMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(max-width: 860px)').matches;
  }
  return window.innerWidth <= 860;
}

export function LeftSessionSidebar({
  workspaceMode,
  sessions,
  activeSessionId,
  companies,
  librarySupported = true,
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
  librarySupported?: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNewChat: () => void;
  onOpenLibrary: () => void;
  onSelectSession: (sessionId: string) => void;
}) {
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(readIsMobileViewport);
  const asideRef = useRef<HTMLElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasMobileOpenRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(max-width: 860px)');
      const onChange = () => setIsMobileViewport(mql.matches);
      setIsMobileViewport(mql.matches);
      mql.addEventListener?.('change', onChange);
      return () => mql.removeEventListener?.('change', onChange);
    }
    const onResize = () => setIsMobileViewport(window.innerWidth <= 860);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isHiddenMobile = isMobileViewport && !mobileOpen;

  // Apply native inert property/attribute for both browser & jsdom keyboard accessibility
  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    if (isHiddenMobile) {
      el.setAttribute('inert', '');
      (el as HTMLElement & { inert?: boolean }).inert = true;
    } else {
      el.removeAttribute('inert');
      (el as HTMLElement & { inert?: boolean }).inert = false;
    }
  }, [isHiddenMobile]);

  // Manage focus entry and restoration on mobile drawer open/close
  useEffect(() => {
    if (mobileOpen && !wasMobileOpenRef.current) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      closeBtnRef.current?.focus();
    } else if (!mobileOpen && wasMobileOpenRef.current) {
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    }
    wasMobileOpenRef.current = mobileOpen;
  }, [mobileOpen]);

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
        ref={asideRef}
        className={`left-sidebar ${mobileOpen ? 'is-mobile-open' : ''}`}
        aria-label="对话会话侧栏"
        aria-hidden={isHiddenMobile ? true : undefined}
        onKeyDown={(event) => {
          if (!mobileOpen) return;
          if (event.key === 'Escape') {
            event.stopPropagation();
            onCloseMobile();
            return;
          }
          // N-10: Trap keyboard Tab focus inside open mobile navigation drawer
          if (event.key === 'Tab') {
            const focusables = Array.from(
              asideRef.current?.querySelectorAll<HTMLElement>(
                'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
              ) ?? [],
            );
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (!first || !last) return;
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div className="left-brand">
          <div className="left-brand-identity">
            <div className="brand-mark">
              <BseEmblemIcon size={16} />
            </div>
            <span className="brand-title">北交所研审 Agent</span>
          </div>
          <button
            ref={closeBtnRef}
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
            disabled={!librarySupported}
            title={librarySupported ? undefined : '本机后端尚未提供完整记忆库视图'}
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
