import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AutoMemoryCaptureView,
  ChatSessionView,
  LiveMemoryTraceView,
  LiveRecalledItemView,
  LiveTraceDecision,
  ManualMemoryEditInput,
  TurnExecutionResult,
  TurnPipelineStage,
} from './services/chat-types.js';
import type {
  CompanyCardSummaryView,
  CompanyOverview,
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  SourceDocumentView,
  WorkbenchServices,
} from './services/memory-client.js';
import {
  defaultWorkbenchServices,
  resolveAnchorFromSources,
} from './services/workbench-services.js';
import {
  fetchJsonWithTimeout,
  formatHttpError,
  PDF_POLL_CONFIG,
  RequestTimeoutError,
  type LocalPreviewState,
} from './services/pdf-upload.js';
import { EVENT_SUBTYPE_LABELS, isActiveRisk, TOPIC_MAP } from './services/taxonomy.js';
import { LeftSessionSidebar } from './components/LeftSessionSidebar.js';
import { ChatWorkspace } from './components/ChatWorkspace.js';
import { RightMemoryPanel, type PanelMode, type PanelTab } from './components/RightMemoryPanel.js';
import { MemoryLibraryWorkspace, type LibraryTab } from './components/MemoryLibraryWorkspace.js';
import { MemoryDetailDrawer } from './components/MemoryDetailDrawer.js';

export { PDF_POLL_CONFIG };

/** Configurable timing for live memory recall -> update stages beside chat (set to 0 in unit tests). */
export const TURN_ANIMATION_CONFIG = {
  recallDelayMs: 480,
  updateDelayMs: 560,
};

function buildLiveMemoryTrace(
  turnId: number,
  turnNumber: number,
  userQuery: string,
  stage: TurnPipelineStage,
  turn: TurnExecutionResult,
  companies: CompanyOverview[],
  errorMessage?: string,
): LiveMemoryTraceView {
  const companyNameOf = (cid: string) => companies.find((c) => c.company_id === cid)?.name ?? cid;
  const companyNames = turn.detected_company_ids.map(companyNameOf);
  const captures = turn.assistant_message.auto_captures ?? [];
  const capture = captures[0];

  const recalledItems: LiveRecalledItemView[] = [];
  if (turn.assistant_message.recalled_memories?.length) {
    for (const rec of turn.assistant_message.recalled_memories) {
      // During a capture UPDATE turn, show the recalled pre-update version (v(N-1)) in the recall list
      const isCapturedTarget = capture && capture.memory_id === rec.memory_id && capture.from_version;
      const snap = isCapturedTarget ? (rec.versions[1] ?? rec.current) : rec.current;
      recalledItems.push({
        company_id: rec.company_id,
        company_name: companyNameOf(rec.company_id),
        memory_id: rec.memory_id,
        topic_label: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
        impression: snap.impression ?? snap.title,
        version: snap.version,
        verification_status: snap.verification_status,
        lifecycle_status: snap.lifecycle_status,
        is_active_risk: isActiveRisk(snap.memory_type, snap.risk_status),
      });
    }
  } else if (turn.assistant_message.synthesis_refs?.length) {
    for (const ref of turn.assistant_message.synthesis_refs) {
      recalledItems.push({
        company_id: ref.company_id,
        company_name: companyNameOf(ref.company_id),
        memory_id: ref.memory_id,
        topic_label: TOPIC_MAP[ref.topic_key]?.label ?? ref.topic_key,
        impression: ref.title,
        version: ref.version,
        verification_status: ref.verification_status,
        lifecycle_status: 'active',
        is_active_risk: ref.risk_status === 'identified' || ref.risk_status === 'under_review',
      });
    }
  }

  // Preserve ALL 5 V1.3 update actions without coercing FLAG_DISPUTE / INVALIDATE into UPDATE
  const decision: LiveTraceDecision =
    stage !== 'done'
      ? 'PENDING'
      : capture
        ? capture.action
        : 'SKIP';

  return {
    turn_id: turnId,
    turn_number: turnNumber,
    user_query: userQuery.length > 28 ? `${userQuery.slice(0, 28)}…` : userQuery,
    stage,
    decision,
    answer_kind: turn.assistant_message.answer_kind,
    company_names: companyNames,
    recalled_items: recalledItems,
    captures,
    event_id: turn.latest_event_id,
    partial_warnings: turn.assistant_message.partial_warnings,
    error_message: errorMessage ?? turn.assistant_message.error?.message,
  };
}

function createEmptySession(seq: number): ChatSessionView {
  return {
    id: `session-new-${seq}`,
    title: '新建研审对话',
    updated_at: '刚刚',
    mentioned_company_ids: [],
    messages: [],
  };
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

interface CompanyBundle {
  companyId: string | null;
  asOf: string | null;
  loading: boolean;
  partialWarning: string | null;
  profile: CompanyProfileView | null;
  synthesis: CompanySynthesisView | null;
  events: MemoryEventView[];
  sources: SourceDocumentView[];
}

function createEmptyBundle(
  companyId: string | null = null,
  asOf: string | null = null,
  loading = false,
): CompanyBundle {
  return {
    companyId,
    asOf,
    loading,
    partialWarning: null,
    profile: null,
    synthesis: null,
    events: [],
    sources: [],
  };
}

export interface AppProps {
  services?: WorkbenchServices | undefined;
}

function App({ services = defaultWorkbenchServices }: AppProps) {
  const initialSnapshot = useMemo(() => services.getInitialSnapshot?.() ?? null, [services]);

  const [companies, setCompanies] = useState<CompanyOverview[]>(
    () => initialSnapshot?.companies ?? [],
  );
  const [companyCards, setCompanyCards] = useState<CompanyCardSummaryView[]>(
    () => initialSnapshot?.companyCards ?? [],
  );
  const [dataRevision, setDataRevision] = useState(0);

  // Dual-entry synergy: default 'chat' home + Enterprise Memory Library (defaults to Multi-Company Card Wall)
  const [workspaceMode, setWorkspaceMode] = useState<'chat' | 'library'>('chat');
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('profile');
  const [libraryCompanyId, setLibraryCompanyId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [sessions, setSessions] = useState<ChatSessionView[]>(() => [
    createEmptySession(1),
    ...(initialSnapshot?.presetSessions ?? []),
  ]);
  const [activeSessionId, setActiveSessionId] = useState<string>('session-new-1');
  const activeSessionIdRef = useRef<string>('session-new-1');
  activeSessionIdRef.current = activeSessionId;
  const sessionSeqRef = useRef(2);

  // Right Memory Panel is pinned open ('regular') on desktop by default so live memory changes appear in place;
  // users can manually collapse/expand it anytime. Defaults to 'collapsed' on mobile narrow viewports.
  const [panelMode, setPanelMode] = useState<PanelMode>(() =>
    typeof window === 'undefined' || window.innerWidth > 860 ? 'regular' : 'collapsed',
  );
  const [panelTab, setPanelTab] = useState<PanelTab>('activity');
  const [panelCompanyId, setPanelCompanyId] = useState<string | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);

  const [highlightedMemoryIds, setHighlightedMemoryIds] = useState<string[]>([]);
  const [latestCaptures, setLatestCaptures] = useState<AutoMemoryCaptureView[]>([]);
  const [turnTracesBySession, setTurnTracesBySession] = useState<Record<string, LiveMemoryTraceView[]>>({});
  const [generatingSessions, setGeneratingSessions] = useState<Record<string, number>>({});

  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [highlightedAnchor, setHighlightedAnchor] = useState<string | null>(null);
  const [sourceQuery, setSourceQuery] = useState('');
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null);
  const [drawerCompanyId, setDrawerCompanyId] = useState<string | null>(null);
  const [versionIndex, setVersionIndex] = useState(0);

  // Async query-loaded bundles strictly bound to (companyId, asOf) identity (Blocker-01)
  const [panelBundle, setPanelBundle] = useState<CompanyBundle>(() => createEmptyBundle());
  const [libraryBundle, setLibraryBundle] = useState<CompanyBundle>(() => createEmptyBundle());
  const [selectedRecord, setSelectedRecord] = useState<MemoryRecordView | null>(null);
  const [drawerSources, setDrawerSources] = useState<SourceDocumentView[]>([]);

  // PDF upload & preview state (integrated from feature/pdf-upload-ui)
  const [preview, setPreview] = useState<LocalPreviewState | null>(null);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [uploadCompanyId, setUploadCompanyId] = useState('');
  const [notice, setNotice] = useState('');

  const pollRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  // Independent sequence guard for async drawer memory lookups (Major-04)
  const drawerRequestIdRef = useRef(0);

  // Per-turn independent timers & AbortControllers so sending Turn 2 never freezes Turn 1
  const turnTimersMapRef = useRef<Map<number, number[]>>(new Map());
  const turnAbortMapRef = useRef<Map<number, AbortController>>(new Map());
  const turnSeqRef = useRef(0);
  const sessionTurnCountRef = useRef<Record<string, number>>({});
  const mountedRef = useRef(true);

  const scheduleTurnTimer = (turnId: number, fn: () => void, delayMs: number) => {
    const timerId = window.setTimeout(() => {
      const list = turnTimersMapRef.current.get(turnId);
      if (list) {
        const remaining = list.filter((id) => id !== timerId);
        if (remaining.length > 0) turnTimersMapRef.current.set(turnId, remaining);
        else turnTimersMapRef.current.delete(turnId);
      }
      fn();
    }, delayMs);
    const existing = turnTimersMapRef.current.get(turnId) ?? [];
    existing.push(timerId);
    turnTimersMapRef.current.set(turnId, existing);
    return timerId;
  };

  const clearAllTurnWork = () => {
    for (const ids of turnTimersMapRef.current.values()) {
      for (const id of ids) window.clearTimeout(id);
    }
    turnTimersMapRef.current.clear();
    for (const ctrl of turnAbortMapRef.current.values()) {
      ctrl.abort();
    }
    turnAbortMapRef.current.clear();
  };

  // Async bootstrap if production services omit synchronous getInitialSnapshot
  useEffect(() => {
    if (initialSnapshot) return;
    const controller = new AbortController();
    let cancelled = false;
    void (async () => {
      try {
        const [compRes, cardsRes, sessRes] = await Promise.all([
          services.query.listCompanies(controller.signal),
          services.query.listCompanyCardSummaries(controller.signal),
          services.agent.createPresetSessions(controller.signal),
        ]);
        if (cancelled) return;
        if ((compRes.status === 'OK' || compRes.status === 'PARTIAL') && compRes.data) {
          setCompanies(compRes.data);
        }
        if ((cardsRes.status === 'OK' || cardsRes.status === 'PARTIAL') && cardsRes.data) {
          setCompanyCards(cardsRes.data);
        }
        if ((sessRes.status === 'OK' || sessRes.status === 'PARTIAL') && sessRes.data) {
          setSessions((prev) => {
            const existingIds = new Set(prev.map((s) => s.id));
            const added = sessRes.data!.filter((s) => !existingIds.has(s.id));
            return [...prev, ...added];
          });
        }
      } catch (err) {
        if (!cancelled && !isAbortError(err)) {
          setNotice(err instanceof Error ? `初始化加载失败：${err.message}` : '初始化加载失败，请稍后重试。');
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [services, initialSnapshot]);

  // Refresh company card summaries whenever underlying memories mutate
  useEffect(() => {
    if (dataRevision === 0) return;
    const controller = new AbortController();
    let cancelled = false;
    void services.query
      .listCompanyCardSummaries(controller.signal)
      .then((res) => {
        if (!cancelled && (res.status === 'OK' || res.status === 'PARTIAL') && res.data) {
          setCompanyCards(res.data);
        }
      })
      .catch(() => {
        // Swallow non-fatal background refresh failure so active interaction stays responsive
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [services, dataRevision]);

  const loadCompanyBundle = useCallback(
    async (
      companyId: string,
      cutoff: string | null,
      signal: AbortSignal,
    ): Promise<CompanyBundle> => {
      const [profileRes, synthesisRes, eventsRes, sourcesRes] = await Promise.all([
        services.query.getCompanyProfile(companyId, cutoff, signal),
        services.query.getCompanySynthesis(companyId, cutoff, undefined, signal),
        services.query.listMemoryEvents(companyId, cutoff, signal),
        services.query.listSources(companyId, cutoff, signal),
      ]);

      // Major-03: Preserve valid data on BOTH OK and PARTIAL, and collect explicit warnings
      const warnings: string[] = [];
      for (const [label, res] of [
        ['企业画像', profileRes],
        ['综合观察', synthesisRes],
        ['版本演进', eventsRes],
        ['原始出处', sourcesRes],
      ] as const) {
        if (res.status === 'PARTIAL') {
          warnings.push(`${label}仅部分返回（${res.error?.message ?? '部分通道降级'}）`);
        } else if (res.status !== 'OK' && res.status !== 'NO_MATCH') {
          warnings.push(`${label}加载异常（${res.error?.message ?? res.status}）`);
        }
      }

      const usable = (status: string) => status === 'OK' || status === 'PARTIAL';
      return {
        companyId,
        asOf: cutoff,
        loading: false,
        partialWarning: warnings.length > 0 ? warnings.join('；') : null,
        profile: usable(profileRes.status) ? (profileRes.data ?? null) : null,
        synthesis: usable(synthesisRes.status) ? (synthesisRes.data ?? null) : null,
        events: usable(eventsRes.status) ? (eventsRes.data ?? []) : [],
        sources: usable(sourcesRes.status) ? (sourcesRes.data ?? []) : [],
      };
    },
    [services],
  );

  // Load Right Panel company bundle asynchronously with strict (companyId, asOf) isolation (Blocker-01)
  useEffect(() => {
    if (workspaceMode !== 'chat' || !panelCompanyId) {
      if (!panelCompanyId) setPanelBundle(createEmptyBundle());
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    // Immediately clear stale data from previous companyId or previous asOf before async fetch resolves
    setPanelBundle((prev) =>
      prev.companyId === panelCompanyId && prev.asOf === asOf && !prev.loading
        ? prev
        : createEmptyBundle(panelCompanyId, asOf, true),
    );
    void loadCompanyBundle(panelCompanyId, asOf, controller.signal)
      .then((bundle) => {
        if (!cancelled) setPanelBundle(bundle);
      })
      .catch((err) => {
        if (!cancelled && !isAbortError(err)) {
          setPanelBundle({
            ...createEmptyBundle(panelCompanyId, asOf, false),
            partialWarning: err instanceof Error ? `记忆面板加载异常：${err.message}` : '记忆面板加载异常。',
          });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [workspaceMode, panelCompanyId, asOf, dataRevision, loadCompanyBundle]);

  // Load Library company bundle asynchronously with strict (companyId, asOf) isolation (Blocker-01)
  useEffect(() => {
    if (workspaceMode !== 'library' || !libraryCompanyId) {
      if (!libraryCompanyId) setLibraryBundle(createEmptyBundle());
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLibraryBundle((prev) =>
      prev.companyId === libraryCompanyId && prev.asOf === asOf && !prev.loading
        ? prev
        : createEmptyBundle(libraryCompanyId, asOf, true),
    );
    void loadCompanyBundle(libraryCompanyId, asOf, controller.signal)
      .then((bundle) => {
        if (!cancelled) setLibraryBundle(bundle);
      })
      .catch((err) => {
        if (!cancelled && !isAbortError(err)) {
          setLibraryBundle({
            ...createEmptyBundle(libraryCompanyId, asOf, false),
            partialWarning: err instanceof Error ? `企业记忆库加载异常：${err.message}` : '企业记忆库加载异常。',
          });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [workspaceMode, libraryCompanyId, asOf, dataRevision, loadCompanyBundle]);

  // Load MemoryDetailDrawer record + as_of-filtered sources asynchronously with sequence guard (Major-04)
  useEffect(() => {
    if (!drawerCompanyId || !selectedMemoryId) {
      setSelectedRecord(null);
      setDrawerSources([]);
      return;
    }
    const controller = new AbortController();
    const reqId = drawerRequestIdRef.current;
    let cancelled = false;
    void Promise.all([
      services.query.getMemoryRecord(drawerCompanyId, selectedMemoryId, asOf, controller.signal),
      services.query.listSources(drawerCompanyId, asOf, controller.signal),
    ])
      .then(([recRes, srcRes]) => {
        if (cancelled || reqId !== drawerRequestIdRef.current) return;
        setSelectedRecord(
          recRes.status === 'OK' || recRes.status === 'PARTIAL' ? (recRes.data ?? null) : null,
        );
        setDrawerSources(
          srcRes.status === 'OK' || srcRes.status === 'PARTIAL' ? (srcRes.data ?? []) : [],
        );
      })
      .catch((err) => {
        if (!cancelled && !isAbortError(err) && reqId === drawerRequestIdRef.current) {
          setNotice(err instanceof Error ? `记忆详情加载失败：${err.message}` : '记忆详情加载失败。');
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [services, drawerCompanyId, selectedMemoryId, asOf, dataRevision]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0]!,
    [sessions, activeSessionId],
  );
  const activeTurnTraces = turnTracesBySession[activeSession.id] ?? [];
  const isGeneratingTurn = (generatingSessions[activeSession.id] ?? 0) > 0;

  // Strict identity guards before rendering bundles (Blocker-01)
  const panelMatches = panelBundle.companyId === panelCompanyId && panelBundle.asOf === asOf;
  const panelLoading = Boolean(panelCompanyId) && (!panelMatches || panelBundle.loading);
  const safePanelProfile = panelMatches && !panelBundle.loading ? panelBundle.profile : null;
  const safePanelSynthesis = panelMatches && !panelBundle.loading ? panelBundle.synthesis : null;
  const safePanelEvents = panelMatches && !panelBundle.loading ? panelBundle.events : [];
  const safePanelSources = panelMatches && !panelBundle.loading ? panelBundle.sources : [];
  const safePanelWarning = panelMatches ? panelBundle.partialWarning : null;

  const libraryMatches = libraryBundle.companyId === libraryCompanyId && libraryBundle.asOf === asOf;
  const libraryLoading = Boolean(libraryCompanyId) && (!libraryMatches || libraryBundle.loading);
  const safeLibraryProfile = libraryMatches && !libraryBundle.loading ? libraryBundle.profile : null;
  const safeLibrarySynthesis = libraryMatches && !libraryBundle.loading ? libraryBundle.synthesis : null;
  const safeLibraryEvents = libraryMatches && !libraryBundle.loading ? libraryBundle.events : [];
  const safeLibrarySources = libraryMatches && !libraryBundle.loading ? libraryBundle.sources : [];
  const safeLibraryWarning = libraryMatches ? libraryBundle.partialWarning : null;

  const upsertSessionTrace = (sessionId: string, nextTrace: LiveMemoryTraceView) => {
    setTurnTracesBySession((prev) => {
      const list = prev[sessionId] ?? [];
      const exists = list.some((t) => t.turn_id === nextTrace.turn_id);
      const updated = exists
        ? list.map((t) => (t.turn_id === nextTrace.turn_id ? nextTrace : t))
        : [nextTrace, ...list];
      return { ...prev, [sessionId]: updated };
    });
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      drawerRequestIdRef.current += 1;
      clearAllTurnWork();
      if (pollRef.current !== null) {
        window.clearTimeout(pollRef.current);
        pollRef.current = null;
      }
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const bumpSessionGenerating = (sessionId: string, delta: 1 | -1) => {
    setGeneratingSessions((prev) => {
      const nextCount = Math.max(0, (prev[sessionId] ?? 0) + delta);
      if (nextCount === 0) {
        const copy = { ...prev };
        delete copy[sessionId];
        return copy;
      }
      return { ...prev, [sessionId]: nextCount };
    });
  };

  const handleNewChat = () => {
    const next = createEmptySession(sessionSeqRef.current++);
    setSessions((prev) => [next, ...prev]);
    setActiveSessionId(next.id);
    setWorkspaceMode('chat');
    setPanelCompanyId(null);
    setHighlightedMemoryIds([]);
    setLatestCaptures([]);
    setNotice('');
    setMobileNavOpen(false);
  };

  const handleOpenLibrary = (targetCompanyId: string | null = null, nextTab?: LibraryTab) => {
    setLibraryCompanyId(targetCompanyId);
    if (nextTab) setLibraryTab(nextTab);
    setAsOf(null);
    setWorkspaceMode('library');
    setNotice('');
    setMobileNavOpen(false);
  };

  const handleSelectSession = (sessionId: string) => {
    setWorkspaceMode('chat');
    setActiveSessionId(sessionId);
    setMobileNavOpen(false);
    const target = sessions.find((s) => s.id === sessionId);
    if (target && target.mentioned_company_ids.length > 0) {
      setPanelCompanyId(target.mentioned_company_ids[0]!);
      const lastAssistant = [...target.messages].reverse().find((m) => m.role === 'assistant');
      setHighlightedMemoryIds(lastAssistant?.recalled_memories?.map((m) => m.memory_id) ?? []);
      setLatestCaptures(lastAssistant?.auto_captures ?? []);
      setPanelTab('activity');
    } else {
      setPanelCompanyId(null);
      setHighlightedMemoryIds([]);
      setLatestCaptures([]);
    }
    setNotice('');
  };

  const handleSendMessage = async (text: string) => {
    const targetSessionId = activeSession.id;
    const myTurnId = ++turnSeqRef.current;

    // Monotonic per-session turn number (immune to overlapping in-flight turns)
    const priorTurnCount =
      sessionTurnCountRef.current[targetSessionId] ??
      Math.max(
        (turnTracesBySession[targetSessionId] ?? []).length,
        activeSession.messages.filter((m) => m.role === 'user').length,
      );
    const turnNumber = priorTurnCount + 1;
    sessionTurnCountRef.current[targetSessionId] = turnNumber;

    const controller = new AbortController();
    turnAbortMapRef.current.set(myTurnId, controller);

    const { recallDelayMs, updateDelayMs } = TURN_ANIMATION_CONFIG;
    const isSyncMode = recallDelayMs <= 0 && updateDelayMs <= 0;
    const shouldAutoOpenDesktop = typeof window === 'undefined' || window.innerWidth > 860;

    // Guarantee generating counter decrements at most once regardless of throw/abort/success (Major-05)
    let generatingReleased = isSyncMode;
    const releaseGeneratingOnce = () => {
      if (generatingReleased) return;
      generatingReleased = true;
      if (mountedRef.current) bumpSessionGenerating(targetSessionId, -1);
    };

    if (!isSyncMode) {
      bumpSessionGenerating(targetSessionId, 1);
    }

    let handedOffToTimer = false;
    try {
      const res = await services.agent.runAgentTurn(
        {
          text,
          sessionCompanyIds: activeSession.mentioned_company_ids,
          asOf,
          // N-07: Wire stage callback so real streaming/multi-step Agent adapters drive UI stages directly
          onStage:
            services.mode === 'production'
              ? (stage, partial) => {
                  if (!mountedRef.current || controller.signal.aborted) return;
                  if (partial?.user_message && partial?.assistant_message) {
                    upsertSessionTrace(
                      targetSessionId,
                      buildLiveMemoryTrace(
                        myTurnId,
                        turnNumber,
                        text,
                        stage,
                        partial as TurnExecutionResult,
                        companies,
                      ),
                    );
                  }
                }
              : undefined,
        },
        controller.signal,
      );

      if (!mountedRef.current || controller.signal.aborted) {
        return;
      }

      // Major-03: Accept BOTH OK and PARTIAL when data is returned (never discard valid PARTIAL data!)
      const hasUsableTurnData = (res.status === 'OK' || res.status === 'PARTIAL') && Boolean(res.data);
      if (!hasUsableTurnData || !res.data) {
        const errMsg = res.error?.message ?? '对话执行失败，请稍后重试。';
        const nowTime = new Date().toTimeString().slice(0, 5);
        const fallbackTurn: TurnExecutionResult = {
          user_message: { id: `msg-u-err-${myTurnId}`, role: 'user', timestamp: nowTime, text },
          assistant_message: {
            id: `msg-a-err-${myTurnId}`,
            role: 'assistant',
            timestamp: nowTime,
            answer_kind: 'retrieval_error',
            error: res.error,
            text: `检索或执行服务返回异常：${errMsg}`,
          },
          detected_company_ids: [],
          focus_company_id: null,
          suggested_panel_tab: 'activity',
          highlighted_memory_ids: [],
        };
        upsertSessionTrace(
          targetSessionId,
          buildLiveMemoryTrace(myTurnId, turnNumber, text, 'error', fallbackTurn, companies, errMsg),
        );
        setSessions((prev) =>
          prev.map((sess) =>
            sess.id === targetSessionId
              ? {
                  ...sess,
                  updated_at: '刚刚',
                  messages: [...sess.messages, fallbackTurn.user_message, fallbackTurn.assistant_message],
                }
              : sess,
          ),
        );
        setNotice(errMsg);
        return;
      }

      const rawTurn = res.data;
      const envelopeWarning =
        res.status === 'PARTIAL'
          ? res.error?.message ?? '部分检索通道或服务降级，当前结果可能不完整。'
          : null;
      const mergedPartialWarnings = [
        ...(rawTurn.assistant_message.partial_warnings ?? []),
        ...(envelopeWarning ? [envelopeWarning] : []),
      ];
      const turn: TurnExecutionResult =
        mergedPartialWarnings.length > 0
          ? {
              ...rawTurn,
              assistant_message: {
                ...rawTurn.assistant_message,
                partial_warnings: mergedPartialWarnings,
              },
            }
          : rawTurn;

      if (envelopeWarning) {
        setNotice(`部分结果提示：${envelopeWarning}`);
      }

      const nextCaptures = turn.assistant_message.auto_captures ?? [];
      const isErrorTurn = turn.assistant_message.answer_kind === 'retrieval_error';
      const terminalStage: TurnPipelineStage = isErrorTurn ? 'error' : 'done';

      setDataRevision((r) => r + 1);
      if (activeSessionIdRef.current === targetSessionId) {
        if (turn.focus_company_id) {
          setPanelCompanyId(turn.focus_company_id);
          setLibraryCompanyId(turn.focus_company_id);
        }
        if (shouldAutoOpenDesktop && panelMode === 'collapsed') {
          setPanelMode('regular');
        }
      }

      // Fast path (used in automated unit tests when animation delays are 0)
      if (isSyncMode) {
        if (activeSessionIdRef.current === targetSessionId) {
          setPanelTab(
            turn.assistant_message.answer_kind === 'company_synthesis' ? 'profile' : 'activity',
          );
          setHighlightedMemoryIds(turn.highlighted_memory_ids);
          setLatestCaptures(nextCaptures);
          if (turn.latest_event_id) {
            setActiveEventId(turn.latest_event_id);
          }
        }
        upsertSessionTrace(
          targetSessionId,
          buildLiveMemoryTrace(myTurnId, turnNumber, text, terminalStage, turn, companies),
        );
        setSessions((prev) =>
          prev.map((sess) => {
            if (sess.id !== targetSessionId) return sess;
            const mergedCompanies = Array.from(
              new Set([...sess.mentioned_company_ids, ...turn.detected_company_ids]),
            );
            const nextTitle =
              sess.messages.length === 0
                ? text.length > 22
                  ? `${text.slice(0, 22)}…`
                  : text
                : sess.title;
            return {
              ...sess,
              title: nextTitle,
              updated_at: '刚刚',
              mentioned_company_ids: mergedCompanies,
              messages: [...sess.messages, turn.user_message, turn.assistant_message],
            };
          }),
        );
        return;
      }

      // Per-turn independent two-phase pipeline (sending Turn 2 while Turn 1 is updating NEVER cancels Turn 1!)
      if (activeSessionIdRef.current === targetSessionId) {
        setPanelTab('activity');
        setHighlightedMemoryIds(turn.highlighted_memory_ids);
      }
      upsertSessionTrace(
        targetSessionId,
        buildLiveMemoryTrace(myTurnId, turnNumber, text, 'recalling', turn, companies),
      );

      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== targetSessionId) return sess;
          const mergedCompanies = Array.from(
            new Set([...sess.mentioned_company_ids, ...turn.detected_company_ids]),
          );
          const nextTitle =
            sess.messages.length === 0
              ? text.length > 22
                ? `${text.slice(0, 22)}…`
                : text
              : sess.title;
          return {
            ...sess,
            title: nextTitle,
            updated_at: '刚刚',
            mentioned_company_ids: mergedCompanies,
            messages: [...sess.messages, turn.user_message],
          };
        }),
      );

      handedOffToTimer = true;
      // Stage 2 (T=recallDelayMs): Reveal assistant reply + unlock input + enter 'updating'
      scheduleTurnTimer(
        myTurnId,
        () => {
          if (!mountedRef.current) return;
          releaseGeneratingOnce();
          upsertSessionTrace(
            targetSessionId,
            buildLiveMemoryTrace(
              myTurnId,
              turnNumber,
              text,
              isErrorTurn ? 'error' : 'updating',
              turn,
              companies,
            ),
          );
          setSessions((prev) =>
            prev.map((sess) =>
              sess.id === targetSessionId
                ? { ...sess, messages: [...sess.messages, turn.assistant_message] }
                : sess,
            ),
          );

          if (isErrorTurn) return;

          // Stage 3 (T=recallDelayMs+updateDelayMs): Complete this turn independently into 'done'
          scheduleTurnTimer(
            myTurnId,
            () => {
              if (!mountedRef.current) return;
              if (activeSessionIdRef.current === targetSessionId) {
                setLatestCaptures(nextCaptures);
                if (turn.latest_event_id) {
                  setActiveEventId(turn.latest_event_id);
                }
                if (turn.assistant_message.answer_kind === 'company_synthesis') {
                  setPanelTab('profile');
                }
              }
              upsertSessionTrace(
                targetSessionId,
                buildLiveMemoryTrace(myTurnId, turnNumber, text, 'done', turn, companies),
              );
            },
            updateDelayMs,
          );
        },
        recallDelayMs,
      );
    } catch (err) {
      if (!mountedRef.current) return;
      if (isAbortError(err)) {
        const nowTime = new Date().toTimeString().slice(0, 5);
        const cancelledTurn: TurnExecutionResult = {
          user_message: { id: `msg-u-cancel-${myTurnId}`, role: 'user', timestamp: nowTime, text },
          assistant_message: { id: `msg-a-cancel-${myTurnId}`, role: 'assistant', timestamp: nowTime, text: '本次对话请求已取消。' },
          detected_company_ids: [],
          focus_company_id: null,
          suggested_panel_tab: 'activity',
          highlighted_memory_ids: [],
        };
        upsertSessionTrace(
          targetSessionId,
          buildLiveMemoryTrace(myTurnId, turnNumber, text, 'cancelled', cancelledTurn, companies),
        );
        return;
      }
      const errMsg = err instanceof Error ? err.message : '网络或服务连接异常，请稍后重试。';
      const nowTime = new Date().toTimeString().slice(0, 5);
      const errorTurn: TurnExecutionResult = {
        user_message: { id: `msg-u-err-${myTurnId}`, role: 'user', timestamp: nowTime, text },
        assistant_message: {
          id: `msg-a-err-${myTurnId}`,
          role: 'assistant',
          timestamp: nowTime,
          answer_kind: 'retrieval_error',
          error: { code: 'INTERNAL_ERROR', message: errMsg, retryable: true },
          text: `服务调用异常：${errMsg}。\n为避免误判，系统未将本次失败归类为「长期记忆缺口」。`,
        },
        detected_company_ids: [],
        focus_company_id: null,
        suggested_panel_tab: 'activity',
        highlighted_memory_ids: [],
      };
      upsertSessionTrace(
        targetSessionId,
        buildLiveMemoryTrace(myTurnId, turnNumber, text, 'error', errorTurn, companies, errMsg),
      );
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id === targetSessionId
            ? {
                ...sess,
                updated_at: '刚刚',
                messages: [...sess.messages, errorTurn.user_message, errorTurn.assistant_message],
              }
            : sess,
        ),
      );
      setNotice(`服务调用异常：${errMsg}`);
    } finally {
      turnAbortMapRef.current.delete(myTurnId);
      if (!handedOffToTimer) {
        releaseGeneratingOnce();
      }
    }
  };

  const handleQuickVerifyCapture = async (
    capture: AutoMemoryCaptureView,
    reviewNote: string,
  ): Promise<string | null> => {
    try {
      const res = await services.mutation.confirmMemoryVerification({
        company_id: capture.company_id,
        memory_id: capture.memory_id,
        expected_version: capture.to_version,
        review_note: reviewNote,
        reviewer_id: 'reviewer-local',
        reviewer_label: '研审员（右侧动态卡复核确认）',
      });
      if (!mountedRef.current) return null;
      if (res.status !== 'OK' || !res.data) {
        const msg = res.error?.message ?? '人工核实提交失败，请检查版本或核验依据。';
        setNotice(msg);
        return msg;
      }

      const verified = res.data;
      setDataRevision((r) => r + 1);
      setActiveEventId(verified.event.event_id);
      setTurnTracesBySession((prev) => {
        const next: Record<string, LiveMemoryTraceView[]> = {};
        for (const [sid, list] of Object.entries(prev)) {
          next[sid] = list.map((tr) => ({
            ...tr,
            captures: tr.captures.map((c) =>
              c.event_id === capture.event_id
                ? {
                    ...c,
                    to_version: verified.record.current.version,
                    verification_status: 'verified',
                    after_verification: 'verified',
                    confirmed_verified: true,
                  }
                : c,
            ),
          }));
        }
        return next;
      });
      const subtypeLabel = EVENT_SUBTYPE_LABELS[verified.event.subtype];
      setNotice(
        `已依据人工核验记录确认核实 ${capture.memory_id}，生成不可变版本 v${verified.record.current.version}（${subtypeLabel}）。`,
      );
      return null;
    } catch (err) {
      const msg = err instanceof Error ? `核实提交异常：${err.message}` : '核实提交异常，请稍后重试。';
      if (mountedRef.current) setNotice(msg);
      return msg;
    }
  };

  const handleStartChatForCompany = async (companyName: string) => {
    const next = createEmptySession(sessionSeqRef.current++);
    setSessions((prev) => [next, ...prev]);
    setActiveSessionId(next.id);
    activeSessionIdRef.current = next.id;
    setWorkspaceMode('chat');
    const prompt = `请梳理「${companyName}」当前核心长期记忆与需要重点关注的风险或争议。`;
    try {
      const res = await services.agent.runAgentTurn({
        text: prompt,
        sessionCompanyIds: [],
        asOf,
      });
      if (!mountedRef.current || (res.status !== 'OK' && res.status !== 'PARTIAL') || !res.data) {
        if (mountedRef.current && res.error?.message) setNotice(res.error.message);
        return;
      }
      const turn = res.data;
      sessionTurnCountRef.current[next.id] = 1;
      setDataRevision((r) => r + 1);
      // Major-04: Only steal global right-panel focus if this session is still the active session!
      if (activeSessionIdRef.current === next.id) {
        if (turn.focus_company_id) {
          setPanelCompanyId(turn.focus_company_id);
          setPanelTab('activity');
        }
        setHighlightedMemoryIds(turn.highlighted_memory_ids);
      }
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id === next.id
            ? {
                ...sess,
                title: `${companyName} · 专项研审对话`,
                mentioned_company_ids: turn.detected_company_ids,
                messages: [turn.user_message, turn.assistant_message],
              }
            : sess,
        ),
      );
    } catch (err) {
      if (mountedRef.current && !isAbortError(err)) {
        setNotice(err instanceof Error ? `启动专项对话失败：${err.message}` : '启动专项对话失败。');
      }
    }
  };

  const handleOpenMemoryRecord = (record: MemoryRecordView, idx = 0) => {
    drawerRequestIdRef.current += 1;
    setDrawerCompanyId(record.company_id);
    setSelectedMemoryId(record.memory_id);
    setSelectedRecord(record);
    setVersionIndex(idx);
  };

  const handleOpenCompanyMemory = async (companyId: string, memoryId: string) => {
    const reqId = ++drawerRequestIdRef.current;
    try {
      const res = await services.query.getMemoryRecord(companyId, memoryId, asOf);
      if (!mountedRef.current || reqId !== drawerRequestIdRef.current) return;
      if ((res.status === 'OK' || res.status === 'PARTIAL') && res.data) {
        setDrawerCompanyId(res.data.company_id);
        setSelectedMemoryId(res.data.memory_id);
        setSelectedRecord(res.data);
        setVersionIndex(0);
      } else if (res.error?.message) {
        setNotice(res.error.message);
      }
    } catch (err) {
      if (mountedRef.current && reqId === drawerRequestIdRef.current && !isAbortError(err)) {
        setNotice(err instanceof Error ? `读取记忆详情失败：${err.message}` : '读取记忆详情失败。');
      }
    }
  };

  const handleOpenMemoryVersion = async (companyId: string, memoryId: string, version: number) => {
    const reqId = ++drawerRequestIdRef.current;
    try {
      const res = await services.query.getMemoryRecord(companyId, memoryId, asOf);
      if (!mountedRef.current || reqId !== drawerRequestIdRef.current) return;
      if ((res.status === 'OK' || res.status === 'PARTIAL') && res.data) {
        const rec = res.data;
        const idx = rec.versions.findIndex((snap) => snap.version === version);
        setDrawerCompanyId(companyId);
        setSelectedMemoryId(rec.memory_id);
        setSelectedRecord(rec);
        setVersionIndex(idx >= 0 ? idx : 0);
      } else if (res.error?.message) {
        setNotice(res.error.message);
      }
    } catch (err) {
      if (mountedRef.current && reqId === drawerRequestIdRef.current && !isAbortError(err)) {
        setNotice(err instanceof Error ? `读取历史版本失败：${err.message}` : '读取历史版本失败。');
      }
    }
  };

  const handleOpenAnchor = (companyId: string, sourceId: string, anchor: string) => {
    drawerRequestIdRef.current += 1;
    setSelectedSourceId(sourceId);
    setHighlightedAnchor(anchor);
    setSourceQuery('');
    setSelectedMemoryId(null);
    setSelectedRecord(null);
    if (workspaceMode === 'library') {
      setLibraryCompanyId(companyId);
      setLibraryTab('sources');
    } else {
      setPanelCompanyId(companyId);
      setPanelTab('sources');
      if (panelMode === 'collapsed') setPanelMode('regular');
    }
  };

  const handleSaveManualEdit = async (input: ManualMemoryEditInput): Promise<string | null> => {
    try {
      const res = await services.mutation.editMemoryVersion(input);
      if (!mountedRef.current) return null;
      if (res.status !== 'OK' || !res.data) {
        const msg = res.error?.message ?? '保存修订失败，请核对内容与版本。';
        setNotice(msg);
        return msg;
      }
      const edited = res.data;
      setSelectedRecord(edited.record);
      setDataRevision((r) => r + 1);
      setVersionIndex(0);
      setActiveEventId(edited.event.event_id);
      const subtypeLabel = EVENT_SUBTYPE_LABELS[edited.event.subtype];
      setNotice(
        `已保存为不可变新版本 ${edited.record.memory_id} / v${edited.record.current.version}（${subtypeLabel}，历史版本完整保留）。`,
      );
      return null;
    } catch (err) {
      const msg = err instanceof Error ? `保存修订异常：${err.message}` : '保存修订异常，请稍后重试。';
      if (mountedRef.current) setNotice(msg);
      return msg;
    }
  };

  const handleExportProfile = async (targetCompanyId: string | null) => {
    if (!targetCompanyId) return;
    try {
      const res = await services.query.buildProfileMarkdown(targetCompanyId, asOf);
      if (!mountedRef.current) return;
      if ((res.status !== 'OK' && res.status !== 'PARTIAL') || !res.data) {
        setNotice(res.error?.message ?? '导出画像失败。');
        return;
      }
      const { filename, content } = res.data;
      const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`演示画像 ${filename} 已导出，包含记忆版本、四维状态、来源锚点与信息缺口。`);
    } catch (err) {
      if (mountedRef.current) {
        setNotice(err instanceof Error ? `导出画像异常：${err.message}` : '导出画像异常。');
      }
    }
  };

  const handleCancelPdfUpload = () => {
    requestIdRef.current += 1;
    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setPdfUploading(false);
    setNotice('已取消当前 PDF 上传与解析。');
  };

  const handleFileUpload = async (file: File, fromChat = false) => {
    if (pdfUploading) {
      setNotice('已有 PDF 正在解析中，请等待当前任务完成或先取消上传。');
      return;
    }
    if (/\.(md|txt)$/i.test(file.name)) {
      if (file.size > 1024 * 1024) {
        setNotice('请选择不超过 1 MB 的 .txt 或 .md 文件。');
        return;
      }
      const textReqId = ++requestIdRef.current;
      try {
        const text = await file.text();
        if (!mountedRef.current || textReqId !== requestIdRef.current) return;
        setPreview({ name: file.name, text, origin: 'local' });
        if (workspaceMode === 'library') {
          setLibraryTab('sources');
        } else {
          if (panelCompanyId) setPanelTab('sources');
          if (panelMode === 'collapsed') setPanelMode('regular');
        }
        if (fromChat) {
          setNotice(`已在右侧记忆面板打开本地预览：${file.name}（未写入正式记忆库）。`);
        }
      } catch {
        if (mountedRef.current && textReqId === requestIdRef.current) {
          setNotice('文件读取失败，请重新选择。');
        }
      }
      return;
    }

    if (!/\.pdf$/i.test(file.name)) {
      setNotice('仅支持上传 .pdf 文件（自动解析/查重）或不超过 1 MB 的 .txt / .md 文件。');
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setNotice('PDF 文件大小不能超过 100 MB。');
      return;
    }

    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestIdRef.current;

    setPdfUploading(true);
    setNotice(`正在上传并解析 ${file.name}…`);

    const openPreviewResult = (nextPreview: LocalPreviewState, statusMsg: string) => {
      setPreview(nextPreview);
      setNotice(statusMsg);
      setPdfUploading(false);
      if (workspaceMode === 'library') {
        setLibraryTab('sources');
      } else {
        if (panelCompanyId) setPanelTab('sources');
        if (panelMode === 'collapsed') setPanelMode('regular');
      }
    };

    const loadMarkdownByPath = async (savedPath: string): Promise<string | null> => {
      const { res: mdRes, data: mdData } = await fetchJsonWithTimeout(
        `/api/pdf/markdown?path=${encodeURIComponent(savedPath)}`,
        { method: 'GET' },
        PDF_POLL_CONFIG.markdownTimeoutMs,
        controller.signal,
      );
      if (reqId !== requestIdRef.current) return null;
      if (!mdRes.ok || !mdData || typeof mdData.markdown !== 'string') {
        const detail = typeof mdData?.detail === 'string' ? mdData.detail : undefined;
        setNotice(formatHttpError(mdRes.status, detail));
        setPdfUploading(false);
        return null;
      }
      return mdData.markdown;
    };

    try {
      const form = new FormData();
      form.append('file', file);
      if (uploadCompanyId) {
        form.append('company_id', uploadCompanyId);
      }
      const { res, data } = await fetchJsonWithTimeout(
        '/api/pdf/upload',
        { method: 'POST', body: form },
        PDF_POLL_CONFIG.uploadTimeoutMs,
        controller.signal,
      );
      if (reqId !== requestIdRef.current) return;

      if (!res.ok) {
        const detail = typeof data?.detail === 'string' ? data.detail : undefined;
        setNotice(formatHttpError(res.status, detail));
        setPdfUploading(false);
        return;
      }
      if (!data) {
        setNotice(`本地 PDF 服务返回了非 JSON 响应（HTTP ${res.status}），请检查代理或服务端状态。`);
        setPdfUploading(false);
        return;
      }

      if (data.cache_hit || data.status === 'reused') {
        const savedPath = typeof data.markdown_rel_path === 'string' ? data.markdown_rel_path : undefined;
        let mdText = typeof data.markdown === 'string' ? data.markdown : '';
        if (!mdText && savedPath) {
          const fetchedMd = await loadMarkdownByPath(savedPath);
          if (fetchedMd === null) return;
          mdText = fetchedMd;
        }
        openPreviewResult(
          {
            name: String(data.source_pdf_name || file.name),
            text: mdText,
            origin: 'reused',
            savedPath,
            meta: `${data.pages} 页`,
          },
          '文档解析完成，已生成结构化 Markdown。',
        );
        return;
      }

      const jobId = typeof data.job_id === 'string' ? data.job_id.trim() : '';
      if (!jobId) {
        setNotice('服务端返回的任务编号缺失，已停止轮询。');
        setPdfUploading(false);
        return;
      }
      setNotice('文档已上传，正在解析为结构化 Markdown…');
      const startedAt = Date.now();
      let currentInterval = PDF_POLL_CONFIG.intervalMs;

      const pollJob = async () => {
        if (reqId !== requestIdRef.current || controller.signal.aborted) return;
        const remainingMs = PDF_POLL_CONFIG.maxWaitMs - (Date.now() - startedAt);
        if (remainingMs <= 0) {
          setNotice('PDF 后台解析轮询超时，请稍后检查服务端状态或重新上传。');
          setPdfUploading(false);
          return;
        }
        const reqTimeout = Math.max(1, Math.min(PDF_POLL_CONFIG.pollRequestTimeoutMs, remainingMs));
        try {
          const { res: jr, data: job } = await fetchJsonWithTimeout(
            `/api/pdf/jobs/${encodeURIComponent(jobId)}`,
            { method: 'GET' },
            reqTimeout,
            controller.signal,
          );
          if (reqId !== requestIdRef.current) return;

          if (!jr.ok) {
            const detail = typeof job?.detail === 'string' ? job.detail : undefined;
            setNotice(formatHttpError(jr.status, detail));
            setPdfUploading(false);
            return;
          }
          if (!job || typeof job.status !== 'string') {
            setNotice('查询解析进度返回了无效响应，已停止轮询。');
            setPdfUploading(false);
            return;
          }

          if (
            (job.status === 'completed' || job.status === 'needs_review') &&
            job.result &&
            typeof job.result === 'object'
          ) {
            const r = job.result as Record<string, unknown>;
            const origin = job.status === 'needs_review' ? 'needs_review' : r.cache_hit ? 'reused' : 'converted';
            const savedPath = typeof r.markdown_rel_path === 'string' ? r.markdown_rel_path : undefined;
            let mdText = typeof r.markdown === 'string' ? r.markdown : '';
            if (!mdText && savedPath) {
              const fetchedMd = await loadMarkdownByPath(savedPath);
              if (fetchedMd === null) return;
              mdText = fetchedMd;
            }
            openPreviewResult(
              {
                name: String(r.source_pdf_name || file.name),
                text: mdText,
                origin,
                savedPath,
                meta: `${r.company_id} · ${r.pages} 页 · ${r.tier}/${r.ocr_mode}`,
              },
              String(
                r.message ||
                  job.message ||
                  (origin === 'needs_review'
                    ? 'PDF 解析完成，但存在待人工复核项。'
                    : 'PDF 自动解析完成并已保存为 Markdown。'),
              ),
            );
            return;
          }
          if (job.status === 'failed' || job.status === 'timeout') {
            setNotice(
              String(
                job.message ||
                  job.error ||
                  (job.status === 'timeout' ? 'PDF 后台解析超时。' : 'PDF 自动解析失败。'),
              ),
            );
            setPdfUploading(false);
            return;
          }
          if (job.status !== 'queued' && job.status !== 'processing') {
            setNotice(`收到未知的后台任务状态（${job.status}），已停止轮询。`);
            setPdfUploading(false);
            return;
          }

          setNotice(String(job.message || '正在后台自动解析 PDF...'));
          pollRef.current = window.setTimeout(pollJob, currentInterval);
          currentInterval = Math.min(Math.round(currentInterval * 1.25), PDF_POLL_CONFIG.maxIntervalMs);
        } catch (err) {
          if (reqId !== requestIdRef.current || controller.signal.aborted) return;
          if (err instanceof RequestTimeoutError) {
            setNotice('查询 PDF 解析进度单次请求超时，请检查本地 PDF 服务状态后重试。');
            setPdfUploading(false);
            return;
          }
          if (isAbortError(err)) return;
          setNotice('轮询解析进度时连接中断，请确认本地 PDF 解析服务仍在运行。');
          setPdfUploading(false);
        }
      };

      pollRef.current = window.setTimeout(pollJob, PDF_POLL_CONFIG.initialMs);
    } catch (err) {
      if (reqId !== requestIdRef.current || controller.signal.aborted) return;
      if (err instanceof RequestTimeoutError) {
        setNotice('上传 PDF 请求超时，请检查本地 PDF 服务状态后重试。');
        setPdfUploading(false);
        return;
      }
      if (isAbortError(err)) return;
      setNotice(
        '无法连接本地 PDF 自动解析服务（http://127.0.0.1:8765）。请先在 pdf_preprocessing 目录运行 .\\start_pdf_service.ps1。',
      );
      setPdfUploading(false);
    }
  };

  return (
    <div className="chat-app-shell">
      <LeftSessionSidebar
        workspaceMode={workspaceMode}
        sessions={sessions}
        activeSessionId={activeSession.id}
        companies={companies}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        onNewChat={handleNewChat}
        onOpenLibrary={() => handleOpenLibrary()}
        onSelectSession={handleSelectSession}
      />

      {workspaceMode === 'chat' ? (
        <>
          <ChatWorkspace
            session={activeSession}
            companies={companies}
            panelOpen={panelMode !== 'collapsed'}
            isGenerating={isGeneratingTurn}
            pdfUploading={pdfUploading}
            notice={notice}
            onClearNotice={() => setNotice('')}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onTogglePanel={() => setPanelMode((m) => (m === 'collapsed' ? 'regular' : 'collapsed'))}
            onSendMessage={(text) => void handleSendMessage(text)}
            onUploadFileFromChat={(file) => handleFileUpload(file, true)}
            onCancelPdfUpload={handleCancelPdfUpload}
            onOpenMemoryRecord={(rec) => handleOpenMemoryRecord(rec, 0)}
            onOpenMemoryVersion={(cid, memId, ver) => void handleOpenMemoryVersion(cid, memId, ver)}
            onFocusCaptureEvent={(cid, eventId) => {
              setPanelCompanyId(cid);
              setActiveEventId(eventId);
              setPanelTab('evolution');
              if (panelMode === 'collapsed') setPanelMode('regular');
            }}
          />

          <RightMemoryPanel
            mode={panelMode}
            activeTab={panelTab}
            companies={companies}
            companyCards={companyCards}
            companyId={panelCompanyId}
            sessionCompanyIds={activeSession.mentioned_company_ids}
            asOf={asOf}
            loading={panelLoading}
            partialWarning={safePanelWarning}
            profile={safePanelProfile}
            synthesis={safePanelSynthesis}
            events={safePanelEvents}
            sources={safePanelSources}
            highlightedMemoryIds={highlightedMemoryIds}
            latestCaptures={latestCaptures}
            turnTraces={activeTurnTraces}
            activeEventId={activeEventId}
            selectedSourceId={selectedSourceId}
            highlightedAnchor={highlightedAnchor}
            sourceQuery={sourceQuery}
            uploadCompanyId={uploadCompanyId}
            pdfUploading={pdfUploading}
            preview={preview}
            onChangeMode={setPanelMode}
            onChangeTab={setPanelTab}
            onSelectCompany={(nextId) => {
              setPanelCompanyId(nextId);
              if (nextId) setLibraryCompanyId(nextId);
              setAsOf(null);
              setSelectedMemoryId(null);
              setSelectedRecord(null);
              setActiveEventId(null);
              setSelectedSourceId('');
              setHighlightedAnchor(null);
            }}
            onChangeAsOf={(nextAsOf) => {
              setAsOf(nextAsOf);
              setSelectedMemoryId(null);
              setSelectedRecord(null);
              setActiveEventId(null);
            }}
            onExportProfile={() => void handleExportProfile(panelCompanyId)}
            onQuickVerifyCapture={handleQuickVerifyCapture}
            onOpenMemory={handleOpenMemoryRecord}
            onOpenCompanyMemory={(cid, memId) => void handleOpenCompanyMemory(cid, memId)}
            onOpenMemoryVersion={(memId, ver) => {
              if (panelCompanyId) void handleOpenMemoryVersion(panelCompanyId, memId, ver);
            }}
            onSelectEvent={setActiveEventId}
            onSelectSource={(sid) => {
              setSelectedSourceId(sid);
              setHighlightedAnchor(null);
            }}
            onSourceQueryChange={setSourceQuery}
            onUploadCompanyChange={setUploadCompanyId}
            onFileUpload={(file) => handleFileUpload(file, false)}
            onCancelPdfUpload={handleCancelPdfUpload}
            onClosePreview={() => setPreview(null)}
            onOpenAnchor={(sid, anc) => {
              if (panelCompanyId) handleOpenAnchor(panelCompanyId, sid, anc);
            }}
            onOpenFullLibrary={(cid) => {
              const mappedTab: LibraryTab =
                panelTab === 'evolution' || panelTab === 'sources' ? panelTab : 'profile';
              handleOpenLibrary(cid ?? null, mappedTab);
            }}
          />
        </>
      ) : (
        <MemoryLibraryWorkspace
          queryService={services.query}
          companies={companies}
          companyCards={companyCards}
          selectedCompanyId={libraryCompanyId}
          activeTab={libraryTab}
          asOf={asOf}
          loading={libraryLoading}
          partialWarning={safeLibraryWarning}
          profile={safeLibraryProfile}
          synthesis={safeLibrarySynthesis}
          events={safeLibraryEvents}
          sources={safeLibrarySources}
          activeEventId={activeEventId}
          selectedSourceId={selectedSourceId}
          highlightedAnchor={highlightedAnchor}
          sourceQuery={sourceQuery}
          uploadCompanyId={uploadCompanyId}
          pdfUploading={pdfUploading}
          preview={preview}
          notice={notice}
          onClearNotice={() => setNotice('')}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onSelectCompany={(cid) => {
            setLibraryCompanyId(cid);
            setAsOf(null);
            setActiveEventId(null);
            setSelectedSourceId('');
            setHighlightedAnchor(null);
          }}
          onChangeTab={setLibraryTab}
          onChangeAsOf={(nextAsOf) => {
            setAsOf(nextAsOf);
            setSelectedMemoryId(null);
            setSelectedRecord(null);
            setActiveEventId(null);
          }}
          onExportProfile={() => void handleExportProfile(libraryCompanyId)}
          onStartChatForCompany={(name) => void handleStartChatForCompany(name)}
          onBackToChat={() => setWorkspaceMode('chat')}
          onOpenMemory={handleOpenMemoryRecord}
          onOpenCompanyMemory={(cid, memId) => void handleOpenCompanyMemory(cid, memId)}
          onOpenMemoryVersion={(memId, ver) => {
            if (libraryCompanyId) void handleOpenMemoryVersion(libraryCompanyId, memId, ver);
          }}
          onSelectEvent={setActiveEventId}
          onSelectSource={(sid) => {
            setSelectedSourceId(sid);
            setHighlightedAnchor(null);
          }}
          onSourceQueryChange={setSourceQuery}
          onUploadCompanyChange={setUploadCompanyId}
          onFileUpload={(file) => handleFileUpload(file, false)}
          onCancelPdfUpload={handleCancelPdfUpload}
          onClosePreview={() => setPreview(null)}
          onOpenAnchor={(sid, anc) => {
            if (libraryCompanyId) handleOpenAnchor(libraryCompanyId, sid, anc);
          }}
        />
      )}

      {selectedRecord && drawerCompanyId && (
        <MemoryDetailDrawer
          companyId={drawerCompanyId}
          record={selectedRecord}
          versionIndex={versionIndex}
          asOf={asOf}
          resolveAnchor={(anchor) => resolveAnchorFromSources(drawerSources, anchor)}
          onSelectVersion={setVersionIndex}
          onClose={() => {
            drawerRequestIdRef.current += 1;
            setSelectedMemoryId(null);
            setSelectedRecord(null);
          }}
          onOpenAnchor={(sid, anc) => handleOpenAnchor(drawerCompanyId, sid, anc)}
          onCompareEvents={(memId) => {
            const targetEvents = workspaceMode === 'library' ? safeLibraryEvents : safePanelEvents;
            const matched = targetEvents.find((e) => e.memory_id === memId);
            if (matched) setActiveEventId(matched.event_id);
            drawerRequestIdRef.current += 1;
            setSelectedMemoryId(null);
            setSelectedRecord(null);
            if (workspaceMode === 'library') {
              setLibraryTab('evolution');
            } else {
              setPanelTab('evolution');
              if (panelMode === 'collapsed') setPanelMode('regular');
            }
          }}
          onSaveEdit={handleSaveManualEdit}
        />
      )}
    </div>
  );
}

export default App;
