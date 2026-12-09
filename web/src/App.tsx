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
  ServiceResult,
  SourceDocumentView,
  WorkbenchServices,
} from './services/memory-client.js';
import { resolveAnchorFromSources } from './services/source-provenance.js';
import {
  fetchJsonWithTimeout,
  formatHttpError,
  PDF_POLL_CONFIG,
  RequestTimeoutError,
  type LocalPreviewState,
} from './services/pdf-upload.js';
import { EVENT_SUBTYPE_LABELS, isActiveRisk, TOPIC_MAP } from './services/taxonomy.js';
import { compareUtcTimestamps, isTimestampAtOrBefore } from './services/validation.js';
import { LeftSessionSidebar } from './components/LeftSessionSidebar.js';
import { ChatWorkspace } from './components/ChatWorkspace.js';
import { RightMemoryPanel, type PanelMode, type PanelTab } from './components/RightMemoryPanel.js';
import { MemoryLibraryWorkspace, type LibraryTab } from './components/MemoryLibraryWorkspace.js';
import { MemoryDetailDrawer } from './components/MemoryDetailDrawer.js';
import type { SourceKindFilter } from './components/SourceProvenanceView.js';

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
  turn: Partial<TurnExecutionResult> | undefined,
  companies: CompanyOverview[],
  errorMessage?: string,
  previousTrace?: LiveMemoryTraceView,
): LiveMemoryTraceView {
  const companyNameOf = (cid: string) => companies.find((c) => c.company_id === cid)?.name ?? cid;
  const companyNames = Array.isArray(turn?.detected_company_ids)
    ? turn.detected_company_ids.map(companyNameOf)
    : (previousTrace?.company_names ?? []);
  const captures = Array.isArray(turn?.assistant_message?.auto_captures)
    ? turn.assistant_message.auto_captures
    : (previousTrace?.captures ?? []);
  const capture = captures[0];

  const hasRecalledField = Array.isArray(turn?.assistant_message?.recalled_memories);
  const hasSynthesisRefsField = Array.isArray(turn?.assistant_message?.synthesis_refs);

  let recalledItems: LiveRecalledItemView[];
  if (hasRecalledField && turn!.assistant_message!.recalled_memories!.length > 0) {
    recalledItems = [];
    for (const rec of turn!.assistant_message!.recalled_memories!) {
      const matchingCapture = captures.find(
        (item) => item.company_id === rec.company_id && item.memory_id === rec.memory_id,
      );
      const snap =
        matchingCapture?.from_version && rec.current.version === matchingCapture.to_version
          ? (rec.versions.find((version) => version.version === matchingCapture.from_version) ?? rec.current)
          : rec.current;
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
  } else if (hasSynthesisRefsField && turn!.assistant_message!.synthesis_refs!.length > 0) {
    recalledItems = [];
    for (const ref of turn!.assistant_message!.synthesis_refs!) {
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
  } else if (hasRecalledField || hasSynthesisRefsField) {
    // R4-04: Explicit empty recall array(s) MUST clear stale recalled items from earlier partial stages
    recalledItems = [];
  } else if (
    (stage === 'done' || stage === 'error') &&
    (turn?.assistant_message?.answer_kind === 'memory_gap' ||
      turn?.assistant_message?.answer_kind === 'retrieval_error')
  ) {
    recalledItems = [];
  } else {
    recalledItems = previousTrace?.recalled_items ?? [];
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
    answer_kind: turn?.assistant_message?.answer_kind ?? previousTrace?.answer_kind,
    company_names: companyNames,
    recalled_items: recalledItems,
    captures,
    event_id: turn?.latest_event_id ?? previousTrace?.event_id,
    partial_warnings: turn?.assistant_message?.partial_warnings ?? previousTrace?.partial_warnings,
    error_message: errorMessage ?? turn?.assistant_message?.error?.message ?? previousTrace?.error_message,
  };
}

function mergeTurnEnvelopeWarning(res: ServiceResult<TurnExecutionResult>): {
  turn: TurnExecutionResult;
  envelopeWarning: string | null;
} {
  const rawTurn = res.data!;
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
  return { turn, envelopeWarning };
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

function resolveInitialWorkspaceMode(): 'chat' | 'library' {
  if (typeof window === 'undefined') return 'chat';
  try {
    const view = new URLSearchParams(window.location.search).get('view');
    return view === 'library' ? 'library' : 'chat';
  } catch {
    return 'chat';
  }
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
  services: WorkbenchServices;
}

function App({ services }: AppProps) {
  const initialSnapshot = useMemo(() => services.getInitialSnapshot?.() ?? null, [services]);

  const [companies, setCompanies] = useState<CompanyOverview[]>(
    () => initialSnapshot?.companies ?? [],
  );
  const [companyCards, setCompanyCards] = useState<CompanyCardSummaryView[]>(
    () => initialSnapshot?.companyCards ?? [],
  );
  const [companyCardsWarning, setCompanyCardsWarning] = useState<string | null>(null);
  const [dataRevision, setDataRevision] = useState(0);

  // Dual-entry synergy: default 'chat' home + Enterprise Memory Library (defaults to Multi-Company Card Wall)
  const [workspaceMode, setWorkspaceMode] = useState<'chat' | 'library'>(resolveInitialWorkspaceMode);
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
  const panelCompanyIdRef = useRef<string | null>(null);
  panelCompanyIdRef.current = panelCompanyId;
  const [asOf, setAsOf] = useState<string | null>(null);
  const asOfRef = useRef<string | null>(null);
  asOfRef.current = asOf;
  const eventPresetCacheRef = useRef(new Map<string, string[]>());
  const [synthesisPendingKey, setSynthesisPendingKey] = useState<string | null>(null);
  const synthesisPendingRef = useRef<string | null>(null);
  const synthesisRequestSeqRef = useRef(0);
  const synthesisAbortRef = useRef<AbortController | null>(null);
  const synthesisContextIdentityRef = useRef('');
  // Monotonic epoch incremented on any as_of / company context switch to invalidate in-flight Agent & drawer queries (Blocker-01)
  const queryContextEpochRef = useRef(0);

  const [highlightedMemoryIds, setHighlightedMemoryIds] = useState<string[]>([]);
  const [pulsedMemoryId, setPulsedMemoryId] = useState<string | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const [latestCaptures, setLatestCaptures] = useState<AutoMemoryCaptureView[]>([]);
  const [turnTracesBySession, setTurnTracesBySession] = useState<Record<string, LiveMemoryTraceView[]>>({});
  // R4-02: Track active generating turn IDs per session so a stale turn can NEVER release a newer turn's busy lock
  const [generatingTurnsBySession, setGeneratingTurnsBySession] = useState<Record<string, number[]>>({});

  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [highlightedAnchor, setHighlightedAnchor] = useState<string | null>(null);
  const [sourceQuery, setSourceQuery] = useState('');
  const [sourceKindFilter, setSourceKindFilter] = useState<SourceKindFilter>('all');
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null);
  const [drawerCompanyId, setDrawerCompanyId] = useState<string | null>(null);
  const [versionIndex, setVersionIndex] = useState(0);

  // Async query-loaded bundles strictly bound to (companyId, asOf) identity (Blocker-01)
  const [panelBundle, setPanelBundle] = useState<CompanyBundle>(() => createEmptyBundle());
  const [libraryBundle, setLibraryBundle] = useState<CompanyBundle>(() => createEmptyBundle());
  const [selectedRecord, setSelectedRecord] = useState<MemoryRecordView | null>(null);
  const [drawerSources, setDrawerSources] = useState<SourceDocumentView[]>([]);
  const [drawerReadWarning, setDrawerReadWarning] = useState<string | null>(null);

  // PDF upload & preview state (integrated from feature/pdf-upload-ui)
  const [preview, setPreview] = useState<LocalPreviewState | null>(null);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [uploadCompanyId, setUploadCompanyId] = useState('');
  const [notice, setNotice] = useState('');

  const pollRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  // Independent sequence guard & abort controller for async drawer memory lookups (Blocker-01, Major-04)
  const drawerRequestIdRef = useRef(0);
  const drawerAbortRef = useRef<AbortController | null>(null);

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
        } else if (compRes.error) {
          setNotice(`企业目录加载失败：${compRes.error.message}`);
        }
        if ((cardsRes.status === 'OK' || cardsRes.status === 'PARTIAL') && cardsRes.data) {
          setCompanyCards(cardsRes.data);
          setCompanyCardsWarning(cardsRes.status === 'PARTIAL'
            ? `企业卡片部分加载：${cardsRes.error?.message ?? '部分企业数据不可用。'}`
            : null);
        } else {
          setCompanyCardsWarning(`企业卡片加载失败：${cardsRes.error?.message ?? cardsRes.status}`);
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
          setCompanyCardsWarning(`企业卡片加载失败：${err instanceof Error ? err.message : '网络或服务请求异常'}`);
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
        if (cancelled) return;
        if ((res.status === 'OK' || res.status === 'PARTIAL') && res.data) {
          setCompanyCards(res.data);
          setCompanyCardsWarning(res.status === 'PARTIAL'
            ? `企业卡片部分加载：${res.error?.message ?? '部分企业数据不可用。'}`
            : null);
        } else {
          setCompanyCardsWarning(`企业卡片加载失败：${res.error?.message ?? res.status}`);
        }
      })
      .catch((error) => {
        if (!cancelled) setCompanyCardsWarning(`企业卡片加载失败：${error instanceof Error ? error.message : '网络或服务请求异常'}`);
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
      // Major-03: Use Promise.allSettled so one rejected query never drops the other 3 fulfilled queries
      const [profileSettled, synthesisSettled, eventsSettled, sourcesSettled] =
        await Promise.allSettled([
          services.query.getCompanyProfile(companyId, cutoff, signal),
          services.query.getCompanySynthesis(companyId, cutoff, undefined, signal),
          services.query.listMemoryEvents(companyId, cutoff, signal),
          services.query.listSources(companyId, cutoff, signal),
        ]);

      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const warnings: string[] = [];
      const extractResult = <T,>(
        label: string,
        settled: PromiseSettledResult<ServiceResult<T>>,
      ): T | null => {
        if (settled.status === 'rejected') {
          if (!isAbortError(settled.reason)) {
            const msg = settled.reason instanceof Error ? settled.reason.message : '网络或服务请求异常';
            warnings.push(`${label}请求失败（${msg}）`);
          }
          return null;
        }
        const res = settled.value;
        if (res.status === 'PARTIAL') {
          warnings.push(`${label}仅部分返回（${res.error?.message ?? '部分通道降级'}）`);
          return res.data ?? null;
        }
        if (res.status === 'OK') {
          return res.data ?? null;
        }
        if (res.status !== 'NO_MATCH') {
          warnings.push(`${label}加载异常（${res.error?.message ?? res.status}）`);
        }
        return null;
      };

      const profileResult = extractResult('企业画像', profileSettled);
      const synthesis = extractResult('综合观察', synthesisSettled);
      const events = extractResult('版本演进', eventsSettled) ?? [];
      const sources = extractResult('原始出处', sourcesSettled) ?? [];
      // Keep curated major milestone presets clean in interactive demo mode;
      // in readOnlyResearch (live backend) or when no curated historical presets exist, populate from events.
      const shouldMergeEventPresets =
        Boolean(services.readOnlyResearch) ||
        !profileResult?.company.as_of_presets.some((preset) => preset.value !== null);
      if (cutoff === null && profileResult && shouldMergeEventPresets) {
        eventPresetCacheRef.current.set(
          companyId,
          [...new Set(events.map((event) => event.changed_at))].sort((a, b) =>
            compareUtcTimestamps(b, a),
          ),
        );
      }
      const cachedEventTimes = shouldMergeEventPresets
        ? eventPresetCacheRef.current.get(companyId)
        : undefined;
      const visibleCachedEventTimes =
        cachedEventTimes && cutoff !== null
          ? cachedEventTimes.filter((value) => isTimestampAtOrBefore(value, cutoff))
          : cachedEventTimes;
      const profile = profileResult && visibleCachedEventTimes && visibleCachedEventTimes.length > 0
        ? {
            ...profileResult,
            company: {
              ...profileResult.company,
              as_of_presets: (() => {
                const presets = new Map(
                  profileResult.company.as_of_presets
                    .filter((preset) => cutoff === null || preset.value === null || isTimestampAtOrBefore(preset.value, cutoff))
                    .map((preset) => [preset.value, preset]),
                );
                for (const value of visibleCachedEventTimes) {
                  if (!presets.has(value)) {
                    presets.set(value, {
                      value,
                      label: value,
                      description: `截至 ${value} 的已发布历史`,
                    });
                  }
                }
                return [...presets.values()].sort((a, b) => {
                  if (a.value === null) return -1;
                  if (b.value === null) return 1;
                  return compareUtcTimestamps(b.value, a.value);
                });
              })(),
            },
          }
        : profileResult;

      return {
        companyId,
        asOf: cutoff,
        loading: false,
        partialWarning: warnings.length > 0 ? warnings.join('；') : null,
        profile,
        synthesis,
        events,
        sources,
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

  useEffect(() => {
    const identity = `${panelCompanyId ?? ''}|${libraryCompanyId ?? ''}|${asOf ?? ''}`;
    if (synthesisContextIdentityRef.current && synthesisContextIdentityRef.current !== identity) {
      synthesisRequestSeqRef.current += 1;
      synthesisAbortRef.current?.abort();
      synthesisAbortRef.current = null;
      synthesisPendingRef.current = null;
      setSynthesisPendingKey(null);
    }
    synthesisContextIdentityRef.current = identity;
  }, [panelCompanyId, libraryCompanyId, asOf]);

  // Load MemoryDetailDrawer record + as_of-filtered sources asynchronously with context & sequence guard (Blocker-01, Major-04)
  useEffect(() => {
    if (!drawerCompanyId || !selectedMemoryId) {
      setSelectedRecord(null);
      setDrawerSources([]);
      setDrawerReadWarning(null);
      return;
    }
    const controller = new AbortController();
    const reqId = drawerRequestIdRef.current;
    const effectAsOf = asOf;
    const effectEpoch = queryContextEpochRef.current;
    let cancelled = false;
    setSelectedRecord(null);
    setDrawerSources([]);
    setDrawerReadWarning(null);
    void Promise.allSettled([
      services.query.getMemoryRecord(drawerCompanyId, selectedMemoryId, effectAsOf, controller.signal),
      services.query.listSources(drawerCompanyId, effectAsOf, controller.signal),
    ]).then(([recSettled, srcSettled]) => {
      if (
        cancelled ||
        reqId !== drawerRequestIdRef.current ||
        queryContextEpochRef.current !== effectEpoch ||
        asOfRef.current !== effectAsOf
      ) {
        return;
      }
      const warnings: string[] = [];
      let recordLoaded = false;
      if (recSettled.status === 'fulfilled') {
        const recRes = recSettled.value;
        const record = recRes.status === 'OK' || recRes.status === 'PARTIAL' ? (recRes.data ?? null) : null;
        setSelectedRecord(record);
        recordLoaded = record !== null;
        if (recRes.status === 'PARTIAL') warnings.push(`记忆历史部分缺失：${recRes.error?.message ?? '读取不完整'}`);
        else if (recRes.status !== 'OK') warnings.push(`记忆详情读取失败：${recRes.error?.message ?? recRes.status}`);
      } else if (!isAbortError(recSettled.reason)) {
        warnings.push(recSettled.reason instanceof Error ? `记忆详情加载失败：${recSettled.reason.message}` : '记忆详情加载失败。');
      }
      if (srcSettled.status === 'fulfilled') {
        const srcRes = srcSettled.value;
        setDrawerSources(
          srcRes.status === 'OK' || srcRes.status === 'PARTIAL' ? (srcRes.data ?? []) : [],
        );
        if (srcRes.status === 'PARTIAL') warnings.push(`来源目录部分缺失：${srcRes.error?.message ?? '读取不完整'}`);
        else if (srcRes.status !== 'OK') warnings.push(`来源目录读取失败：${srcRes.error?.message ?? srcRes.status}`);
      } else if (!isAbortError(srcSettled.reason)) {
        setDrawerSources([]);
        warnings.push(srcSettled.reason instanceof Error ? `来源目录加载失败：${srcSettled.reason.message}` : '来源目录加载失败。');
      }
      setDrawerReadWarning(warnings.length ? warnings.join('；') : null);
      if (!recordLoaded && warnings.length) setNotice(warnings.join('；'));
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
  const isGeneratingTurn = (generatingTurnsBySession[activeSession.id]?.length ?? 0) > 0;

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
  const panelSynthesisPending = Boolean(
    panelCompanyId && synthesisPendingKey === `${panelCompanyId}::${asOf ?? 'current'}`,
  );
  const librarySynthesisPending = Boolean(
    libraryCompanyId && synthesisPendingKey === `${libraryCompanyId}::${asOf ?? 'current'}`,
  );

  const upsertSessionTrace = (
    sessionId: string,
    turnId: number,
    nextOrUpdater: LiveMemoryTraceView | ((prev: LiveMemoryTraceView | undefined) => LiveMemoryTraceView),
  ) => {
    setTurnTracesBySession((prev) => {
      const list = prev[sessionId] ?? [];
      const existing = list.find((t) => t.turn_id === turnId);
      const nextTrace =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(existing) : nextOrUpdater;
      const updated = existing
        ? list.map((t) => (t.turn_id === turnId ? nextTrace : t))
        : [nextTrace, ...list];
      return { ...prev, [sessionId]: updated };
    });
  };

  // Blocker-01 & R4-01: Unified context invalidation on as_of or company focus switch
  const invalidateDrawerRequests = () => {
    drawerRequestIdRef.current += 1;
    drawerAbortRef.current?.abort();
    drawerAbortRef.current = null;
  };

  const cancelInFlightTurnsForContextSwitch = (
    cancelMessage = '上下文已切换，原查询已取消。',
  ) => {
    clearAllTurnWork();
    setGeneratingTurnsBySession({});
    setTurnTracesBySession((prev) => {
      let changed = false;
      const next: Record<string, LiveMemoryTraceView[]> = {};
      for (const [sid, list] of Object.entries(prev)) {
        next[sid] = list.map((trace) => {
          if (trace.stage === 'recalling' || trace.stage === 'updating') {
            changed = true;
            return {
              ...trace,
              stage: 'cancelled' as const,
              decision: 'PENDING' as const,
              error_message: cancelMessage,
            };
          }
          return trace;
        });
      }
      return changed ? next : prev;
    });
  };

  // Major-01: Single unified reset for all provenance source view states on any context switch
  const resetSourceViewState = () => {
    setSourceKindFilter('all');
    setSelectedSourceId('');
    setHighlightedAnchor(null);
    setSourceQuery('');
  };

  const applyContextSwitch = (
    nextAsOf: string | null,
    opts?: { forceBumpEpoch?: boolean; keepDrawer?: boolean; cancelMessage?: string },
  ) => {
    const asOfChanged = nextAsOf !== asOfRef.current;
    const shouldInvalidateContext = asOfChanged || Boolean(opts?.forceBumpEpoch);
    if (!opts?.keepDrawer) {
      invalidateDrawerRequests();
      setSelectedMemoryId(null);
      setSelectedRecord(null);
      setActiveEventId(null);
    }
    if (asOfChanged) {
      asOfRef.current = nextAsOf;
      setAsOf(nextAsOf);
    }
    // R4-01 & PR19 Major-01: Bind turn cancellation and source view state reset directly to epoch increment
    if (shouldInvalidateContext) {
      resetSourceViewState();
      queryContextEpochRef.current += 1;
      synthesisRequestSeqRef.current += 1;
      synthesisAbortRef.current?.abort();
      synthesisAbortRef.current = null;
      synthesisPendingRef.current = null;
      setSynthesisPendingKey(null);
      cancelInFlightTurnsForContextSwitch(
        opts?.cancelMessage ??
          (asOfChanged ? '历史时点已切换，原查询已取消。' : '企业上下文已切换，原查询已取消。'),
      );
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      queryContextEpochRef.current += 1;
      invalidateDrawerRequests();
      clearAllTurnWork();
      if (pollRef.current !== null) {
        window.clearTimeout(pollRef.current);
        pollRef.current = null;
      }
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = null;
      }
      abortRef.current?.abort();
      abortRef.current = null;
      synthesisRequestSeqRef.current += 1;
      synthesisAbortRef.current?.abort();
      synthesisAbortRef.current = null;
      synthesisPendingRef.current = null;
    };
  }, []);

  // R4-02: Turn-scoped generating ownership (idempotent per turnId; stale turns cannot affect newer turns)
  const addGeneratingTurn = (sessionId: string, turnId: number) => {
    setGeneratingTurnsBySession((prev) => {
      const list = prev[sessionId] ?? [];
      if (list.includes(turnId)) return prev;
      return { ...prev, [sessionId]: [...list, turnId] };
    });
  };

  const removeGeneratingTurn = (sessionId: string, turnId: number) => {
    setGeneratingTurnsBySession((prev) => {
      const list = prev[sessionId];
      if (!list || !list.includes(turnId)) return prev;
      const remaining = list.filter((id) => id !== turnId);
      if (remaining.length === 0) {
        const copy = { ...prev };
        delete copy[sessionId];
        return copy;
      }
      return { ...prev, [sessionId]: remaining };
    });
  };

  const handleNewChat = () => {
    invalidateDrawerRequests();
    resetSourceViewState();
    setSelectedMemoryId(null);
    setSelectedRecord(null);
    setActiveEventId(null);
    const next = createEmptySession(sessionSeqRef.current++);
    setSessions((prev) => [next, ...prev]);
    setActiveSessionId(next.id);
    activeSessionIdRef.current = next.id;
    setWorkspaceMode('chat');
    panelCompanyIdRef.current = null;
    setPanelCompanyId(null);
    setPanelTab('activity');
    setHighlightedMemoryIds([]);
    setLatestCaptures([]);
    setNotice('');
    setMobileNavOpen(false);
  };

  const handleOpenLibrary = (targetCompanyId: string | null = null, nextTab?: LibraryTab) => {
    setLibraryCompanyId(targetCompanyId);
    if (nextTab) setLibraryTab(nextTab);
    applyContextSwitch(null, {
      forceBumpEpoch: true,
      cancelMessage: '视图上下文已切换，原查询已取消。',
    });
    setWorkspaceMode('library');
    setNotice('');
    setMobileNavOpen(false);
  };

  const applyLocalDatasetReload = useCallback(async () => {
    clearAllTurnWork();
    invalidateDrawerRequests();
    eventPresetCacheRef.current.clear();
    setGeneratingTurnsBySession({});
    setTurnTracesBySession({});
    setLatestCaptures([]);
    setHighlightedMemoryIds([]);
    setPulsedMemoryId(null);
    setSelectedMemoryId(null);
    setSelectedRecord(null);
    setDrawerCompanyId(null);
    setActiveEventId(null);
    setSelectedSourceId('');
    setHighlightedAnchor(null);
    setLibraryCompanyId(null);
    panelCompanyIdRef.current = null;
    setPanelCompanyId(null);
    asOfRef.current = null;
    setAsOf(null);
    queryContextEpochRef.current += 1;
    setPanelBundle(createEmptyBundle());
    setLibraryBundle(createEmptyBundle());

    const snapshot = services.getInitialSnapshot?.();
    if (snapshot) {
      setCompanies(snapshot.companies);
      setCompanyCards(snapshot.companyCards);
      setCompanyCardsWarning(null);
      const freshSession = createEmptySession(sessionSeqRef.current++);
      setSessions([freshSession, ...snapshot.presetSessions]);
      setActiveSessionId(freshSession.id);
      activeSessionIdRef.current = freshSession.id;
    } else {
      const [compRes, cardsRes, sessRes] = await Promise.all([
        services.query.listCompanies(),
        services.query.listCompanyCardSummaries(),
        services.agent.createPresetSessions(),
      ]);
      if (compRes.data) setCompanies(compRes.data);
      if (cardsRes.data) setCompanyCards(cardsRes.data);
      const freshSession = createEmptySession(sessionSeqRef.current++);
      setSessions([freshSession, ...(sessRes.data ?? [])]);
      setActiveSessionId(freshSession.id);
      activeSessionIdRef.current = freshSession.id;
    }

    setDataRevision((rev) => rev + 1);
  }, [services]);

  // Dev-only auto-load when Vite demo dev server is explicitly started with LOCAL_SIMULATION_FILE
  useEffect(() => {
    if (!import.meta.env.DEV || import.meta.env.MODE === 'test' || !services.localSimulation) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const reportLoadFailure = (reason: string) => {
      if (cancelled) return;
      console.error(`[local-simulation] ${reason}`);
      setNotice(`本地数据包加载失败（已继续使用默认演示数据）：${reason}`);
    };
    void fetch('/__local_sim_bundle.json', {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (cancelled) return;
        const simStatus = res.headers.get('x-local-simulation-status');
        // 404 with explicit unconfigured header (or route absent in non-demo mode) -> quiet default demo mode
        if (res.status === 404 && (simStatus === 'unconfigured' || simStatus === null)) {
          return;
        }
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const errJson = (await res.json()) as { message?: string };
            if (typeof errJson?.message === 'string' && errJson.message.trim()) {
              detail = errJson.message.trim();
            }
          } catch {
            // Keep HTTP status detail
          }
          reportLoadFailure(detail);
          return;
        }
        const contentType = res.headers.get('content-type') ?? '';
        if (!contentType.includes('application/json')) {
          reportLoadFailure(`返回内容类型不是 JSON（${contentType || '未知'}）`);
          return;
        }
        const text = await res.text();
        if (cancelled) return;
        const sourceHeader = res.headers.get('x-local-simulation-file');
        const sourceName = sourceHeader ? decodeURIComponent(sourceHeader) : undefined;
        const loaded = await services.localSimulation!.loadFromJsonText(text, sourceName);
        if (cancelled) return;
        if (loaded.status === 'OK' && loaded.data) {
          await applyLocalDatasetReload();
        } else {
          reportLoadFailure(loaded.error?.message ?? `校验返回状态 ${loaded.status}`);
        }
      })
      .catch((err) => {
        if (cancelled || isAbortError(err)) return;
        reportLoadFailure(err instanceof Error ? err.message : '网络或文件读取异常');
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [services, applyLocalDatasetReload]);

  const handleSelectSession = (sessionId: string) => {
    invalidateDrawerRequests();
    resetSourceViewState();
    setSelectedMemoryId(null);
    setSelectedRecord(null);
    setActiveEventId(null);
    setWorkspaceMode('chat');
    setActiveSessionId(sessionId);
    activeSessionIdRef.current = sessionId;
    setMobileNavOpen(false);
    const target = sessions.find((s) => s.id === sessionId);
    if (target && target.mentioned_company_ids.length > 0) {
      const nextCid = target.mentioned_company_ids[0]!;
      panelCompanyIdRef.current = nextCid;
      setPanelCompanyId(nextCid);
      const lastAssistant = [...target.messages].reverse().find((m) => m.role === 'assistant');
      setHighlightedMemoryIds(lastAssistant?.recalled_memories?.map((m) => m.memory_id) ?? []);
      setLatestCaptures(lastAssistant?.auto_captures ?? []);
      setPanelTab('activity');
    } else {
      panelCompanyIdRef.current = null;
      setPanelCompanyId(null);
      setHighlightedMemoryIds([]);
      setLatestCaptures([]);
    }
    setNotice('');
  };

  // R4-02 & R4-03: Unified turn execution shared by handleSendMessage and handleStartChatForCompany
  const executeAgentTurn = async (params: {
    sessionId: string;
    text: string;
    sessionCompanyIds: string[];
    existingUserMessageCount: number;
    conversationHistory?: Array<{ role: 'user' | 'assistant'; text: string }>;
    fixedSessionTitle?: string;
    errorNoticePrefix?: string;
  }) => {
    const {
      sessionId: targetSessionId,
      text,
      sessionCompanyIds,
      existingUserMessageCount,
      conversationHistory,
      fixedSessionTitle,
      errorNoticePrefix = '服务调用异常',
    } = params;
    const myTurnId = ++turnSeqRef.current;
    const requestAsOf = asOfRef.current;
    const requestEpoch = queryContextEpochRef.current;

    // Monotonic per-session turn number (allocated synchronously before await so overlapping turns never collide)
    const priorTurnCount =
      sessionTurnCountRef.current[targetSessionId] ??
      Math.max((turnTracesBySession[targetSessionId] ?? []).length, existingUserMessageCount);
    const turnNumber = priorTurnCount + 1;
    sessionTurnCountRef.current[targetSessionId] = turnNumber;

    const controller = new AbortController();
    turnAbortMapRef.current.set(myTurnId, controller);

    const isStaleContext = () =>
      !mountedRef.current ||
      controller.signal.aborted ||
      queryContextEpochRef.current !== requestEpoch ||
      asOfRef.current !== requestAsOf;

    const { recallDelayMs, updateDelayMs } = TURN_ANIMATION_CONFIG;
    const isProductionMode = services.mode === 'production';
    const useDemoAnimation = !isProductionMode && (recallDelayMs > 0 || updateDelayMs > 0);
    const shouldAutoOpenDesktop = typeof window === 'undefined' || window.innerWidth > 860;

    // R4-02 & R4-03: Always lock session generating state by turnId while runAgentTurn is in flight
    let generatingReleased = false;
    const releaseGeneratingOnce = () => {
      if (generatingReleased) return;
      generatingReleased = true;
      if (mountedRef.current) removeGeneratingTurn(targetSessionId, myTurnId);
    };

    addGeneratingTurn(targetSessionId, myTurnId);

    // Major-02 & R4-03: In production mode, onStage is the sole stage driver for ALL chat entry points
    if (isProductionMode) {
      if (activeSessionIdRef.current === targetSessionId) {
        setPanelTab('activity');
        if (shouldAutoOpenDesktop && panelMode === 'collapsed') {
          setPanelMode('regular');
        }
      }
      upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
        buildLiveMemoryTrace(myTurnId, turnNumber, text, 'recalling', undefined, companies, undefined, prev),
      );
    }

    const resolveSessionTitle = (sess: ChatSessionView) => {
      if (fixedSessionTitle) return fixedSessionTitle;
      return sess.messages.length === 0 ? (text.length > 22 ? `${text.slice(0, 22)}…` : text) : sess.title;
    };

    let handedOffToTimer = false;
    try {
      const res = await services.agent.runAgentTurn(
        {
          text,
          sessionCompanyIds,
          asOf: requestAsOf,
          conversationHistory,
          // Major-02 & R4-03: Wire stage callback so real streaming/multi-step Agent adapters drive UI stages directly
          onStage: isProductionMode
            ? (stage, partial) => {
                if (isStaleContext()) return;
                if (activeSessionIdRef.current === targetSessionId) {
                  if (partial?.focus_company_id) {
                    if (partial.focus_company_id !== panelCompanyIdRef.current) {
                      resetSourceViewState();
                      panelCompanyIdRef.current = partial.focus_company_id;
                    }
                    setPanelCompanyId(partial.focus_company_id);
                    setLibraryCompanyId(partial.focus_company_id);
                  }
                  if (Array.isArray(partial?.highlighted_memory_ids)) {
                    setHighlightedMemoryIds(partial.highlighted_memory_ids);
                  }
                }
                upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
                  buildLiveMemoryTrace(
                    myTurnId,
                    turnNumber,
                    text,
                    stage,
                    partial,
                    companies,
                    undefined,
                    prev,
                  ),
                );
              }
            : undefined,
        },
        controller.signal,
      );

      if (isStaleContext()) {
        return;
      }

      // Major-03: Accept BOTH OK and PARTIAL when data is returned (never discard valid PARTIAL data!)
      const hasUsableTurnData = (res.status === 'OK' || res.status === 'PARTIAL' || res.status === 'NO_MATCH') && Boolean(res.data);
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
        upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
          buildLiveMemoryTrace(myTurnId, turnNumber, text, 'error', fallbackTurn, companies, errMsg, prev),
        );
        setSessions((prev) =>
          prev.map((sess) =>
            sess.id === targetSessionId
              ? {
                  ...sess,
                  title: resolveSessionTitle(sess),
                  updated_at: '刚刚',
                  messages: [...sess.messages, fallbackTurn.user_message, fallbackTurn.assistant_message],
                }
              : sess,
          ),
        );
        setNotice(errMsg);
        return;
      }

      const { turn, envelopeWarning } = mergeTurnEnvelopeWarning(res);
      if (envelopeWarning) {
        setNotice(`部分结果提示：${envelopeWarning}`);
      }

      const nextCaptures = turn.assistant_message.auto_captures ?? [];
      const isErrorTurn = turn.assistant_message.answer_kind === 'retrieval_error';
      const terminalStage: TurnPipelineStage = isErrorTurn ? 'error' : 'done';

      setDataRevision((r) => r + 1);
      if (activeSessionIdRef.current === targetSessionId) {
        if (turn.focus_company_id) {
          if (turn.focus_company_id !== panelCompanyIdRef.current) {
            resetSourceViewState();
            panelCompanyIdRef.current = turn.focus_company_id;
          }
          setPanelCompanyId(turn.focus_company_id);
          setLibraryCompanyId(turn.focus_company_id);
        }
        if (shouldAutoOpenDesktop && panelMode === 'collapsed') {
          setPanelMode('regular');
        }
      }

      // Direct finalize path: ALWAYS used in production mode (no demo timer overwrite!) and in zero-delay demo tests
      if (isProductionMode || !useDemoAnimation) {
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
        upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
          buildLiveMemoryTrace(myTurnId, turnNumber, text, terminalStage, turn, companies, undefined, prev),
        );
        setSessions((prev) =>
          prev.map((sess) => {
            if (sess.id !== targetSessionId) return sess;
            const mergedCompanies = Array.from(
              new Set([...sess.mentioned_company_ids, ...turn.detected_company_ids]),
            );
            return {
              ...sess,
              title: resolveSessionTitle(sess),
              updated_at: '刚刚',
              mentioned_company_ids: mergedCompanies,
              // R4-03: Always append non-destructively so interleaved turns can never overwrite prior messages
              messages: [...sess.messages, turn.user_message, turn.assistant_message],
            };
          }),
        );
        return;
      }

      // Demo-only two-phase timer animation (sending Turn 2 while Turn 1 is updating NEVER cancels Turn 1!)
      if (activeSessionIdRef.current === targetSessionId) {
        setPanelTab('activity');
        setHighlightedMemoryIds(turn.highlighted_memory_ids);
      }
      upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
        buildLiveMemoryTrace(myTurnId, turnNumber, text, 'recalling', turn, companies, undefined, prev),
      );

      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== targetSessionId) return sess;
          const mergedCompanies = Array.from(
            new Set([...sess.mentioned_company_ids, ...turn.detected_company_ids]),
          );
          return {
            ...sess,
            title: resolveSessionTitle(sess),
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
          if (isStaleContext()) {
            releaseGeneratingOnce();
            return;
          }
          releaseGeneratingOnce();
          upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
            buildLiveMemoryTrace(
              myTurnId,
              turnNumber,
              text,
              isErrorTurn ? 'error' : 'updating',
              turn,
              companies,
              undefined,
              prev,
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
              if (isStaleContext()) return;
              if (activeSessionIdRef.current === targetSessionId) {
                setLatestCaptures(nextCaptures);
                if (turn.latest_event_id) {
                  setActiveEventId(turn.latest_event_id);
                }
                if (turn.assistant_message.answer_kind === 'company_synthesis') {
                  setPanelTab('profile');
                }
              }
              upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
                buildLiveMemoryTrace(myTurnId, turnNumber, text, 'done', turn, companies, undefined, prev),
              );
            },
            updateDelayMs,
          );
        },
        recallDelayMs,
      );
    } catch (err) {
      if (!mountedRef.current) return;
      if (
        isAbortError(err) ||
        queryContextEpochRef.current !== requestEpoch ||
        asOfRef.current !== requestAsOf
      ) {
        upsertSessionTrace(targetSessionId, myTurnId, (prev) => {
          if (!prev && !isProductionMode) {
            return buildLiveMemoryTrace(
              myTurnId,
              turnNumber,
              text,
              'cancelled',
              undefined,
              companies,
              '上下文已切换或请求已取消。',
            );
          }
          if (prev?.stage === 'cancelled') return prev;
          return buildLiveMemoryTrace(
            myTurnId,
            turnNumber,
            text,
            'cancelled',
            undefined,
            companies,
            '上下文已切换或请求已取消。',
            prev,
          );
        });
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
          text: `${errorNoticePrefix}：${errMsg}。\n为避免误判，系统未将本次失败归类为「长期记忆缺口」。`,
        },
        detected_company_ids: [],
        focus_company_id: null,
        suggested_panel_tab: 'activity',
        highlighted_memory_ids: [],
      };
      upsertSessionTrace(targetSessionId, myTurnId, (prev) =>
        buildLiveMemoryTrace(myTurnId, turnNumber, text, 'error', errorTurn, companies, errMsg, prev),
      );
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id === targetSessionId
            ? {
                ...sess,
                title: resolveSessionTitle(sess),
                updated_at: '刚刚',
                messages: [...sess.messages, errorTurn.user_message, errorTurn.assistant_message],
              }
            : sess,
        ),
      );
      setNotice(`${errorNoticePrefix}：${errMsg}`);
    } finally {
      turnAbortMapRef.current.delete(myTurnId);
      if (!handedOffToTimer) {
        releaseGeneratingOnce();
      }
    }
  };

  const handleSendMessage = async (text: string) => {
    await executeAgentTurn({
      sessionId: activeSession.id,
      text,
      sessionCompanyIds: activeSession.mentioned_company_ids,
      existingUserMessageCount: activeSession.messages.filter((m) => m.role === 'user').length,
      conversationHistory: activeSession.messages
        .slice(-8)
        .map(({ role, text: messageText }) => ({ role, text: messageText })),
    });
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
      // Major-03: In V1.3, commit returning PARTIAL with valid data means the write succeeded (e.g. indexes_pending)
      if ((res.status !== 'OK' && res.status !== 'PARTIAL') || !res.data) {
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
      const partialSuffix =
        res.status === 'PARTIAL'
          ? ` 提示：${res.error?.message ?? '部分索引待同步恢复。'}`
          : '';
      setNotice(
        `已依据人工核验记录确认核实 ${capture.memory_id}，生成不可变版本 v${verified.record.current.version}（${subtypeLabel}）。${partialSuffix}`,
      );
      return null;
    } catch (err) {
      const msg = err instanceof Error ? `核实提交异常：${err.message}` : '核实提交异常，请稍后重试。';
      if (mountedRef.current) setNotice(msg);
      return msg;
    }
  };

  const handleStartChatForCompany = async (companyName: string) => {
    invalidateDrawerRequests();
    resetSourceViewState();
    setSelectedMemoryId(null);
    setSelectedRecord(null);
    setActiveEventId(null);
    const next: ChatSessionView = {
      ...createEmptySession(sessionSeqRef.current++),
      title: `${companyName} · 专项研审对话`,
    };
    setSessions((prev) => [next, ...prev]);
    setActiveSessionId(next.id);
    activeSessionIdRef.current = next.id;
    setWorkspaceMode('chat');
    const prompt = `请梳理「${companyName}」当前核心长期记忆与需要重点关注的风险或争议。`;
    await executeAgentTurn({
      sessionId: next.id,
      text: prompt,
      sessionCompanyIds: [],
      existingUserMessageCount: 0,
      fixedSessionTitle: next.title,
      errorNoticePrefix: '启动专项对话失败',
    });
  };

  const handleOpenMemoryRecord = (record: MemoryRecordView, idx = 0) => {
    invalidateDrawerRequests();
    setDrawerReadWarning(null);
    setDrawerCompanyId(record.company_id);
    setSelectedMemoryId(record.memory_id);
    setSelectedRecord(record);
    setVersionIndex(idx);
  };

  const handleOpenCompanyMemory = async (companyId: string, memoryId: string) => {
    invalidateDrawerRequests();
    setSelectedRecord(null);
    setDrawerSources([]);
    setDrawerReadWarning(null);
    const reqId = drawerRequestIdRef.current;
    const requestAsOf = asOfRef.current;
    const requestEpoch = queryContextEpochRef.current;
    const controller = new AbortController();
    drawerAbortRef.current = controller;
    try {
      const res = await services.query.getMemoryRecord(companyId, memoryId, requestAsOf, controller.signal);
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        reqId !== drawerRequestIdRef.current ||
        queryContextEpochRef.current !== requestEpoch ||
        asOfRef.current !== requestAsOf
      ) {
        return;
      }
      if ((res.status === 'OK' || res.status === 'PARTIAL') && res.data) {
        setDrawerCompanyId(res.data.company_id);
        setSelectedMemoryId(res.data.memory_id);
        setSelectedRecord(res.data);
        setVersionIndex(0);
        if (res.status === 'PARTIAL' && res.error?.message) {
          setNotice(`部分结果提示：${res.error.message}`);
        }
      } else if (res.error?.message) {
        setNotice(`记忆详情读取失败：${res.error.message}`);
      } else {
        setNotice(`记忆详情读取失败：${res.status}`);
      }
    } catch (err) {
      if (
        mountedRef.current &&
        reqId === drawerRequestIdRef.current &&
        queryContextEpochRef.current === requestEpoch &&
        asOfRef.current === requestAsOf &&
        !isAbortError(err)
      ) {
        setNotice(err instanceof Error ? `记忆详情加载失败：${err.message}` : '记忆详情加载失败。');
      }
    }
  };

  const handleOpenMemoryVersion = async (companyId: string, memoryId: string, version: number) => {
    invalidateDrawerRequests();
    setSelectedRecord(null);
    setDrawerSources([]);
    setDrawerReadWarning(null);
    const reqId = drawerRequestIdRef.current;
    const requestAsOf = asOfRef.current;
    const requestEpoch = queryContextEpochRef.current;
    const controller = new AbortController();
    drawerAbortRef.current = controller;
    try {
      const res = await services.query.getMemoryRecord(companyId, memoryId, requestAsOf, controller.signal);
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        reqId !== drawerRequestIdRef.current ||
        queryContextEpochRef.current !== requestEpoch ||
        asOfRef.current !== requestAsOf
      ) {
        return;
      }
      if ((res.status === 'OK' || res.status === 'PARTIAL') && res.data) {
        const rec = res.data;
        const idx = rec.versions.findIndex((snap) => snap.version === version);
        setDrawerCompanyId(companyId);
        setSelectedMemoryId(rec.memory_id);
        setSelectedRecord(rec);
        setVersionIndex(idx >= 0 ? idx : 0);
        if (res.status === 'PARTIAL' && res.error?.message) {
          setNotice(`部分结果提示：${res.error.message}`);
        }
      } else if (res.error?.message) {
        setNotice(`记忆详情读取失败：${res.error.message}`);
      } else {
        setNotice(`记忆详情读取失败：${res.status}`);
      }
    } catch (err) {
      if (
        mountedRef.current &&
        reqId === drawerRequestIdRef.current &&
        queryContextEpochRef.current === requestEpoch &&
        asOfRef.current === requestAsOf &&
        !isAbortError(err)
      ) {
        setNotice(err instanceof Error ? `记忆详情加载失败：${err.message}` : '记忆详情加载失败。');
      }
    }
  };

  const handleOpenAnchor = (companyId: string, sourceId: string, anchor: string) => {
    const companyChanged =
      workspaceMode === 'library' ? companyId !== libraryCompanyId : companyId !== panelCompanyId;
    if (companyChanged) {
      applyContextSwitch(asOfRef.current, {
        forceBumpEpoch: true,
        cancelMessage: '企业上下文已切换，原查询已取消。',
      });
    } else {
      invalidateDrawerRequests();
      setSelectedMemoryId(null);
      setSelectedRecord(null);
    }
    setSelectedSourceId(sourceId);
    setHighlightedAnchor(anchor);
    setSourceQuery('');
    setSourceKindFilter('all');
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
      // Major-03: Accept committed PARTIAL responses carrying valid record/event data (e.g. indexes_pending)
      if ((res.status !== 'OK' && res.status !== 'PARTIAL') || !res.data) {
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
      const partialSuffix =
        res.status === 'PARTIAL'
          ? ` 提示：${res.error?.message ?? '部分索引待同步恢复。'}`
          : '';
      setNotice(
        `已保存为不可变新版本 ${edited.record.memory_id} / v${edited.record.current.version}（${subtypeLabel}，历史版本完整保留）。${partialSuffix}`,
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
      setNotice(res.status === 'PARTIAL'
        ? `企业画像 ${filename} 已导出为部分结果：${res.error?.message ?? '数据不完整，请结合正文限定阅读。'}`
        : `企业画像 ${filename} 已导出，包含后端正式画像正文、来源 Memory 版本及信息缺口限定。`);
    } catch (err) {
      if (mountedRef.current) {
        setNotice(err instanceof Error ? `导出画像异常：${err.message}` : '导出画像异常。');
      }
    }
  };

  const handleGenerateSynthesis = async (targetCompanyId: string | null) => {
    if (!targetCompanyId || synthesisPendingRef.current !== null) return;
    const confirmed = window.confirm('按需生成综合观察会将所选企业在当前历史时点可见的正式记忆及引用内容发送给本机可信宿主配置的 Chat Model。云端调用受宿主外发门禁限制，仍须符合组织数据授权政策。仅在已获授权时继续。');
    if (!confirmed || synthesisPendingRef.current !== null) return;
    const cutoff = asOfRef.current;
    const epoch = queryContextEpochRef.current;
    const sequence = ++synthesisRequestSeqRef.current;
    const key = `${targetCompanyId}::${cutoff ?? 'current'}`;
    const controller = new AbortController();
    synthesisPendingRef.current = key;
    synthesisAbortRef.current = controller;
    setSynthesisPendingKey(key);
    const clearOldSynthesis = (prev: CompanyBundle): CompanyBundle => prev.companyId === targetCompanyId && prev.asOf === cutoff
      ? { ...prev, synthesis: null }
      : prev;
    setPanelBundle(clearOldSynthesis);
    setLibraryBundle(clearOldSynthesis);
    const appendWarning = (existing: string | null, message: string) => [...new Set([...(existing?.split('；') ?? []), message].filter(Boolean))].join('；');
    try {
      const result = await services.query.getCompanySynthesis(targetCompanyId, cutoff, '企业综合观察', controller.signal);
      if (!mountedRef.current || controller.signal.aborted || synthesisRequestSeqRef.current !== sequence || queryContextEpochRef.current !== epoch || asOfRef.current !== cutoff) return;
      if ((result.status === 'OK' || result.status === 'PARTIAL') && result.data) {
        const update = (prev: CompanyBundle): CompanyBundle => prev.companyId === targetCompanyId && prev.asOf === cutoff
          ? { ...prev, synthesis: result.data!, partialWarning: result.status === 'PARTIAL' ? appendWarning(prev.partialWarning, result.error?.message ?? '综合观察为部分结果。') : prev.partialWarning }
          : prev;
        setPanelBundle(update);
        setLibraryBundle(update);
      } else {
        const message = result.error?.message ?? `综合观察未生成（${result.status}）。`;
        const update = (prev: CompanyBundle): CompanyBundle => prev.companyId === targetCompanyId && prev.asOf === cutoff
          ? { ...prev, synthesis: null, partialWarning: appendWarning(prev.partialWarning, `综合观察生成失败：${message}`) }
          : prev;
        setPanelBundle(update);
        setLibraryBundle(update);
      }
    } catch (error) {
      if (
        mountedRef.current &&
        !controller.signal.aborted &&
        synthesisRequestSeqRef.current === sequence &&
        queryContextEpochRef.current === epoch &&
        asOfRef.current === cutoff
      ) {
        const message = error instanceof Error ? error.message : '请求异常';
        const update = (prev: CompanyBundle): CompanyBundle => prev.companyId === targetCompanyId && prev.asOf === cutoff
          ? { ...prev, synthesis: null, partialWarning: appendWarning(prev.partialWarning, `综合观察生成失败：${message}`) }
          : prev;
        setPanelBundle(update);
        setLibraryBundle(update);
      }
    } finally {
      if (synthesisRequestSeqRef.current === sequence) {
        synthesisPendingRef.current = null;
        synthesisAbortRef.current = null;
        setSynthesisPendingKey(null);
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
    if (services.attachmentsSupported === false) {
      setNotice('当前本机工作台仅支持只读研究，暂不支持上传或解析资料。');
      return;
    }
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
        librarySupported={services.librarySupported ?? true}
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
            attachmentsSupported={services.attachmentsSupported ?? true}
            readOnlyResearch={services.readOnlyResearch ?? false}
            notice={notice}
            onClearNotice={() => setNotice('')}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onTogglePanel={() => setPanelMode((m) => (m === 'collapsed' ? 'regular' : 'collapsed'))}
            onSendMessage={(text) => void handleSendMessage(text)}
            onUploadFileFromChat={(file) => handleFileUpload(file, true)}
            onCancelPdfUpload={handleCancelPdfUpload}
            onOpenMemoryRecord={(rec) => {
              setPulsedMemoryId(rec.memory_id);
              if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
              pulseTimerRef.current = window.setTimeout(() => {
                setPulsedMemoryId(null);
                pulseTimerRef.current = null;
              }, 1600);
              handleOpenMemoryRecord(rec, 0);
            }}
            onOpenMemoryVersion={(cid, memId, ver) => {
              setPulsedMemoryId(memId);
              if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
              pulseTimerRef.current = window.setTimeout(() => {
                setPulsedMemoryId(null);
                pulseTimerRef.current = null;
              }, 1600);
              void handleOpenMemoryVersion(cid, memId, ver);
            }}
            onFocusCaptureEvent={(cid, eventId) => {
              if (cid !== panelCompanyIdRef.current) {
                panelCompanyIdRef.current = cid;
                applyContextSwitch(asOfRef.current, {
                  forceBumpEpoch: true,
                  cancelMessage: '企业上下文已切换，原查询已取消。',
                });
              } else {
                invalidateDrawerRequests();
                setSelectedMemoryId(null);
                setSelectedRecord(null);
              }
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
            attachmentsSupported={services.attachmentsSupported ?? true}
            partialWarning={safePanelWarning}
            profile={safePanelProfile}
            synthesis={safePanelSynthesis}
            synthesisPending={panelSynthesisPending}
            events={safePanelEvents}
            sources={safePanelSources}
            highlightedMemoryIds={highlightedMemoryIds}
            pulsedMemoryId={pulsedMemoryId}
            latestCaptures={latestCaptures}
            turnTraces={activeTurnTraces}
            activeEventId={activeEventId}
            selectedSourceId={selectedSourceId}
            highlightedAnchor={highlightedAnchor}
            sourceQuery={sourceQuery}
            sourceKindFilter={sourceKindFilter}
            uploadCompanyId={uploadCompanyId}
            pdfUploading={pdfUploading}
            preview={preview}
            onChangeMode={setPanelMode}
            onChangeTab={setPanelTab}
            onSelectCompany={(nextId) => {
              panelCompanyIdRef.current = nextId;
              setPanelCompanyId(nextId);
              if (nextId) setLibraryCompanyId(nextId);
              applyContextSwitch(null, {
                forceBumpEpoch: true,
                cancelMessage: '企业上下文已切换，原查询已取消。',
              });
            }}
            onChangeAsOf={(nextAsOf) => {
              applyContextSwitch(nextAsOf, {
                forceBumpEpoch: true,
                cancelMessage: '历史时点已切换，原查询已取消。',
              });
            }}
            onExportProfile={() => void handleExportProfile(panelCompanyId)}
            onGenerateSynthesis={services.readOnlyResearch ? () => void handleGenerateSynthesis(panelCompanyId) : undefined}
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
            onSourceKindFilterChange={(nextKind) => {
              setSourceKindFilter(nextKind);
              setHighlightedAnchor(null);
            }}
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
          companies={companies}
          companyCards={companyCards}
          companyCardsWarning={companyCardsWarning}
          selectedCompanyId={libraryCompanyId}
          activeTab={libraryTab}
          asOf={asOf}
          loading={libraryLoading}
          attachmentsSupported={services.attachmentsSupported ?? true}
          partialWarning={safeLibraryWarning}
          profile={safeLibraryProfile}
          synthesis={safeLibrarySynthesis}
          synthesisPending={librarySynthesisPending}
          events={safeLibraryEvents}
          sources={safeLibrarySources}
          activeEventId={activeEventId}
          selectedSourceId={selectedSourceId}
          highlightedAnchor={highlightedAnchor}
          sourceQuery={sourceQuery}
          sourceKindFilter={sourceKindFilter}
          uploadCompanyId={uploadCompanyId}
          pdfUploading={pdfUploading}
          preview={preview}
          notice={notice}
          onClearNotice={() => setNotice('')}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onSelectCompany={(cid) => {
            setLibraryCompanyId(cid);
            applyContextSwitch(null, {
              forceBumpEpoch: true,
              cancelMessage: '企业上下文已切换，原查询已取消。',
            });
          }}
          onChangeTab={setLibraryTab}
          onChangeAsOf={(nextAsOf) => {
            applyContextSwitch(nextAsOf, {
              forceBumpEpoch: true,
              cancelMessage: '历史时点已切换，原查询已取消。',
            });
          }}
          onExportProfile={() => void handleExportProfile(libraryCompanyId)}
          onGenerateSynthesis={services.readOnlyResearch ? () => void handleGenerateSynthesis(libraryCompanyId) : undefined}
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
          onSourceKindFilterChange={(nextKind) => {
            setSourceKindFilter(nextKind);
            setHighlightedAnchor(null);
          }}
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
          relatedRecords={
            safeLibraryProfile?.company.company_id === drawerCompanyId && libraryMatches
              ? safeLibraryProfile.library_memories
              : safePanelProfile?.company.company_id === drawerCompanyId && panelMatches
                ? safePanelProfile.library_memories
                : asOf === null
                  ? (companyCards.find((item) => item.company.company_id === drawerCompanyId)?.profile
                      .library_memories ?? [])
                  : []
          }
          readWarning={drawerReadWarning}
          versionIndex={versionIndex}
          asOf={asOf}
          resolveAnchor={(anchor) => resolveAnchorFromSources(drawerSources, anchor)}
          onSelectVersion={setVersionIndex}
          onClose={() => {
            invalidateDrawerRequests();
            setSelectedMemoryId(null);
            setSelectedRecord(null);
          }}
          onOpenAnchor={(sid, anc) => handleOpenAnchor(drawerCompanyId, sid, anc)}
          onOpenRelatedMemory={(relatedId) => void handleOpenCompanyMemory(drawerCompanyId, relatedId)}
          onCompareEvents={(memId) => {
            const targetEvents = workspaceMode === 'library' ? safeLibraryEvents : safePanelEvents;
            const matched = targetEvents.find((e) => e.memory_id === memId);
            if (matched) setActiveEventId(matched.event_id);
            invalidateDrawerRequests();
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
          readOnly={services.readOnlyResearch ?? false}
        />
      )}
    </div>
  );
}

export default App;
