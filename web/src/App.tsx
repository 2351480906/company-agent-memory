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
import { isActiveRisk, TOPIC_MAP } from './services/taxonomy.js';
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

interface CompanyBundle {
  profile: CompanyProfileView | null;
  synthesis: CompanySynthesisView | null;
  events: MemoryEventView[];
  sources: SourceDocumentView[];
}

const EMPTY_BUNDLE: CompanyBundle = {
  profile: null,
  synthesis: null,
  events: [],
  sources: [],
};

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

  // Async query-loaded bundles
  const [panelBundle, setPanelBundle] = useState<CompanyBundle>(EMPTY_BUNDLE);
  const [libraryBundle, setLibraryBundle] = useState<CompanyBundle>(EMPTY_BUNDLE);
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
    void Promise.all([
      services.query.listCompanies(controller.signal),
      services.query.listCompanyCardSummaries(controller.signal),
      services.agent.createPresetSessions(controller.signal),
    ]).then(([compRes, cardsRes, sessRes]) => {
      if (cancelled) return;
      if (compRes.status === 'OK' && compRes.data) setCompanies(compRes.data);
      if (cardsRes.status === 'OK' && cardsRes.data) setCompanyCards(cardsRes.data);
      if (sessRes.status === 'OK' && sessRes.data) {
        setSessions((prev) => {
          const existingIds = new Set(prev.map((s) => s.id));
          const added = sessRes.data!.filter((s) => !existingIds.has(s.id));
          return [...prev, ...added];
        });
      }
    });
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
    void services.query.listCompanyCardSummaries(controller.signal).then((res) => {
      if (!cancelled && res.status === 'OK' && res.data) {
        setCompanyCards(res.data);
      }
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
      return {
        profile: profileRes.status === 'OK' ? (profileRes.data ?? null) : null,
        synthesis: synthesisRes.status === 'OK' ? (synthesisRes.data ?? null) : null,
        events: eventsRes.status === 'OK' ? (eventsRes.data ?? []) : [],
        sources: sourcesRes.status === 'OK' ? (sourcesRes.data ?? []) : [],
      };
    },
    [services],
  );

  // Load Right Panel company bundle asynchronously
  useEffect(() => {
    if (!panelCompanyId) {
      setPanelBundle(EMPTY_BUNDLE);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    void loadCompanyBundle(panelCompanyId, asOf, controller.signal).then((bundle) => {
      if (!cancelled) setPanelBundle(bundle);
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [panelCompanyId, asOf, dataRevision, loadCompanyBundle]);

  // Load Library company bundle asynchronously
  useEffect(() => {
    if (!libraryCompanyId) {
      setLibraryBundle(EMPTY_BUNDLE);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    void loadCompanyBundle(libraryCompanyId, asOf, controller.signal).then((bundle) => {
      if (!cancelled) setLibraryBundle(bundle);
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [libraryCompanyId, asOf, dataRevision, loadCompanyBundle]);

  // Load MemoryDetailDrawer record + as_of-filtered sources asynchronously
  useEffect(() => {
    if (!drawerCompanyId || !selectedMemoryId) {
      setSelectedRecord(null);
      setDrawerSources([]);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    void Promise.all([
      services.query.getMemoryRecord(drawerCompanyId, selectedMemoryId, asOf, controller.signal),
      services.query.listSources(drawerCompanyId, asOf, controller.signal),
    ]).then(([recRes, srcRes]) => {
      if (cancelled) return;
      setSelectedRecord(recRes.status === 'OK' ? (recRes.data ?? null) : null);
      setDrawerSources(srcRes.status === 'OK' ? (srcRes.data ?? []) : []);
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

    if (!isSyncMode) {
      bumpSessionGenerating(targetSessionId, 1);
    }

    const res = await services.agent.runAgentTurn(
      {
        text,
        sessionCompanyIds: activeSession.mentioned_company_ids,
        asOf,
      },
      controller.signal,
    );
    turnAbortMapRef.current.delete(myTurnId);

    if (!mountedRef.current || controller.signal.aborted) {
      if (!isSyncMode && mountedRef.current) bumpSessionGenerating(targetSessionId, -1);
      return;
    }

    if (res.status !== 'OK' || !res.data) {
      if (!isSyncMode) bumpSessionGenerating(targetSessionId, -1);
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

    const turn = res.data;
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

    // Stage 2 (T=recallDelayMs): Reveal assistant reply + unlock input + enter 'updating'
    scheduleTurnTimer(
      myTurnId,
      () => {
        if (!mountedRef.current) return;
        bumpSessionGenerating(targetSessionId, -1);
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
  };

  const handleQuickVerifyCapture = async (
    capture: AutoMemoryCaptureView,
    reviewNote: string,
  ): Promise<string | null> => {
    const res = await services.mutation.confirmMemoryVerification({
      company_id: capture.company_id,
      memory_id: capture.memory_id,
      expected_version: capture.to_version,
      review_note: reviewNote,
      reviewer_id: 'reviewer-local',
      reviewer_label: '研审员（右侧动态卡复核确认）',
    });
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
    setNotice(
      `已依据人工核验记录确认核实 ${capture.memory_id}，生成不可变版本 v${verified.record.current.version}（${verified.event.subtype}）。`,
    );
    return null;
  };

  const handleStartChatForCompany = async (companyName: string) => {
    const next = createEmptySession(sessionSeqRef.current++);
    setSessions((prev) => [next, ...prev]);
    setActiveSessionId(next.id);
    setWorkspaceMode('chat');
    const prompt = `请梳理「${companyName}」当前核心长期记忆与需要重点关注的风险或争议。`;
    const res = await services.agent.runAgentTurn({
      text: prompt,
      sessionCompanyIds: [],
      asOf,
    });
    if (!mountedRef.current || res.status !== 'OK' || !res.data) return;
    const turn = res.data;
    sessionTurnCountRef.current[next.id] = 1;
    setDataRevision((r) => r + 1);
    if (turn.focus_company_id) {
      setPanelCompanyId(turn.focus_company_id);
      setPanelTab('activity');
    }
    setHighlightedMemoryIds(turn.highlighted_memory_ids);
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
  };

  const handleOpenMemoryRecord = (record: MemoryRecordView, idx = 0) => {
    setDrawerCompanyId(record.company_id);
    setSelectedMemoryId(record.memory_id);
    setSelectedRecord(record);
    setVersionIndex(idx);
  };

  const handleOpenCompanyMemory = async (companyId: string, memoryId: string) => {
    const res = await services.query.getMemoryRecord(companyId, memoryId, asOf);
    if (mountedRef.current && res.status === 'OK' && res.data) {
      handleOpenMemoryRecord(res.data, 0);
    }
  };

  const handleOpenMemoryVersion = async (companyId: string, memoryId: string, version: number) => {
    setDrawerCompanyId(companyId);
    const res = await services.query.getMemoryRecord(companyId, memoryId, asOf);
    if (!mountedRef.current || res.status !== 'OK' || !res.data) return;
    const rec = res.data;
    const idx = rec.versions.findIndex((snap) => snap.version === version);
    setSelectedMemoryId(rec.memory_id);
    setVersionIndex(idx >= 0 ? idx : 0);
  };

  const handleOpenAnchor = (companyId: string, sourceId: string, anchor: string) => {
    setSelectedSourceId(sourceId);
    setHighlightedAnchor(anchor);
    setSourceQuery('');
    setSelectedMemoryId(null);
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
    const res = await services.mutation.editMemoryVersion(input);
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
    setNotice(
      `已保存为不可变新版本 ${edited.record.memory_id} / v${edited.record.current.version}（${edited.event.subtype}，历史版本完整保留）。`,
    );
    return null;
  };

  const handleExportProfile = async (targetCompanyId: string | null) => {
    if (!targetCompanyId) return;
    const res = await services.query.buildProfileMarkdown(targetCompanyId, asOf);
    if (res.status !== 'OK' || !res.data) {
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
    setNotice(`正在校验 ${file.name} 是否已存在于数据集...`);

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
            meta: `${data.company_id} · ${data.pages} 页 · ${data.tier}/${data.ocr_mode}`,
          },
          String(data.message || '命中已有数据集，直接复用对应 Markdown（未重复解析）。'),
        );
        return;
      }

      const jobId = typeof data.job_id === 'string' ? data.job_id.trim() : '';
      if (!jobId) {
        setNotice('服务端返回的任务编号缺失，已停止轮询。');
        setPdfUploading(false);
        return;
      }
      setNotice(String(data.message || '数据集未命中，正在后台自动解析 PDF 为 Markdown...'));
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
          if (err instanceof DOMException && err.name === 'AbortError') return;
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
      if (err instanceof DOMException && err.name === 'AbortError') return;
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
            profile={panelBundle.profile}
            synthesis={panelBundle.synthesis}
            events={panelBundle.events}
            sources={panelBundle.sources}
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
              setActiveEventId(null);
              setSelectedSourceId('');
              setHighlightedAnchor(null);
            }}
            onChangeAsOf={(nextAsOf) => {
              setAsOf(nextAsOf);
              setSelectedMemoryId(null);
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
          profile={libraryBundle.profile}
          synthesis={libraryBundle.synthesis}
          events={libraryBundle.events}
          sources={libraryBundle.sources}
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
          onClose={() => setSelectedMemoryId(null)}
          onOpenAnchor={(sid, anc) => handleOpenAnchor(drawerCompanyId, sid, anc)}
          onCompareEvents={(memId) => {
            const targetEvents = workspaceMode === 'library' ? libraryBundle.events : panelBundle.events;
            const matched = targetEvents.find((e) => e.memory_id === memId);
            if (matched) setActiveEventId(matched.event_id);
            setSelectedMemoryId(null);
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
