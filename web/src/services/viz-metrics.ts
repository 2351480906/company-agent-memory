/**
 * Pure, deterministic visualization data derivations for the Enterprise Memory Workbench.
 * Strictly honors V1.3 frozen semantics (orthogonal verification vs. risk/tracking dimensions,
 * non-memory 6th-category synthesis boundary, and as_of temporal isolation).
 */

import type {
  AsOfPreset,
  CompanyCardSummaryView,
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  MemorySnapshotView,
  SourceDataOrigin,
  SourceDocumentView,
} from './memory-client.js';
import {
  CATEGORY_MAP,
  isActiveRisk,
  LIFECYCLE_LABELS,
  MEMORY_CATEGORIES,
  RISK_LABELS,
  TOPIC_MAP,
  TOPIC_ORDER,
  TRACKING_LABELS,
  VERIFICATION_LABELS,
  type EventAction,
  type LifecycleStatus,
  type MemoryCategory,
  type RiskStatus,
  type TrackingStatus,
  type VerificationStatus,
} from './taxonomy.js';
import { compareUtcTimestamps, isTimestampAtOrBefore } from './validation.js';

export interface VerificationBreakdown {
  total: number;
  verified: number;
  pending: number;
  unverified: number;
  disputed: number;
}

export interface CategoryCoverageMetric {
  category: MemoryCategory;
  label: string;
  shortLabel: string;
  activeCount: number;
  coveredTopics: number;
  totalTopics: number;
  coveragePct: number;
  disputedCount: number;
  riskCount: number;
}

export interface ProfileVizMetrics {
  activeTotal: number;
  invalidatedCount: number;
  verification: VerificationBreakdown;
  activeRiskCount: number;
  openTrackingCount: number;
  coreCovered: number;
  coreTotal: number;
  corePct: number;
  categories: CategoryCoverageMetric[];
  dataIncomplete: boolean;
}

export type WallQuickFilter = 'all' | 'alerts' | 'disputed' | 'risk' | 'pending';

export interface LibraryWallOverviewMetrics {
  companyCount: number;
  completeCompanyCount: number;
  companiesWithIncompleteData: number;
  hasIncompleteData: boolean;
  totalActiveMemories: number;
  completeActiveMemories: number;
  incompleteActiveMemories: number;
  /** Strictly averaged over complete companies only (0 if no complete company exists). */
  avgCoreCoveragePct: number;
  /** Strictly averaged over complete companies only; null when all companies are incomplete or empty. */
  completeAvgCoreCoveragePct: number | null;
  /** Verification breakdown across all retrieved active memories. */
  verification: VerificationBreakdown;
  /** Verification breakdown strictly across complete companies only. */
  completeVerification: VerificationBreakdown;
  totalActiveRisks: number;
  completeActiveRisks: number;
  incompleteKnownRisks: number;
  companiesWithDispute: number;
  companiesWithRisk: number;
  companiesWithPending: number;
}

export type ProfileChartFocus =
  | { kind: 'none' }
  | { kind: 'category'; category: MemoryCategory }
  | { kind: 'verification'; status: VerificationStatus }
  | { kind: 'active_risk' }
  | { kind: 'open_tracking' }
  | { kind: 'invalidated' };

export interface TimelineNodeItem {
  event: MemoryEventView;
  index: number;
  x: number;
  dateLabel: string;
  fullDate: string;
  monthKey: string;
  showMonthTick: boolean;
  topicLabel: string;
  versionLabel: string;
}

export interface TimelineLayoutModel {
  nodes: TimelineNodeItem[];
  totalWidth: number;
  cutoffX: number | null;
  cutoffLabel: string | null;
  actionCounts: Record<EventAction, number>;
}

export type TraceGraphScope = 'focus' | 'all';

export interface TraceSourceNode {
  id: string;
  title: string;
  kindLabel: string;
  sourceKind: 'document' | 'context';
  syntheticNote: string;
  dataOrigin?: SourceDataOrigin | undefined;
  synthetic?: boolean | undefined;
  refCount: number;
  anchors: string[];
}

export interface TraceMemoryNode {
  memoryId: string;
  version: number;
  category: MemoryCategory;
  categoryShortLabel: string;
  topicKey: string;
  topicLabel: string;
  title: string;
  impression: string;
  lifecycleStatus: LifecycleStatus;
  verificationStatus: VerificationStatus;
  isActiveRisk: boolean;
  isOpenTracking: boolean;
  isInvalidated: boolean;
  hasAttention: boolean;
  relatedCount: number;
  record: MemoryRecordView;
}

export interface TraceStaleSynthesisCitation {
  memoryId: string;
  citedVersion: number;
  currentVersion: number;
  topicLabel: string;
}

export interface TraceUnverifiableSynthesisCitation {
  memoryId: string;
  version: number;
  topicLabel: string;
  reason: 'invalidated' | 'unavailable';
}

export interface TraceSynthesisNode {
  key: string;
  title: string;
  summary: string;
  /** Displayed active memory IDs whose exact version matches the synthesis citation. */
  citedMemoryIds: string[];
  /** Exact-version active citations hidden only because scope === 'focus'. */
  hiddenValidCitationCount: number;
  /** Citations pointing to a different version than the memory's current active version (never wired). */
  staleVersionCitations: TraceStaleSynthesisCitation[];
  /** Citations referencing invalidated or unavailable memories (never wired). */
  unverifiableCitations: TraceUnverifiableSynthesisCitation[];
  /** Count of unverifiable citations (always equals unverifiableCitations.length). */
  unverifiableCitationCount: number;
  /** True iff at least one citation strictly matches an active memory at the exact cited version. */
  hasVerifiableCitations: boolean;
}

export interface TraceSourceToMemoryEdge {
  id: string;
  sourceId: string;
  memoryId: string;
  anchors: string[];
  markers: string[];
  isDisputed: boolean;
  isInvalidated: boolean;
}

export interface TraceMemoryRelationEdge {
  id: string;
  fromMemoryId: string;
  toMemoryId: string;
  isAttention: boolean;
}

export interface TraceMemoryToSynthesisEdge {
  id: string;
  memoryId: string;
  version: number;
  dimensionKey: string;
  isCaution: boolean;
}

export interface ProvenanceTraceGraphModel {
  sources: TraceSourceNode[];
  activeMemories: TraceMemoryNode[];
  invalidatedMemories: TraceMemoryNode[];
  synthesisNodes: TraceSynthesisNode[];
  sourceEdges: TraceSourceToMemoryEdge[];
  relationEdges: TraceMemoryRelationEdge[];
  synthesisEdges: TraceMemoryToSynthesisEdge[];
  totalActiveMemoryCount: number;
  focusMemoryCount: number;
  availableInvalidatedCount: number;
  staleSynthesisCitationCount: number;
  unverifiableSynthesisCitationCount: number;
  effectiveScope: TraceGraphScope;
  fallbackToAllReason: boolean;
}

export function isOpenTrackingStatus(status: TrackingStatus | null): boolean {
  return (
    status === 'pending' ||
    status === 'in_progress' ||
    status === 'waiting' ||
    status === 'monitoring'
  );
}

export function computeVerificationBreakdown(
  memories: readonly MemoryRecordView[],
): VerificationBreakdown {
  let verified = 0;
  let pending = 0;
  let unverified = 0;
  let disputed = 0;
  for (const rec of memories) {
    switch (rec.current.verification_status) {
      case 'verified':
        verified += 1;
        break;
      case 'pending':
        pending += 1;
        break;
      case 'unverified':
        unverified += 1;
        break;
      case 'disputed':
        disputed += 1;
        break;
    }
  }
  return {
    total: memories.length,
    verified,
    pending,
    unverified,
    disputed,
  };
}

export function computeCategoryCoverageMetrics(
  profile: CompanyProfileView,
): CategoryCoverageMetric[] {
  const summaryMap = new Map(profile.categories_summary.map((item) => [item.category, item]));
  return MEMORY_CATEGORIES.map((cat) => {
    const summary = summaryMap.get(cat.key);
    const coveredTopics = summary?.covered_topics ?? 0;
    const totalTopics = summary?.total_topics ?? 0;
    const coveragePct =
      totalTopics > 0 ? Math.min(100, Math.round((coveredTopics / totalTopics) * 100)) : 0;
    return {
      category: cat.key,
      label: cat.label,
      shortLabel: cat.shortLabel,
      activeCount: summary?.active_count ?? 0,
      coveredTopics,
      totalTopics,
      coveragePct,
      disputedCount: summary?.disputed_count ?? 0,
      riskCount: summary?.risk_count ?? 0,
    };
  });
}

export function computeProfileVizMetrics(profile: CompanyProfileView): ProfileVizMetrics {
  const verification = computeVerificationBreakdown(profile.memories);
  let activeRiskCount = 0;
  let openTrackingCount = 0;
  for (const rec of profile.memories) {
    if (isActiveRisk(rec.current.memory_type, rec.current.risk_status)) {
      activeRiskCount += 1;
    }
    if (isOpenTrackingStatus(rec.current.tracking_status)) {
      openTrackingCount += 1;
    }
  }
  const coreTotal = profile.core_topics_total;
  const coreCovered = profile.core_topics_covered;
  const corePct = coreTotal > 0 ? Math.min(100, Math.round((coreCovered / coreTotal) * 100)) : 0;

  return {
    activeTotal: profile.memories.length,
    invalidatedCount: profile.invalidated_count,
    verification,
    activeRiskCount,
    openTrackingCount,
    coreCovered,
    coreTotal,
    corePct,
    categories: computeCategoryCoverageMetrics(profile),
    dataIncomplete: profile.data_incomplete,
  };
}

export function computeLibraryWallMetrics(
  companyCards: readonly CompanyCardSummaryView[],
): LibraryWallOverviewMetrics {
  let completeCompanyCount = 0;
  let companiesWithIncompleteData = 0;
  let completeActiveMemories = 0;
  let incompleteActiveMemories = 0;
  let completeCorePctSum = 0;

  let verified = 0;
  let pending = 0;
  let unverified = 0;
  let disputed = 0;

  let completeVerified = 0;
  let completePending = 0;
  let completeUnverified = 0;
  let completeDisputed = 0;

  let completeActiveRisks = 0;
  let incompleteKnownRisks = 0;
  let companiesWithDispute = 0;
  let companiesWithRisk = 0;
  let companiesWithPending = 0;

  for (const { profile } of companyCards) {
    const vb = computeVerificationBreakdown(profile.memories);
    verified += vb.verified;
    pending += vb.pending;
    unverified += vb.unverified;
    disputed += vb.disputed;

    if (profile.data_incomplete) {
      companiesWithIncompleteData += 1;
      incompleteActiveMemories += profile.memories.length;
      incompleteKnownRisks += profile.risk_count;
    } else {
      completeCompanyCount += 1;
      completeActiveMemories += profile.memories.length;
      completeCorePctSum += profile.core_coverage_pct;
      completeVerified += vb.verified;
      completePending += vb.pending;
      completeUnverified += vb.unverified;
      completeDisputed += vb.disputed;
      completeActiveRisks += profile.risk_count;
    }

    if (profile.disputed_count > 0) companiesWithDispute += 1;
    if (profile.risk_count > 0) companiesWithRisk += 1;
    if (vb.pending > 0 || vb.unverified > 0) companiesWithPending += 1;
  }

  const totalActiveMemories = completeActiveMemories + incompleteActiveMemories;
  const completeAvgCoreCoveragePct =
    completeCompanyCount > 0 ? Math.round(completeCorePctSum / completeCompanyCount) : null;

  return {
    companyCount: companyCards.length,
    completeCompanyCount,
    companiesWithIncompleteData,
    hasIncompleteData: companiesWithIncompleteData > 0,
    totalActiveMemories,
    completeActiveMemories,
    incompleteActiveMemories,
    avgCoreCoveragePct: completeAvgCoreCoveragePct ?? 0,
    completeAvgCoreCoveragePct,
    verification: {
      total: totalActiveMemories,
      verified,
      pending,
      unverified,
      disputed,
    },
    completeVerification: {
      total: completeActiveMemories,
      verified: completeVerified,
      pending: completePending,
      unverified: completeUnverified,
      disputed: completeDisputed,
    },
    totalActiveRisks: completeActiveRisks + incompleteKnownRisks,
    completeActiveRisks,
    incompleteKnownRisks,
    companiesWithDispute,
    companiesWithRisk,
    companiesWithPending,
  };
}

export function applyProfileChartFilter(
  records: readonly MemoryRecordView[],
  focus: ProfileChartFocus,
): MemoryRecordView[] {
  switch (focus.kind) {
    case 'none':
      return [...records];
    case 'category':
      return records.filter((rec) => rec.current.memory_category === focus.category);
    case 'verification':
      return records.filter((rec) => rec.current.verification_status === focus.status);
    case 'active_risk':
      return records.filter((rec) =>
        isActiveRisk(rec.current.memory_type, rec.current.risk_status),
      );
    case 'open_tracking':
      return records.filter((rec) => isOpenTrackingStatus(rec.current.tracking_status));
    case 'invalidated':
      return records.filter((rec) => rec.current.lifecycle_status === 'invalidated');
  }
}

export function describeProfileChartFocus(focus: ProfileChartFocus): string | null {
  switch (focus.kind) {
    case 'none':
      return null;
    case 'category':
      return `分类：${CATEGORY_MAP[focus.category].label}`;
    case 'verification':
      return `核验状态：${VERIFICATION_LABELS[focus.status]}`;
    case 'active_risk':
      return '独立活跃风险观察';
    case 'open_tracking':
      return '持续跟踪进行中事项';
    case 'invalidated':
      return '已失效归档记忆';
  }
}

export function isSameProfileChartFocus(a: ProfileChartFocus, b: ProfileChartFocus): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'category' && b.kind === 'category') return a.category === b.category;
  if (a.kind === 'verification' && b.kind === 'verification') return a.status === b.status;
  return true;
}

export function buildEvolutionTimelineLayout(
  events: readonly MemoryEventView[],
  asOf: string | null,
): TimelineLayoutModel {
  const actionCounts: Record<EventAction, number> = {
    ADD: 0,
    UPDATE: 0,
    FLAG_DISPUTE: 0,
    INVALIDATE: 0,
  };

  // Defense-in-depth temporal isolation: never project events after asOf
  const safeEvents = events.filter((evt) => isTimestampAtOrBefore(evt.changed_at, asOf));
  for (const evt of safeEvents) {
    actionCounts[evt.action] += 1;
  }

  const chronological = [...safeEvents].sort((a, b) => {
    const ta = Date.parse(a.changed_at);
    const tb = Date.parse(b.changed_at);
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
    if (a.to_version !== b.to_version) return a.to_version - b.to_version;
    return a.event_id.localeCompare(b.event_id);
  });

  const leftPad = 52;
  const step = 96;
  const rightPad = asOf ? 176 : 60;
  const minWidth = 600;

  let prevMonth = '';
  const nodes: TimelineNodeItem[] = chronological.map((evt, index) => {
    const fullDate = evt.changed_at.slice(0, 10);
    const monthKey = fullDate.slice(0, 7);
    const showMonthTick = monthKey !== prevMonth;
    prevMonth = monthKey;
    const topicLabel = TOPIC_MAP[evt.topic_key]?.label ?? evt.topic_key;
    const versionLabel = evt.from_version
      ? `v${evt.from_version}→v${evt.to_version}`
      : `v${evt.to_version}`;
    return {
      event: evt,
      index,
      x: leftPad + index * step,
      dateLabel: fullDate.slice(2),
      fullDate,
      monthKey,
      showMonthTick,
      topicLabel,
      versionLabel,
    };
  });

  const contentSpan =
    nodes.length > 0 ? leftPad + (nodes.length - 1) * step + rightPad : minWidth;
  const totalWidth = Math.max(minWidth, contentSpan);

  // If fewer nodes fit inside minWidth, distribute them evenly while keeping clean clearance before cutoffX
  if (nodes.length > 1 && contentSpan < minWidth) {
    const usableRight = asOf ? totalWidth - 172 : totalWidth - 56;
    const spreadStep = (usableRight - leftPad) / (nodes.length - 1);
    for (let i = 0; i < nodes.length; i += 1) {
      nodes[i]!.x = Math.round(leftPad + i * spreadStep);
    }
  } else if (nodes.length === 1) {
    nodes[0]!.x = asOf ? Math.round((totalWidth - 160) / 2) : Math.round(totalWidth / 2);
  }

  return {
    nodes,
    totalWidth,
    cutoffX: asOf ? totalWidth - 76 : null,
    cutoffLabel: asOf ? asOf.slice(0, 10) : null,
    actionCounts,
  };
}

function memoryClusterPriority(snap: MemorySnapshotView, hasRelation: boolean): number {
  if (snap.verification_status === 'disputed') return 0;
  if (isActiveRisk(snap.memory_type, snap.risk_status)) return 1;
  if (snap.memory_category === 'tracking_issue') return 2;
  if (snap.memory_category === 'review_record') return 3;
  if (hasRelation && snap.memory_category === 'financial_characteristics') return 4;
  if (hasRelation && snap.memory_category === 'major_event') return 5;
  if (hasRelation) return 6;
  if (snap.memory_category === 'financial_characteristics') return 7;
  if (snap.memory_category === 'major_event') return 8;
  return 9;
}

export function buildProvenanceTraceGraph(params: {
  profile: CompanyProfileView;
  synthesis: CompanySynthesisView | null;
  sources: readonly SourceDocumentView[];
  asOf: string | null;
  scope: TraceGraphScope;
  includeInvalidated: boolean;
}): ProvenanceTraceGraphModel {
  const { profile, synthesis, sources, asOf, scope, includeInvalidated } = params;

  // 1. Temporal isolation on sources & anchors
  const safeSources = sources.filter(
    (doc) =>
      (doc.source_kind === 'document' || doc.source_kind === 'context') &&
      isTimestampAtOrBefore(doc.available_at, asOf),
  );
  const anchorToSource = new Map<string, SourceDocumentView>();
  for (const doc of safeSources) {
    for (const seg of doc.segments) {
      if (isTimestampAtOrBefore(seg.available_at, asOf)) {
        anchorToSource.set(seg.anchor, doc);
      }
    }
  }

  // 2. Temporal isolation on active & optional invalidated memories
  const allActive = profile.memories.filter(
    (rec) =>
      rec.current.lifecycle_status === 'active' &&
      isTimestampAtOrBefore(rec.current.changed_at, asOf),
  );
  const allInvalidated = (profile.library_memories ?? []).filter(
    (rec) =>
      rec.current.lifecycle_status === 'invalidated' &&
      isTimestampAtOrBefore(rec.current.changed_at, asOf),
  );

  const activeIdSet = new Set(allActive.map((rec) => rec.memory_id));

  // Count mutual/visible related_memory_ids strictly inside activeIdSet
  const visibleRelatedNeighbors = new Map<string, Set<string>>();
  for (const rec of allActive) {
    const set = visibleRelatedNeighbors.get(rec.memory_id) ?? new Set<string>();
    visibleRelatedNeighbors.set(rec.memory_id, set);
  }
  for (const rec of allActive) {
    for (const targetId of rec.current.related_memory_ids) {
      if (targetId === rec.memory_id || !activeIdSet.has(targetId)) continue;
      visibleRelatedNeighbors.get(rec.memory_id)!.add(targetId);
      visibleRelatedNeighbors.get(targetId)!.add(rec.memory_id);
    }
  }

  const isFocusCandidate = (rec: MemoryRecordView): boolean => {
    const snap = rec.current;
    const relCount = visibleRelatedNeighbors.get(rec.memory_id)?.size ?? 0;
    return (
      snap.verification_status === 'disputed' ||
      snap.verification_status === 'pending' ||
      snap.verification_status === 'unverified' ||
      isActiveRisk(snap.memory_type, snap.risk_status) ||
      isOpenTrackingStatus(snap.tracking_status) ||
      snap.memory_category === 'review_record' ||
      snap.memory_category === 'major_event' ||
      relCount > 0
    );
  };

  const focusCandidates = allActive.filter(isFocusCandidate);
  const fallbackToAllReason = scope === 'focus' && focusCandidates.length === 0 && allActive.length > 0;
  const effectiveScope: TraceGraphScope = fallbackToAllReason ? 'all' : scope;
  const chosenActive = effectiveScope === 'focus' ? focusCandidates : allActive;

  // Sort active memories by audit cluster priority to minimize crossing lines
  const sortedActive = [...chosenActive].sort((a, b) => {
    const pa = memoryClusterPriority(
      a.current,
      (visibleRelatedNeighbors.get(a.memory_id)?.size ?? 0) > 0,
    );
    const pb = memoryClusterPriority(
      b.current,
      (visibleRelatedNeighbors.get(b.memory_id)?.size ?? 0) > 0,
    );
    if (pa !== pb) return pa - pb;
    const ta = TOPIC_ORDER[a.current.topic_key] ?? 999;
    const tb = TOPIC_ORDER[b.current.topic_key] ?? 999;
    if (ta !== tb) return ta - tb;
    return a.memory_id.localeCompare(b.memory_id);
  });

  const chosenActiveIds = new Set(sortedActive.map((rec) => rec.memory_id));
  const chosenInvalidated = includeInvalidated ? allInvalidated : [];

  const toMemoryNode = (rec: MemoryRecordView): TraceMemoryNode => {
    const snap = rec.current;
    const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);
    const openTracking = isOpenTrackingStatus(snap.tracking_status);
    const invalidated = snap.lifecycle_status === 'invalidated';
    const relNeighbors = Array.from(visibleRelatedNeighbors.get(rec.memory_id) ?? []).filter(
      (id) => chosenActiveIds.has(id),
    );
    return {
      memoryId: rec.memory_id,
      version: snap.version,
      category: snap.memory_category,
      categoryShortLabel: CATEGORY_MAP[snap.memory_category]?.shortLabel ?? snap.memory_category,
      topicKey: snap.topic_key,
      topicLabel: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
      title: snap.title,
      impression: snap.impression ?? snap.title,
      lifecycleStatus: snap.lifecycle_status,
      verificationStatus: snap.verification_status,
      isActiveRisk: activeRisk,
      isOpenTracking: openTracking,
      isInvalidated: invalidated,
      hasAttention:
        snap.verification_status === 'disputed' ||
        activeRisk ||
        snap.verification_status === 'pending',
      relatedCount: invalidated ? 0 : relNeighbors.length,
      record: rec,
    };
  };

  const activeMemories = sortedActive.map(toMemoryNode);
  const invalidatedMemories = chosenInvalidated.map(toMemoryNode);
  const allDisplayedMemories = [...activeMemories, ...invalidatedMemories];
  const memoryRank = new Map<string, number>();
  allDisplayedMemories.forEach((node, idx) => memoryRank.set(node.memoryId, idx));

  // 3. Build Source -> Memory edges (deduplicated per (sourceId, memoryId))
  const sourceEdgeMap = new Map<string, TraceSourceToMemoryEdge>();
  const sourceRefsTracker = new Map<string, { doc: SourceDocumentView; anchors: Set<string>; ranks: number[] }>();

  for (const memNode of allDisplayedMemories) {
    const snap = memNode.record.current;
    const rank = memoryRank.get(memNode.memoryId) ?? 0;
    for (const binding of snap.source_refs) {
      const doc = anchorToSource.get(binding.anchor);
      if (!doc) continue;
      const edgeKey = `${doc.id}::${memNode.memoryId}`;
      const existing = sourceEdgeMap.get(edgeKey);
      if (existing) {
        if (!existing.anchors.includes(binding.anchor)) existing.anchors.push(binding.anchor);
        if (!existing.markers.includes(binding.marker)) existing.markers.push(binding.marker);
      } else {
        sourceEdgeMap.set(edgeKey, {
          id: edgeKey,
          sourceId: doc.id,
          memoryId: memNode.memoryId,
          anchors: [binding.anchor],
          markers: [binding.marker],
          isDisputed: memNode.verificationStatus === 'disputed',
          isInvalidated: memNode.isInvalidated,
        });
      }
      const tracker = sourceRefsTracker.get(doc.id) ?? {
        doc,
        anchors: new Set<string>(),
        ranks: [],
      };
      tracker.anchors.add(binding.anchor);
      tracker.ranks.push(rank);
      sourceRefsTracker.set(doc.id, tracker);
    }
  }

  // Barycenter-sort left-column sources by average connected memory vertical index to minimize crossings
  const traceSources: TraceSourceNode[] = Array.from(sourceRefsTracker.values())
    .sort((a, b) => {
      const avgA = a.ranks.reduce((s, v) => s + v, 0) / Math.max(1, a.ranks.length);
      const avgB = b.ranks.reduce((s, v) => s + v, 0) / Math.max(1, b.ranks.length);
      if (avgA !== avgB) return avgA - avgB;
      return a.doc.id.localeCompare(b.doc.id);
    })
    .map(({ doc, anchors }) => ({
      id: doc.id,
      title: doc.title,
      kindLabel: doc.kind_label,
      sourceKind: doc.source_kind,
      syntheticNote: doc.synthetic_note,
      dataOrigin: doc.data_origin,
      synthetic: doc.synthetic,
      refCount: anchors.size,
      anchors: Array.from(anchors),
    }));

  // 4. Build Memory <-> Memory relation edges strictly within chosenActiveIds
  const activeNodeMap = new Map(activeMemories.map((n) => [n.memoryId, n]));
  const relationEdgeMap = new Map<string, TraceMemoryRelationEdge>();
  for (const node of activeMemories) {
    for (const targetId of node.record.current.related_memory_ids) {
      if (targetId === node.memoryId || !chosenActiveIds.has(targetId)) continue;
      const [first, second] =
        (memoryRank.get(node.memoryId) ?? 0) <= (memoryRank.get(targetId) ?? 0)
          ? [node.memoryId, targetId]
          : [targetId, node.memoryId];
      const key = `${first}<->${second}`;
      if (!relationEdgeMap.has(key)) {
        const aNode = activeNodeMap.get(first);
        const bNode = activeNodeMap.get(second);
        relationEdgeMap.set(key, {
          id: key,
          fromMemoryId: first,
          toMemoryId: second,
          isAttention: Boolean(aNode?.hasAttention || bNode?.hasAttention),
        });
      }
    }
  }

  // 5. Build Active Memory -> 6th-category Synthesis dimension edges
  // Strictly enforce exact (memory_id, version) matching; NEVER connect invalidated memories
  // or wire a synthesis citing vN onto a newer/different active version vM!
  const allActiveById = new Map(allActive.map((rec) => [rec.memory_id, rec]));
  const allInvalidatedById = new Map(allInvalidated.map((rec) => [rec.memory_id, rec]));
  const synthesisNodes: TraceSynthesisNode[] = [];
  const synthesisEdges: TraceMemoryToSynthesisEdge[] = [];
  let staleSynthesisCitationCount = 0;
  let unverifiableSynthesisCitationCount = 0;

  if (synthesis) {
    const dimWithAvgRank = synthesis.dimensions.map((dim) => {
      const seenCitationKeys = new Set<string>();
      const validCitations: typeof dim.citations = [];
      const staleVersionCitations: TraceStaleSynthesisCitation[] = [];
      const unverifiableCitations: TraceUnverifiableSynthesisCitation[] = [];
      let hiddenValidCitationCount = 0;

      for (const ref of dim.citations) {
        const citeKey = `${ref.memory_id}@v${ref.version}`;
        if (seenCitationKeys.has(citeKey)) continue;
        seenCitationKeys.add(citeKey);

        const displayedActive = activeNodeMap.get(ref.memory_id);
        if (displayedActive) {
          if (displayedActive.version === ref.version) {
            validCitations.push(ref);
          } else {
            staleVersionCitations.push({
              memoryId: ref.memory_id,
              citedVersion: ref.version,
              currentVersion: displayedActive.version,
              topicLabel:
                TOPIC_MAP[ref.topic_key]?.label ??
                displayedActive.topicLabel ??
                ref.topic_key,
            });
          }
          continue;
        }

        const fullActive = allActiveById.get(ref.memory_id);
        if (fullActive) {
          if (fullActive.current.version === ref.version) {
            hiddenValidCitationCount += 1;
          } else {
            staleVersionCitations.push({
              memoryId: ref.memory_id,
              citedVersion: ref.version,
              currentVersion: fullActive.current.version,
              topicLabel:
                TOPIC_MAP[ref.topic_key]?.label ??
                TOPIC_MAP[fullActive.current.topic_key]?.label ??
                ref.topic_key,
            });
          }
          continue;
        }

        // Not present in active memories (e.g., invalidated or missing) -> explicitly tracked, never wired
        const inv = allInvalidatedById.get(ref.memory_id);
        unverifiableCitations.push({
          memoryId: ref.memory_id,
          version: ref.version,
          topicLabel:
            TOPIC_MAP[ref.topic_key]?.label ??
            (inv ? TOPIC_MAP[inv.current.topic_key]?.label : undefined) ??
            ref.topic_key,
          reason: inv ? 'invalidated' : 'unavailable',
        });
      }

      staleSynthesisCitationCount += staleVersionCitations.length;
      unverifiableSynthesisCitationCount += unverifiableCitations.length;

      const ranks = validCitations.map((ref) => memoryRank.get(ref.memory_id) ?? 0);
      const avgRank =
        ranks.length > 0 ? ranks.reduce((s, v) => s + v, 0) / ranks.length : Number.MAX_SAFE_INTEGER;
      return {
        dim,
        validCitations,
        hiddenValidCitationCount,
        staleVersionCitations,
        unverifiableCitations,
        avgRank,
      };
    });

    dimWithAvgRank.sort((a, b) => a.avgRank - b.avgRank);

    for (const {
      dim,
      validCitations,
      hiddenValidCitationCount,
      staleVersionCitations,
      unverifiableCitations,
    } of dimWithAvgRank) {
      synthesisNodes.push({
        key: dim.key,
        title: dim.title,
        summary: dim.summary,
        citedMemoryIds: validCitations.map((ref) => ref.memory_id),
        hiddenValidCitationCount,
        staleVersionCitations,
        unverifiableCitations,
        unverifiableCitationCount: unverifiableCitations.length,
        hasVerifiableCitations: validCitations.length + hiddenValidCitationCount > 0,
      });
      for (const ref of validCitations) {
        const isCaution =
          ref.verification_status === 'disputed' ||
          ref.verification_status === 'pending' ||
          ref.verification_status === 'unverified' ||
          ref.risk_status === 'identified' ||
          ref.risk_status === 'under_review';
        synthesisEdges.push({
          id: `${ref.memory_id}@v${ref.version}::${dim.key}`,
          memoryId: ref.memory_id,
          version: ref.version,
          dimensionKey: dim.key,
          isCaution,
        });
      }
    }
  }

  return {
    sources: traceSources,
    activeMemories,
    invalidatedMemories,
    synthesisNodes,
    sourceEdges: Array.from(sourceEdgeMap.values()),
    relationEdges: Array.from(relationEdgeMap.values()),
    synthesisEdges,
    totalActiveMemoryCount: allActive.length,
    focusMemoryCount: focusCandidates.length,
    availableInvalidatedCount: allInvalidated.length,
    staleSynthesisCitationCount,
    unverifiableSynthesisCitationCount,
    effectiveScope,
    fallbackToAllReason,
  };
}

/**
 * Resolves a snapshot's related_memory_ids strictly against candidates visible at as_of,
 * eliminating self-links, duplicates, and future/unavailable targets.
 */
export function resolveRelatedMemoryRecords(
  viewed: MemorySnapshotView,
  candidates: readonly MemoryRecordView[],
  asOf: string | null,
): MemoryRecordView[] {
  if (!viewed.related_memory_ids.length || !candidates.length) return [];
  const candidateMap = new Map<string, MemoryRecordView>();
  for (const rec of candidates) {
    if (isTimestampAtOrBefore(rec.current.changed_at, asOf)) {
      candidateMap.set(rec.memory_id, rec);
    }
  }
  const seen = new Set<string>();
  const resolved: MemoryRecordView[] = [];
  for (const relatedId of viewed.related_memory_ids) {
    if (relatedId === viewed.memory_id || seen.has(relatedId)) continue;
    const match = candidateMap.get(relatedId);
    if (match) {
      seen.add(relatedId);
      resolved.push(match);
    }
  }
  return resolved;
}

export interface SourceContributionItem {
  sourceId: string;
  title: string;
  kindLabel: string;
  sourceKind: 'document' | 'context';
  syntheticNote: string;
  supportedMemoryCount: number;
  segmentCount: number;
}

export interface SourceTrustOverviewMetrics {
  totalSources: number;
  documentCount: number;
  contextCount: number;
  documentSegments: number;
  userContextSegments: number;
  assistantContextSegments: number;
  otherContextSegments: number;
  totalSegments: number;
  contributions: SourceContributionItem[];
  maxContribution: number;
}

/**
 * Computes V1.3 source trust layering (authoritative documents vs. human context vs. non-evidence AI)
 * and per-source evidence contribution strictly under as_of isolation.
 */
export function computeSourceTrustMetrics(
  sources: readonly SourceDocumentView[],
  activeMemories: readonly MemoryRecordView[],
  asOf: string | null,
): SourceTrustOverviewMetrics {
  const safeSources = sources.filter(
    (doc) =>
      (doc.source_kind === 'document' || doc.source_kind === 'context') &&
      isTimestampAtOrBefore(doc.available_at, asOf),
  );
  const safeMemories = activeMemories.filter(
    (rec) =>
      rec.current.lifecycle_status === 'active' &&
      isTimestampAtOrBefore(rec.current.changed_at, asOf),
  );

  const anchorToDocId = new Map<string, string>();
  let documentCount = 0;
  let contextCount = 0;
  let documentSegments = 0;
  let userContextSegments = 0;
  let assistantContextSegments = 0;
  let otherContextSegments = 0;

  for (const doc of safeSources) {
    if (doc.source_kind === 'document') documentCount += 1;
    else contextCount += 1;
    for (const seg of doc.segments) {
      if (!isTimestampAtOrBefore(seg.available_at, asOf)) continue;
      anchorToDocId.set(seg.anchor, doc.id);
      if (doc.source_kind === 'document') {
        documentSegments += 1;
      } else if (seg.role === 'user') {
        userContextSegments += 1;
      } else if (seg.role === 'assistant') {
        assistantContextSegments += 1;
      } else {
        otherContextSegments += 1;
      }
    }
  }

  const docMemoryMap = new Map<string, Set<string>>();
  for (const doc of safeSources) {
    docMemoryMap.set(doc.id, new Set<string>());
  }
  for (const rec of safeMemories) {
    for (const binding of rec.current.source_refs) {
      const docId = anchorToDocId.get(binding.anchor);
      if (docId) docMemoryMap.get(docId)?.add(rec.memory_id);
    }
  }

  const contributions: SourceContributionItem[] = safeSources
    .map((doc) => ({
      sourceId: doc.id,
      title: doc.title,
      kindLabel: doc.kind_label,
      sourceKind: doc.source_kind,
      syntheticNote: doc.synthetic_note,
      supportedMemoryCount: docMemoryMap.get(doc.id)?.size ?? 0,
      segmentCount: doc.segments.filter((s) => isTimestampAtOrBefore(s.available_at, asOf)).length,
    }))
    .sort((a, b) => {
      if (b.supportedMemoryCount !== a.supportedMemoryCount) {
        return b.supportedMemoryCount - a.supportedMemoryCount;
      }
      return a.sourceId.localeCompare(b.sourceId);
    });

  const maxContribution = contributions.reduce(
    (max, item) => Math.max(max, item.supportedMemoryCount),
    0,
  );

  return {
    totalSources: safeSources.length,
    documentCount,
    contextCount,
    documentSegments,
    userContextSegments,
    assistantContextSegments,
    otherContextSegments,
    totalSegments:
      documentSegments + userContextSegments + assistantContextSegments + otherContextSegments,
    contributions,
    maxContribution,
  };
}

export interface LiveCategoryHitMetric {
  category: MemoryCategory;
  shortLabel: string;
  tinyLabel: string;
  coveredTopics: number;
  totalTopics: number;
  coveragePct: number;
  activeCount: number;
  recalledCount: number;
  updatedCount: number;
  hasDispute: boolean;
  hasRisk: boolean;
}

export interface LiveFlowSourceNode {
  sourceId: string;
  title: string;
  kindLabel: string;
  sourceKind: 'document' | 'context';
  firstAnchor: string;
  anchorCount: number;
}

export interface LiveFlowMemoryNode {
  memoryId: string;
  topicLabel: string;
  impression: string;
  version: number;
  category: MemoryCategory;
  verificationStatus: VerificationStatus;
  isActiveRisk: boolean;
  isOpenTracking: boolean;
  isRecalled: boolean;
  isUpdated: boolean;
  record: MemoryRecordView;
}

export interface LiveFlowEdge {
  id: string;
  fromKey: string;
  toKey: string;
  tone: 'source' | 'updated' | 'recalled' | 'risk' | 'disputed';
}

export interface LiveMemoryFlowModel {
  mode: 'turn_active' | 'company_focus';
  categoryHits: LiveCategoryHitMetric[];
  sources: LiveFlowSourceNode[];
  focalMemories: LiveFlowMemoryNode[];
  relatedMemories: LiveFlowMemoryNode[];
  sourceEdges: LiveFlowEdge[];
  relationEdges: LiveFlowEdge[];
  recalledCount: number;
  updatedCount: number;
  totalActiveCount: number;
}

const TINY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  company_profile: '画像',
  financial_characteristics: '财务',
  major_event: '事件',
  tracking_issue: '跟踪',
  review_record: '审查',
};

/**
 * Deterministic 3-column local turn flow model for the Right Memory Panel "动态" tab:
 *   Col 1: Supporting Sources (<= as_of)
 *   Col 2: Turn Recalled / Updated Focal Memories (or top priority memories if no turn active)
 *   Col 3: Direct Related Memories (related_memory_ids strictly <= as_of)
 */
export function buildLiveMemoryMapModel(params: {
  profile: CompanyProfileView;
  sources: readonly SourceDocumentView[];
  recalledMemoryIds: readonly string[];
  updatedMemoryIds: readonly string[];
  hasActiveTurn?: boolean;
  recalledVersions?: Readonly<Record<string, number>>;
  asOf: string | null;
}): LiveMemoryFlowModel {
  const { profile, sources, recalledMemoryIds, updatedMemoryIds, asOf, recalledVersions = {} } = params;
  const hasActiveTurn = params.hasActiveTurn ?? (recalledMemoryIds.length > 0 || updatedMemoryIds.length > 0);
  const recalledSet = new Set(recalledMemoryIds);
  const updatedSet = new Set(updatedMemoryIds);

  const safeActive = profile.memories.filter(
    (rec) =>
      rec.current.lifecycle_status === 'active' &&
      isTimestampAtOrBefore(rec.current.changed_at, asOf),
  );
  const activeMap = new Map(safeActive.map((rec) => [rec.memory_id, rec]));
  const libraryMap = new Map(profile.library_memories.map(rec => [rec.memory_id, rec]));
  const recalledRecords = [...recalledSet].flatMap(id => {
    const record = activeMap.get(id) ?? libraryMap.get(id);
    if (!record) return [];
    const version = recalledVersions[id];
    const snapshot = version === undefined ? record.current : record.versions.find(item => item.version === version);
    if (!snapshot || !isTimestampAtOrBefore(snapshot.changed_at, asOf)) return [];
    return [{ ...record, current: snapshot }];
  });

  const categoryBase = computeCategoryCoverageMetrics(profile);
  const categoryHits: LiveCategoryHitMetric[] = categoryBase.map((cat) => {
    return {
      category: cat.category,
      shortLabel: cat.shortLabel,
      tinyLabel: TINY_CATEGORY_LABELS[cat.category],
      coveredTopics: cat.coveredTopics,
      totalTopics: cat.totalTopics,
      coveragePct: cat.coveragePct,
      activeCount: cat.activeCount,
      recalledCount: recalledRecords.filter((m) => m.current.memory_category === cat.category).length,
      updatedCount: profile.library_memories.filter((m) => m.current.memory_category === cat.category && updatedSet.has(m.memory_id)).length,
      hasDispute: cat.disputedCount > 0,
      hasRisk: cat.riskCount > 0,
    };
  });

  const toNode = (rec: MemoryRecordView): LiveFlowMemoryNode => {
    const snap = rec.current;
    return {
      memoryId: rec.memory_id,
      topicLabel: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
      impression: snap.impression ?? snap.title,
      version: snap.version,
      category: snap.memory_category,
      verificationStatus: snap.verification_status,
      isActiveRisk: isActiveRisk(snap.memory_type, snap.risk_status),
      isOpenTracking: isOpenTrackingStatus(snap.tracking_status),
      isRecalled: recalledSet.has(rec.memory_id),
      isUpdated: updatedSet.has(rec.memory_id),
      record: rec,
    };
  };

  // Col 2: Focal memories (updated first, then recalled; fallback to top 3 priority company memories)
  const mode: 'turn_active' | 'company_focus' = hasActiveTurn ? 'turn_active' : 'company_focus';
  const focalRecords =
    hasActiveTurn
      ? recalledRecords.slice(0, 6)
      : [...safeActive]
          .sort((a, b) => {
            const p = (rec: MemoryRecordView) => {
              if (rec.current.verification_status === 'disputed') return 0;
              if (isActiveRisk(rec.current.memory_type, rec.current.risk_status)) return 1;
              if (rec.current.related_memory_ids.some((id) => activeMap.has(id) && id !== rec.memory_id)) {
                return 2;
              }
              return 3;
            };
            const pa = p(a);
            const pb = p(b);
            if (pa !== pb) return pa - pb;
            return (TOPIC_ORDER[a.current.topic_key] ?? 999) - (TOPIC_ORDER[b.current.topic_key] ?? 999);
          })
          .slice(0, 3);

  const focalMemories = focalRecords.map(toNode);
  const focalIdSet = new Set(focalMemories.map((n) => n.memoryId));

  // Col 1: Supporting Sources for Focal Memories (strictly <= as_of)
  const safeSources = sources.filter(
    (doc) =>
      (doc.source_kind === 'document' || doc.source_kind === 'context') &&
      isTimestampAtOrBefore(doc.available_at, asOf),
  );
  const anchorToDoc = new Map<string, SourceDocumentView>();
  for (const doc of safeSources) {
    for (const seg of doc.segments) {
      if (isTimestampAtOrBefore(seg.available_at, asOf)) {
        anchorToDoc.set(seg.anchor, doc);
      }
    }
  }

  const sourceTracker = new Map<
    string,
    { doc: SourceDocumentView; anchors: string[]; ranks: number[] }
  >();
  const sourceEdgeMap = new Map<string, LiveFlowEdge>();

  focalMemories.forEach((mem, rank) => {
    for (const binding of mem.record.current.source_refs) {
      const doc = anchorToDoc.get(binding.anchor);
      if (!doc) continue;
      const tracker = sourceTracker.get(doc.id) ?? { doc, anchors: [], ranks: [] };
      if (!tracker.anchors.includes(binding.anchor)) tracker.anchors.push(binding.anchor);
      tracker.ranks.push(rank);
      sourceTracker.set(doc.id, tracker);

      const edgeKey = `src:${doc.id}->foc:${mem.memoryId}`;
      if (!sourceEdgeMap.has(edgeKey)) {
        sourceEdgeMap.set(edgeKey, {
          id: edgeKey,
          fromKey: `src:${doc.id}`,
          toKey: `foc:${mem.memoryId}`,
          tone: mem.isUpdated
            ? 'updated'
            : mem.verificationStatus === 'disputed'
              ? 'disputed'
              : 'source',
        });
      }
    }
  });

  const liveSources: LiveFlowSourceNode[] = Array.from(sourceTracker.values())
    .sort((a, b) => {
      const avgA = a.ranks.reduce((s, v) => s + v, 0) / Math.max(1, a.ranks.length);
      const avgB = b.ranks.reduce((s, v) => s + v, 0) / Math.max(1, b.ranks.length);
      if (avgA !== avgB) return avgA - avgB;
      return a.doc.id.localeCompare(b.doc.id);
    })
    .slice(0, hasActiveTurn ? undefined : 4)
    .map(({ doc, anchors }) => ({
      sourceId: doc.id,
      title: doc.title,
      kindLabel: doc.kind_label,
      sourceKind: doc.source_kind,
      firstAnchor: anchors[0] ?? doc.segments[0]?.anchor ?? '',
      anchorCount: anchors.length,
    }));

  const keptSourceIds = new Set(liveSources.map((s) => s.sourceId));
  const sourceEdges = Array.from(sourceEdgeMap.values()).filter((e) =>
    keptSourceIds.has(e.fromKey.slice(4)),
  );

  // Col 3: Direct Related Memories of Focal Memories (bidirectional lookup, strictly <= as_of, excluding focal)
  const relatedMap = new Map<string, { rec: MemoryRecordView; connectedFocals: Set<string>; ranks: number[] }>();
  const addRelatedLink = (focalId: string, focalRank: number, targetId: string) => {
    if (focalIdSet.has(targetId)) return;
    const targetRec = activeMap.get(targetId);
    if (!targetRec) return;
    const entry = relatedMap.get(targetId) ?? {
      rec: targetRec,
      connectedFocals: new Set<string>(),
      ranks: [],
    };
    entry.connectedFocals.add(focalId);
    entry.ranks.push(focalRank);
    relatedMap.set(targetId, entry);
  };

  focalMemories.forEach((fNode, rank) => {
    for (const tid of fNode.record.current.related_memory_ids) {
      addRelatedLink(fNode.memoryId, rank, tid);
    }
  });
  // Also include reverse links where another active memory references one of the focal memories
  for (const rec of safeActive) {
    if (focalIdSet.has(rec.memory_id)) continue;
    for (const refId of rec.current.related_memory_ids) {
      if (focalIdSet.has(refId)) {
        const focalRank = focalMemories.findIndex((f) => f.memoryId === refId);
        addRelatedLink(refId, Math.max(0, focalRank), rec.memory_id);
      }
    }
  }

  const sortedRelated = Array.from(relatedMap.values())
    .sort((a, b) => {
      const priority = (rec: MemoryRecordView) => {
        if (isActiveRisk(rec.current.memory_type, rec.current.risk_status)) return 0;
        if (rec.current.verification_status === 'disputed') return 1;
        if (isOpenTrackingStatus(rec.current.tracking_status)) return 2;
        return 3;
      };
      const pa = priority(a.rec);
      const pb = priority(b.rec);
      if (pa !== pb) return pa - pb;
      const avgA = a.ranks.reduce((s, v) => s + v, 0) / Math.max(1, a.ranks.length);
      const avgB = b.ranks.reduce((s, v) => s + v, 0) / Math.max(1, b.ranks.length);
      return avgA - avgB;
    })
    .slice(0, 4);

  const relatedMemories = sortedRelated.map(({ rec }) => toNode(rec));
  const relationEdges: LiveFlowEdge[] = [];
  for (const { rec, connectedFocals } of sortedRelated) {
    const relActiveRisk = isActiveRisk(rec.current.memory_type, rec.current.risk_status);
    const relDisputed = rec.current.verification_status === 'disputed';
    for (const focalId of connectedFocals) {
      relationEdges.push({
        id: `foc:${focalId}->rel:${rec.memory_id}`,
        fromKey: `foc:${focalId}`,
        toKey: `rel:${rec.memory_id}`,
        tone: relActiveRisk ? 'risk' : relDisputed ? 'disputed' : 'recalled',
      });
    }
  }

  return {
    mode,
    categoryHits,
    sources: liveSources,
    focalMemories,
    relatedMemories,
    sourceEdges,
    relationEdges,
    recalledCount: recalledRecords.length,
    updatedCount: updatedSet.size,
    totalActiveCount: safeActive.length,
  };
}

// ============================================================================
// Phase 2 Pure Helpers: Multi-Company Heatmap Matrix, 41-Topic Puzzle Grid,
// Evolution Swimlanes & Actor Composition
// ============================================================================

export interface MatrixCategoryCell {
  category: MemoryCategory;
  label: string;
  shortLabel: string;
  coveredTopics: number;
  totalTopics: number;
  coveragePct: number;
  activeCount: number;
  disputedCount: number;
  riskCount: number;
}

export interface CompanyMatrixRow {
  companyId: string;
  companyName: string;
  shortName: string;
  sector: string;
  activeCount: number;
  coreCovered: number;
  coreTotal: number;
  corePct: number;
  disputedCount: number;
  riskCount: number;
  dataIncomplete: boolean;
  cells: MatrixCategoryCell[];
}

export interface CompanyMatrixModel {
  rows: CompanyMatrixRow[];
  completeCompanyCount: number;
  incompleteCompanyCount: number;
  /** Core P0 average strictly over complete companies only; null if 0 complete companies exist. */
  avgCorePct: number | null;
  categoryAverages: Array<{
    category: MemoryCategory;
    shortLabel: string;
    /** Strictly averaged over complete companies only; null if 0 complete companies exist. */
    avgCoveragePct: number | null;
    sampleCompanyCount: number;
    totalTopics: number;
    companiesCoveredCount: number;
  }>;
}

/**
 * Deterministic Company x 5-Category Heatmap Matrix for Level 1 Multi-Company Directory.
 * Excludes data_incomplete companies from library average coverage denominators so PARTIAL
 * HTTP responses never distort formal averages.
 */
export function computeCompanyCoverageMatrix(
  companyCards: readonly CompanyCardSummaryView[],
): CompanyMatrixModel {
  const rows: CompanyMatrixRow[] = companyCards.map(({ company, profile }) => ({
    companyId: company.company_id,
    companyName: company.name,
    shortName: company.short_name || company.name,
    sector: company.sector.replace(/^专精特新\s*·\s*/, ''),
    activeCount: profile.memories.length,
    coreCovered: profile.core_topics_covered,
    coreTotal: profile.core_topics_total,
    corePct: profile.core_coverage_pct,
    disputedCount: profile.disputed_count,
    riskCount: profile.risk_count,
    dataIncomplete: profile.data_incomplete,
    cells: computeCategoryCoverageMetrics(profile),
  }));

  const completeRows = rows.filter((row) => !row.dataIncomplete);
  const completeCompanyCount = completeRows.length;
  const incompleteCompanyCount = rows.length - completeCompanyCount;

  const avgCorePct =
    completeCompanyCount > 0
      ? Math.round(
          completeRows.reduce((sum, r) => sum + r.corePct, 0) / completeCompanyCount,
        )
      : null;

  const categoryAverages = MEMORY_CATEGORIES.map((cat, idx) => {
    const sum = completeRows.reduce((acc, row) => acc + (row.cells[idx]?.coveragePct ?? 0), 0);
    const coveredCompanies = completeRows.filter(
      (row) => (row.cells[idx]?.coveredTopics ?? 0) > 0,
    ).length;
    const totalTopics = rows[0]?.cells[idx]?.totalTopics ?? 0;
    return {
      category: cat.key,
      shortLabel: cat.shortLabel,
      avgCoveragePct: completeCompanyCount > 0 ? Math.round(sum / completeCompanyCount) : null,
      sampleCompanyCount: completeCompanyCount,
      totalTopics,
      companiesCoveredCount: coveredCompanies,
    };
  });

  return {
    rows,
    completeCompanyCount,
    incompleteCompanyCount,
    avgCorePct,
    categoryAverages,
  };
}

export type TopicTileState = 'gap' | 'covered' | 'disputed' | 'risk' | 'tracking';

export interface TopicPuzzleTile {
  topicKey: string;
  label: string;
  category: MemoryCategory;
  isCoreP0: boolean;
  state: TopicTileState;
  memories: MemoryRecordView[];
  primaryRecord: MemoryRecordView | null;
}

export interface TopicPuzzleCategoryGroup {
  category: MemoryCategory;
  label: string;
  shortLabel: string;
  coveredCount: number;
  totalCount: number;
  tiles: TopicPuzzleTile[];
}

export interface TopicPuzzleGridModel {
  groups: TopicPuzzleCategoryGroup[];
  totalTopics: number;
  coveredTopics: number;
  p0Covered: number;
  p0Total: number;
}

/**
 * Deterministic V1.3 41-Topic Coverage Puzzle Grid strictly derived from as_of-visible active memories.
 */
export function buildTopicPuzzleGrid(
  profile: CompanyProfileView,
  asOf: string | null,
): TopicPuzzleGridModel {
  const safeActive = profile.memories.filter(
    (rec) =>
      rec.current.lifecycle_status === 'active' &&
      isTimestampAtOrBefore(rec.current.changed_at, asOf),
  );
  const byTopic = new Map<string, MemoryRecordView[]>();
  for (const rec of safeActive) {
    const list = byTopic.get(rec.current.topic_key) ?? [];
    list.push(rec);
    byTopic.set(rec.current.topic_key, list);
  }

  let totalTopics = 0;
  let coveredTopics = 0;
  let p0Covered = 0;
  let p0Total = 0;

  const groups: TopicPuzzleCategoryGroup[] = MEMORY_CATEGORIES.map((cat) => {
    const catTopics = Object.values(TOPIC_MAP)
      .filter((t) => t.category === cat.key)
      .sort((a, b) => (TOPIC_ORDER[a.key] ?? 999) - (TOPIC_ORDER[b.key] ?? 999));

    let catCovered = 0;
    const tiles: TopicPuzzleTile[] = catTopics.map((topic) => {
      totalTopics += 1;
      const isP0 = Boolean(topic.isCoreP0);
      if (isP0) p0Total += 1;

      const records = byTopic.get(topic.key) ?? [];
      const hasDispute = records.some((r) => r.current.verification_status === 'disputed');
      const hasRisk = records.some((r) => isActiveRisk(r.current.memory_type, r.current.risk_status));
      const hasTracking = records.some((r) => isOpenTrackingStatus(r.current.tracking_status));

      let state: TopicTileState = 'gap';
      if (records.length > 0) {
        catCovered += 1;
        coveredTopics += 1;
        if (isP0) p0Covered += 1;
        if (hasDispute) state = 'disputed';
        else if (hasRisk) state = 'risk';
        else if (hasTracking) state = 'tracking';
        else state = 'covered';
      }

      const primaryRecord =
        records.find((r) => r.current.verification_status === 'disputed') ??
        records.find((r) => isActiveRisk(r.current.memory_type, r.current.risk_status)) ??
        records[0] ??
        null;

      return {
        topicKey: topic.key,
        label: topic.label,
        category: cat.key,
        isCoreP0: isP0,
        state,
        memories: records,
        primaryRecord,
      };
    });

    return {
      category: cat.key,
      label: cat.label,
      shortLabel: cat.shortLabel,
      coveredCount: catCovered,
      totalCount: catTopics.length,
      tiles,
    };
  });

  return {
    groups,
    totalTopics,
    coveredTopics,
    p0Covered,
    p0Total,
  };
}

export interface EvolutionActorCounts {
  human: number;
  agent: number;
  system: number;
  total: number;
}

export interface EvolutionSwimlaneNode {
  event: MemoryEventView;
  x: number;
  dateLabel: string;
  fullDate: string;
  versionLabel: string;
}

export interface EvolutionSwimlaneRow {
  memoryId: string;
  topicLabel: string;
  categoryShortLabel: string;
  y: number;
  nodes: EvolutionSwimlaneNode[];
  hasMultiVersion: boolean;
  latestAction: EventAction;
}

export interface EvolutionSwimlaneModel {
  lanes: EvolutionSwimlaneRow[];
  totalWidth: number;
  totalHeight: number;
  labelColWidth: number;
  cutoffX: number | null;
  cutoffLabel: string | null;
  actorCounts: EvolutionActorCounts;
  dateTicks: Array<{ x: number; label: string }>;
}

/**
 * Deterministic per-memory evolution swimlanes & human/agent/system actor breakdown.
 * Strictly isolated to events <= as_of.
 */
export function buildEvolutionSwimlaneModel(
  events: readonly MemoryEventView[],
  asOf: string | null,
): EvolutionSwimlaneModel {
  const safeEvents = events.filter((evt) => isTimestampAtOrBefore(evt.changed_at, asOf));
  const actorCounts: EvolutionActorCounts = {
    human: 0,
    agent: 0,
    system: 0,
    total: safeEvents.length,
  };
  for (const evt of safeEvents) {
    actorCounts[evt.actor.type] += 1;
  }

  const chronological = [...safeEvents].sort((a, b) => {
    const ta = Date.parse(a.changed_at);
    const tb = Date.parse(b.changed_at);
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
    if (a.to_version !== b.to_version) return a.to_version - b.to_version;
    return a.event_id.localeCompare(b.event_id);
  });

  // Allocate monotonic shared X slots by distinct calendar date so same-day events align cleanly
  const uniqueDates = Array.from(new Set(chronological.map((e) => e.changed_at.slice(0, 10))));
  const labelColWidth = 136;
  const leftPad = labelColWidth + 42;
  const step = 96;
  const rightPad = asOf ? 172 : 60;
  const minWidth = 640;
  const rawSpan =
    uniqueDates.length > 0 ? leftPad + (uniqueDates.length - 1) * step + rightPad : minWidth;
  const totalWidth = Math.max(minWidth, rawSpan);

  const dateXMap = new Map<string, number>();
  if (uniqueDates.length === 1) {
    dateXMap.set(
      uniqueDates[0]!,
      Math.round(leftPad + (totalWidth - leftPad - rightPad) / 2),
    );
  } else if (uniqueDates.length > 1) {
    const usableRight = totalWidth - rightPad;
    const actualStep =
      rawSpan < minWidth ? (usableRight - leftPad) / (uniqueDates.length - 1) : step;
    uniqueDates.forEach((d, idx) => {
      dateXMap.set(d, Math.round(leftPad + idx * actualStep));
    });
  }

  // Group events into per-memory lanes (multi-event memories sorted first)
  const grouped = new Map<string, MemoryEventView[]>();
  for (const evt of chronological) {
    const list = grouped.get(evt.memory_id) ?? [];
    list.push(evt);
    grouped.set(evt.memory_id, list);
  }

  const laneEntries = Array.from(grouped.entries()).sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    const lastA = Date.parse(a[1][a[1].length - 1]!.changed_at);
    const lastB = Date.parse(b[1][b[1].length - 1]!.changed_at);
    return lastB - lastA;
  });

  const topAxisHeight = 32;
  const laneHeight = 42;
  const lanes: EvolutionSwimlaneRow[] = laneEntries.map(([memoryId, evts], idx) => {
    const latest = evts[evts.length - 1]!;
    const y = topAxisHeight + idx * laneHeight + Math.round(laneHeight / 2);
    // Slightly stagger X if the same memory had 2 events on the same calendar date
    const sameDateSeen = new Map<string, number>();
    const nodes: EvolutionSwimlaneNode[] = evts.map((evt) => {
      const fullDate = evt.changed_at.slice(0, 10);
      const dupIdx = sameDateSeen.get(fullDate) ?? 0;
      sameDateSeen.set(fullDate, dupIdx + 1);
      const baseX = dateXMap.get(fullDate) ?? leftPad;
      return {
        event: evt,
        x: baseX + dupIdx * 24,
        dateLabel: fullDate.slice(2),
        fullDate,
        versionLabel: evt.from_version ? `v${evt.from_version}→v${evt.to_version}` : `v${evt.to_version}`,
      };
    });
    return {
      memoryId,
      topicLabel: TOPIC_MAP[latest.topic_key]?.label ?? latest.topic_key,
      categoryShortLabel: CATEGORY_MAP[latest.memory_category]?.shortLabel ?? '',
      y,
      nodes,
      hasMultiVersion: evts.length > 1,
      latestAction: latest.action,
    };
  });

  const totalHeight = Math.max(88, topAxisHeight + lanes.length * laneHeight + 14);
  const dateTicks = uniqueDates.map((d) => ({
    x: dateXMap.get(d) ?? leftPad,
    label: d.slice(2),
  }));

  return {
    lanes,
    totalWidth,
    totalHeight,
    labelColWidth,
    cutoffX: asOf ? totalWidth - 64 : null,
    cutoffLabel: asOf ? asOf.slice(0, 10) : null,
    actorCounts,
    dateTicks,
  };
}

// ============================================================================
// 5. Evolution Date-Milestone Aggregation (One Node per Calendar Date)
// ============================================================================

export interface TimelineDateMilestone {
  /** Calendar date key YYYY-MM-DD */
  fullDate: string;
  /** Compact YY-MM-DD label */
  dateLabel: string;
  monthKey: string;
  showMonthTick: boolean;
  index: number;
  x: number;
  /** Events on this date sorted by attention priority (dispute/invalidate/update/add) then time */
  events: MemoryEventView[];
  /** Representative event selected by default when clicking this milestone */
  primaryEvent: MemoryEventView;
  actionCounts: Record<EventAction, number>;
  /** Highest-signal action present on this date for primary ring accent */
  dominantAction: EventAction;
  /** Concise action breakdown string (e.g. "更新7 · 新增1") */
  summaryLabel: string;
  /** Concise 4-8 char semantic event theme keyword derived deterministically from day events */
  themeLabel: string;
  /** Distinct topic labels on this date (capped order matching events) */
  topicLabels: string[];
  hasAttention: boolean;
}

export interface TimelineDateMilestoneModel {
  milestones: TimelineDateMilestone[];
  totalEvents: number;
  totalWidth: number;
  cutoffX: number | null;
  cutoffLabel: string | null;
  actionCounts: Record<EventAction, number>;
}

function eventActionAttentionRank(action: EventAction): number {
  switch (action) {
    case 'FLAG_DISPUTE':
      return 0;
    case 'INVALIDATE':
      return 1;
    case 'UPDATE':
      return 2;
    case 'ADD':
      return 3;
  }
}

function shortenTopicForTheme(topicKey: string): string {
  const label = TOPIC_MAP[topicKey]?.label ?? topicKey;
  return label.length <= 4 ? label : label.slice(0, 4);
}

/**
 * Derives a concise, truthful 4-8 char business theme keyword for a calendar-date milestone
 * directly from real day events (action, change_reason, diff_summary, report_periods, topic_key).
 * Never fabricates ungrounded conclusions.
 */
function deriveDateMilestoneTheme(
  events: readonly MemoryEventView[],
  counts: Record<EventAction, number>,
): string {
  if (events.length === 0) return '记忆更新';

  // Strictly match on this date's actual change_reason & diff_summary (NEVER memory_title,
  // which may carry a future/final title rather than what happened on this specific date).
  const reasonsText = events.map((e) => e.change_reason).join(' ');
  const diffsText = events.map((e) => e.diff_summary).join(' ');
  const combined = `${reasonsText} ${diffsText}`;

  // 1. Highest-signal audit state transitions (INVALIDATE / FLAG_DISPUTE)
  if (counts.INVALIDATE > 0) {
    if (/(?:行政处罚|处罚决定|系统性造假|证监会)/.test(combined)) return '行政处罚·失效';
    if (/(?:摘牌|退市)/.test(combined)) return '摘牌退市·失效';
    if (/(?:澄清|传闻|并购|收购)/.test(combined)) return '传闻澄清·失效';
    const invEvt = events.find((e) => e.action === 'INVALIDATE') ?? events[0]!;
    return `${shortenTopicForTheme(invEvt.topic_key)}·失效`;
  }

  if (counts.FLAG_DISPUTE > 0) {
    if (/(?:立案|曝光|拦截询证|造假)/.test(combined)) return '曝光立案·争议';
    if (/(?:集中度|穿透|客户)/.test(combined)) return '客户集中·争议';
    const dispEvt = events.find((e) => e.action === 'FLAG_DISPUTE') ?? events[0]!;
    return `${shortenTopicForTheme(dispEvt.topic_key)}·争议`;
  }

  // 2. Single-event calendar milestone -> specific business trigger or topic label
  if (events.length === 1) {
    const only = events[0]!;
    if (/(?:一轮.*问询|下发一轮)/.test(combined)) return '一轮问询下发';
    if (/(?:二轮.*问询|发出二轮)/.test(combined)) return '二轮问询下发';
    const semiMatch = combined.match(/(20\d{2})\s*(?:半年报|H1)/i);
    if (semiMatch) return `${semiMatch[1]!.slice(2)}半年报更新`;
    const annualMatch = combined.match(/(20\d{2})\s*年报/);
    if (annualMatch) return `${annualMatch[1]!.slice(2)}年报更新`;
    return TOPIC_MAP[only.topic_key]?.label ?? only.topic_key;
  }

  // 3. Multi-event business milestones (ordered from most concrete corporate event to periodic report)
  if (/(?:摘牌公告|北交所摘牌|强制退市|摘牌终局)/.test(combined)) return '摘牌终局公告';
  if (/(?:上市委过会|过会当日|审议意见)/.test(combined)) return '上市委过会审议';
  if (/(?:二轮.*回复|二轮问询.*核查)/.test(combined)) return '二轮回复·核查';
  if (/(?:一轮.*回复|首轮.*回复)/.test(combined)) return '一轮回复·整改';
  if (/(?:招股书|招股说明书)/.test(combined)) return '招股书初建底座';
  if (/(?:差错更正|无法表示意见|扫描件精校)/.test(combined)) return '差错更正·审计';
  if (/(?:重组终止当日|二轮重组终止|重组正式终止|终止.*重组)/.test(combined)) return '二轮重组终止';
  if (/(?:久拖|进展公告.*未签|第\d+份进展)/.test(combined)) return '重组久拖进展';
  if (/(?:重启二轮|二轮重大资产重组)/.test(combined)) return '重启二轮重组';
  if (/(?:股权交割|工商变更|交割落地)/.test(combined)) return '首轮股权交割';
  if (/(?:调减为|降为参股|调整购买资产)/.test(combined)) return '并购方案调整';
  if (/(?:首轮重组|并购重组全流程|启动.*并购)/.test(combined)) return '首轮并购立项';
  if (/(?:保荐机构核查|保荐.*核查意见)/.test(combined)) return '保荐核查·建卡';
  if (/(?:业绩补偿|应赔)/.test(combined) && /(20\d{2})\s*年报/.test(combined)) {
    const yr = combined.match(/(20\d{2})\s*年报/)?.[1]?.slice(2);
    return yr ? `${yr}年报·业绩补偿` : '年报·业绩补偿';
  }
  if (/(?:业绩承诺|业绩完成率|未达标)/.test(combined)) return '业绩承诺核查';
  if (/(?:全周期复核|全额转固|收官)/.test(combined) && /(20\d{2})\s*年报/.test(combined)) {
    const yr = combined.match(/(20\d{2})\s*年报/)?.[1]?.slice(2);
    return yr ? `${yr}年报收官` : '年报全周期收官';
  }
  if (/(?:试生产|全部投产|投产公告)/.test(combined)) return '项目试产投产';
  if (/(?:立项启动|投资公告|立项冷启动)/.test(combined)) return '项目立项建档';
  if (/(?:确认核实|对话自动捕获|人工穿透)/.test(combined)) return '问询与人工核查';

  // Periodic semi-annual / annual report batch (pick most-mentioned year)
  const reportHits = new Map<string, number>();
  for (const m of combined.matchAll(/(20\d{2})\s*(半年报|年报)/g)) {
    const key = `${m[1]!.slice(2)}${m[2]!}`;
    reportHits.set(key, (reportHits.get(key) ?? 0) + 1);
  }
  if (reportHits.size > 0) {
    const [topPeriod] = [...reportHits.entries()].sort((a, b) => b[1] - a[1])[0]!;
    if (counts.ADD === events.length) return `${topPeriod}建档`;
    return `${topPeriod}更新`;
  }

  if (/(?:问询|人工复核|穿透核查)/.test(combined)) {
    return '问询与人工核查';
  }

  // 4. General deterministic fallback by dominant category / lead topic
  const priorityTopic =
    events.find(
      (e) =>
        e.memory_category === 'major_event' ||
        e.memory_category === 'tracking_issue' ||
        e.memory_category === 'review_record',
    ) ?? events[0]!;
  const catCounts = new Map<MemoryCategory, number>();
  for (const e of events) {
    catCounts.set(e.memory_category, (catCounts.get(e.memory_category) ?? 0) + 1);
  }
  const [topCat] = [...catCounts.entries()].sort((a, b) => b[1] - a[1])[0]!;
  const verb = counts.ADD === events.length ? '建档' : '更新';
  if (events.length >= 4) {
    return `${CATEGORY_MAP[topCat]?.shortLabel ?? '多维'}${verb}`;
  }
  return `${shortenTopicForTheme(priorityTopic.topic_key)}等${verb}`;
}

function formatMilestoneSummary(
  events: readonly MemoryEventView[],
  counts: Record<EventAction, number>,
): string {
  if (events.length === 1) {
    const only = events[0]!;
    return TOPIC_MAP[only.topic_key]?.label ?? only.topic_key;
  }
  const parts: string[] = [];
  if (counts.FLAG_DISPUTE > 0) parts.push(`争议${counts.FLAG_DISPUTE}`);
  if (counts.INVALIDATE > 0) parts.push(`失效${counts.INVALIDATE}`);
  if (counts.UPDATE > 0) parts.push(`更新${counts.UPDATE}`);
  if (counts.ADD > 0) parts.push(`新增${counts.ADD}`);
  if (parts.length === 1) {
    const single = parts[0]!;
    return `${single} 项`;
  }
  return parts.slice(0, 2).join(' · ') + (parts.length > 2 ? '…' : '');
}

/**
 * Aggregates chronological evolution events into ONE milestone node per calendar date (YYYY-MM-DD).
 * Strictly enforces <= as_of temporal isolation.
 */
export function buildEvolutionDateMilestoneLayout(
  events: readonly MemoryEventView[],
  asOf: string | null,
): TimelineDateMilestoneModel {
  const actionCounts: Record<EventAction, number> = {
    ADD: 0,
    UPDATE: 0,
    FLAG_DISPUTE: 0,
    INVALIDATE: 0,
  };

  const safeEvents = events.filter((evt) => isTimestampAtOrBefore(evt.changed_at, asOf));
  for (const evt of safeEvents) {
    actionCounts[evt.action] += 1;
  }

  const chronological = [...safeEvents].sort((a, b) => {
    const ta = Date.parse(a.changed_at);
    const tb = Date.parse(b.changed_at);
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
    if (a.to_version !== b.to_version) return a.to_version - b.to_version;
    return a.event_id.localeCompare(b.event_id);
  });

  const byDate = new Map<string, MemoryEventView[]>();
  for (const evt of chronological) {
    const dateKey = evt.changed_at.slice(0, 10);
    const list = byDate.get(dateKey) ?? [];
    list.push(evt);
    byDate.set(dateKey, list);
  }

  const orderedDates = Array.from(byDate.keys()).sort((a, b) => a.localeCompare(b));
  const leftPad = 78;
  const step = 150;
  const rightPad = asOf ? 176 : 82;
  const minWidth = 600;

  let prevMonth = '';
  const milestones: TimelineDateMilestone[] = orderedDates.map((fullDate, index) => {
    const rawList = byDate.get(fullDate)!;
    const sortedDayEvents = [...rawList].sort((a, b) => {
      const rankDiff = eventActionAttentionRank(a.action) - eventActionAttentionRank(b.action);
      if (rankDiff !== 0) return rankDiff;
      const ta = Date.parse(a.changed_at);
      const tb = Date.parse(b.changed_at);
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
      return a.event_id.localeCompare(b.event_id);
    });

    const dayCounts: Record<EventAction, number> = {
      ADD: 0,
      UPDATE: 0,
      FLAG_DISPUTE: 0,
      INVALIDATE: 0,
    };
    for (const evt of sortedDayEvents) {
      dayCounts[evt.action] += 1;
    }

    const dominantAction: EventAction =
      dayCounts.FLAG_DISPUTE > 0
        ? 'FLAG_DISPUTE'
        : dayCounts.INVALIDATE > 0
          ? 'INVALIDATE'
          : dayCounts.UPDATE > 0
            ? 'UPDATE'
            : 'ADD';

    const monthKey = fullDate.slice(0, 7);
    const showMonthTick = monthKey !== prevMonth;
    prevMonth = monthKey;

    const topicLabels = Array.from(
      new Set(sortedDayEvents.map((e) => TOPIC_MAP[e.topic_key]?.label ?? e.topic_key)),
    );

    return {
      fullDate,
      dateLabel: fullDate.slice(2),
      monthKey,
      showMonthTick,
      index,
      x: leftPad + index * step,
      events: sortedDayEvents,
      primaryEvent: sortedDayEvents[0]!,
      actionCounts: dayCounts,
      dominantAction,
      summaryLabel: formatMilestoneSummary(sortedDayEvents, dayCounts),
      themeLabel: deriveDateMilestoneTheme(sortedDayEvents, dayCounts),
      topicLabels,
      hasAttention: dayCounts.FLAG_DISPUTE > 0 || dayCounts.INVALIDATE > 0,
    };
  });

  const contentSpan =
    milestones.length > 0 ? leftPad + (milestones.length - 1) * step + rightPad : minWidth;
  const totalWidth = Math.max(minWidth, contentSpan);

  if (milestones.length > 1 && contentSpan < minWidth) {
    const usableRight = asOf ? totalWidth - 172 : totalWidth - 62;
    const spreadStep = (usableRight - leftPad) / (milestones.length - 1);
    for (let i = 0; i < milestones.length; i += 1) {
      milestones[i]!.x = Math.round(leftPad + i * spreadStep);
    }
  } else if (milestones.length === 1) {
    milestones[0]!.x = asOf ? Math.round((totalWidth - 160) / 2) : Math.round(totalWidth / 2);
  }

  return {
    milestones,
    totalEvents: chronological.length,
    totalWidth,
    cutoffX: asOf ? totalWidth - 76 : null,
    cutoffLabel: asOf ? asOf.slice(0, 10) : null,
    actionCounts,
  };
}

// ============================================================================
// 6. Attention Spotlight & Bilateral Company Topic Relation Map
// ============================================================================

export interface AttentionSpotlightItem {
  memoryId: string;
  topicLabel: string;
  categoryShortLabel: string;
  impression: string;
  version: number;
  isDisputed: boolean;
  isActiveRisk: boolean;
  isOpenTracking: boolean;
  trackingLabel: string | null;
  record: MemoryRecordView;
}

/**
 * Extracts high-signal attention items (disputed, active risk, open tracking) strictly from <= as_of active memories.
 */
export function buildAttentionSpotlightItems(
  memories: readonly MemoryRecordView[],
  asOf: string | null,
): AttentionSpotlightItem[] {
  const items: AttentionSpotlightItem[] = [];
  for (const rec of memories) {
    const snap = rec.current;
    if (snap.lifecycle_status !== 'active') continue;
    if (!isTimestampAtOrBefore(snap.changed_at, asOf)) continue;
    const isDisputed = snap.verification_status === 'disputed';
    const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);
    const openTracking = isOpenTrackingStatus(snap.tracking_status);
    if (!isDisputed && !activeRisk && !openTracking) continue;
    items.push({
      memoryId: rec.memory_id,
      topicLabel: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
      categoryShortLabel: CATEGORY_MAP[snap.memory_category]?.shortLabel ?? '',
      impression: snap.impression ?? snap.title,
      version: snap.version,
      isDisputed,
      isActiveRisk: activeRisk,
      isOpenTracking: openTracking,
      trackingLabel:
        openTracking && snap.tracking_status ? TRACKING_LABELS[snap.tracking_status] : null,
      record: rec,
    });
  }

  return items.sort((a, b) => {
    const score = (item: AttentionSpotlightItem) =>
      (item.isDisputed ? 0 : 4) + (item.isActiveRisk ? 0 : 2) + (item.isOpenTracking ? 0 : 1);
    const diff = score(a) - score(b);
    if (diff !== 0) return diff;
    return a.memoryId.localeCompare(b.memoryId);
  });
}

export interface TopicMapNode {
  memoryId: string;
  topicKey: string;
  topicLabel: string;
  category: MemoryCategory;
  categoryShortLabel: string;
  impression: string;
  version: number;
  verificationStatus: VerificationStatus;
  lifecycleStatus: LifecycleStatus;
  isDisputed: boolean;
  isActiveRisk: boolean;
  isOpenTracking: boolean;
  trackingLabel: string | null;
  reportPeriods: string[];
  sourceCount: number;
  relatedIds: string[];
  record: MemoryRecordView;
}

export interface TopicMapDomainGroup {
  category: MemoryCategory;
  label: string;
  shortLabel: string;
  side: 'left' | 'right';
  coveredTopics: number;
  totalTopics: number;
  nodes: TopicMapNode[];
  disputedCount: number;
  riskCount: number;
}

export interface TopicMapRelationEdge {
  id: string;
  fromId: string;
  toId: string;
  isCrossDomain: boolean;
  isAttention: boolean;
}

export interface CompanyTopicRelationMapModel {
  companyName: string;
  sector: string;
  activeCount: number;
  coreCovered: number;
  coreTotal: number;
  corePct: number;
  disputedCount: number;
  riskCount: number;
  dataIncomplete: boolean;
  leftDomains: TopicMapDomainGroup[];
  rightDomains: TopicMapDomainGroup[];
  relationEdges: TopicMapRelationEdge[];
  totalNodes: number;
}

const LEFT_MAP_CATEGORIES = new Set<MemoryCategory>([
  'company_profile',
  'financial_characteristics',
]);

function resolveMemoryRecordsAtAsOf(
  memories: readonly MemoryRecordView[],
  asOf: string | null,
): MemoryRecordView[] {
  if (asOf === null) return [...memories];
  const resolved: MemoryRecordView[] = [];
  for (const rec of memories) {
    const pool = rec.versions.length > 0 ? rec.versions : [rec.current];
    const visibleVersions = pool
      .filter((snap) => isTimestampAtOrBefore(snap.changed_at, asOf))
      .sort((a, b) => b.version - a.version);
    if (visibleVersions.length === 0) continue;
    resolved.push({
      ...rec,
      current: visibleVersions[0]!,
      versions: visibleVersions,
      is_as_of_historical: true,
    });
  }
  return resolved;
}

/**
 * Builds a deterministic bilateral Hub-and-Spoke Cognitive Topic Map for a single company,
 * strictly respecting <= as_of historical version rollback and real related_memory_ids edges.
 */
export function buildCompanyTopicRelationMap(params: {
  profile: CompanyProfileView;
  memories: readonly MemoryRecordView[];
  asOf: string | null;
}): CompanyTopicRelationMapModel {
  const { profile, memories, asOf } = params;
  const safeMemories = resolveMemoryRecordsAtAsOf(memories, asOf);
  const visibleIds = new Set(safeMemories.map((rec) => rec.memory_id));
  const categorySummaryMap = new Map(
    profile.categories_summary.map((s) => [s.category, s]),
  );

  const nodeById = new Map<string, TopicMapNode>();
  const nodesByCat = new Map<MemoryCategory, TopicMapNode[]>();
  for (const cat of MEMORY_CATEGORIES) {
    nodesByCat.set(cat.key, []);
  }

  for (const rec of safeMemories) {
    const snap = rec.current;
    const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);
    const openTracking = isOpenTrackingStatus(snap.tracking_status);
    const relatedIds = Array.from(
      new Set(
        snap.related_memory_ids.filter(
          (targetId) => targetId !== rec.memory_id && visibleIds.has(targetId),
        ),
      ),
    );

    const node: TopicMapNode = {
      memoryId: rec.memory_id,
      topicKey: snap.topic_key,
      topicLabel: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
      category: snap.memory_category,
      categoryShortLabel: CATEGORY_MAP[snap.memory_category]?.shortLabel ?? '',
      impression: snap.impression ?? snap.title,
      version: snap.version,
      verificationStatus: snap.verification_status,
      lifecycleStatus: snap.lifecycle_status,
      isDisputed: snap.verification_status === 'disputed',
      isActiveRisk: activeRisk,
      isOpenTracking: openTracking,
      trackingLabel:
        openTracking && snap.tracking_status ? TRACKING_LABELS[snap.tracking_status] : null,
      reportPeriods: [...snap.report_periods],
      sourceCount: snap.source_refs.length,
      relatedIds,
      record: rec,
    };

    nodeById.set(node.memoryId, node);
    nodesByCat.get(snap.memory_category)?.push(node);
  }

  // Build deduplicated undirected relation edges strictly among visible nodes
  const edgeKeys = new Set<string>();
  const relationEdges: TopicMapRelationEdge[] = [];
  for (const node of nodeById.values()) {
    for (const targetId of node.relatedIds) {
      const target = nodeById.get(targetId);
      if (!target) continue;
      const [a, b] = node.memoryId < targetId ? [node.memoryId, targetId] : [targetId, node.memoryId];
      const key = `${a}::${b}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      // Mirror symmetric lookup so hovering either end illuminates both sides
      if (!target.relatedIds.includes(node.memoryId)) {
        target.relatedIds.push(node.memoryId);
      }
      relationEdges.push({
        id: `tmap-rel:${a}:${b}`,
        fromId: a,
        toId: b,
        isCrossDomain: node.category !== target.category,
        isAttention:
          node.isDisputed || node.isActiveRisk || target.isDisputed || target.isActiveRisk,
      });
    }
  }

  const buildDomainGroup = (cat: (typeof MEMORY_CATEGORIES)[number]): TopicMapDomainGroup => {
    const rawNodes = nodesByCat.get(cat.key) ?? [];
    const sorted = [...rawNodes].sort((a, b) => {
      const rank = (n: TopicMapNode) =>
        (n.isDisputed ? 0 : 4) + (n.isActiveRisk ? 0 : 2) + (n.isOpenTracking ? 0 : 1);
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      return (TOPIC_ORDER[a.topicKey] ?? 999) - (TOPIC_ORDER[b.topicKey] ?? 999);
    });
    const summary = categorySummaryMap.get(cat.key);
    return {
      category: cat.key,
      label: cat.label,
      shortLabel: cat.shortLabel,
      side: LEFT_MAP_CATEGORIES.has(cat.key) ? 'left' : 'right',
      coveredTopics: summary?.covered_topics ?? new Set(sorted.map((n) => n.topicKey)).size,
      totalTopics: summary?.total_topics ?? 0,
      nodes: sorted,
      disputedCount: sorted.filter((n) => n.isDisputed).length,
      riskCount: sorted.filter((n) => n.isActiveRisk).length,
    };
  };

  const allDomains = MEMORY_CATEGORIES.map(buildDomainGroup);
  return {
    companyName: profile.company.name,
    sector: profile.company.sector.replace(/^专精特新\s*·\s*/, ''),
    activeCount: safeMemories.length,
    coreCovered: profile.core_topics_covered,
    coreTotal: profile.core_topics_total,
    corePct: profile.core_coverage_pct,
    disputedCount: profile.disputed_count,
    riskCount: profile.risk_count,
    dataIncomplete: profile.data_incomplete,
    leftDomains: allDomains.filter((d) => d.side === 'left'),
    rightDomains: allDomains.filter((d) => d.side === 'right'),
    relationEdges,
    totalNodes: safeMemories.length,
  };
}

export type CausalStageKey = 'foundation' | 'impact' | 'outcome';

export interface CausalChainNode {
  memoryId: string;
  topicKey: string;
  topicLabel: string;
  category: MemoryCategory;
  categoryShortLabel: string;
  stage: CausalStageKey;
  title: string;
  impression: string;
  version: number;
  isAnchor: boolean;
  isDisputed: boolean;
  isActiveRisk: boolean;
  isOpenTracking: boolean;
  lifecycleStatus: LifecycleStatus;
  statusLabel: string | null;
  statusTone: 'disputed' | 'risk' | 'tracking' | 'pending' | 'invalidated' | null;
  relatedIds: string[];
  record: MemoryRecordView;
}

export interface CausalChainStageGroup {
  stage: CausalStageKey;
  label: string;
  nodes: CausalChainNode[];
}

export interface CoreCausalChain {
  id: string;
  title: string;
  tone: 'disputed' | 'risk' | 'tracking' | 'neutral';
  toneLabel: string;
  anchorMemoryId: string;
  stages: CausalChainStageGroup[];
  nodeIds: string[];
  edgePairs: Array<[string, string]>;
  /** Exact count of real edges directly connecting stages[i] to stages[i + 1] (length = max(0, stages.length - 1)). */
  adjacentStageEdgeCounts: number[];
  /** Count of edgePairs whose two endpoints belong to distinct V1.3 topic_keys. */
  crossTopicEdgeCount: number;
}

export interface CoreCausalChainsModel {
  companyName: string;
  totalMemories: number;
  connectedMemoriesCount: number;
  chains: CoreCausalChain[];
  /** Total memories not included in the selected core threads (otherConnectedCount + isolatedMemoriesCount). */
  unlinkedCount: number;
  /** Memories that have real related_memory_ids edges but were not selected into the top core threads. */
  otherConnectedCount: number;
  /** Memories that genuinely have zero visible related_memory_ids edges at this as_of cutoff. */
  isolatedMemoriesCount: number;
}

const CAUSAL_STAGE_ORDER: readonly CausalStageKey[] = ['foundation', 'impact', 'outcome'];

const CAUSAL_STAGE_LABELS: Record<CausalStageKey, string> = {
  foundation: '基础画像与结构特征',
  impact: '关键事件与财务表现',
  outcome: '跟踪进展与核查记录',
};

const FOUNDATION_FINANCE_TOPICS = new Set<string>([
  'concentration_dependence',
  'working_capital',
]);

function classifyCausalStage(rec: MemoryRecordView): CausalStageKey {
  const snap = rec.current;
  if (snap.memory_category === 'company_profile') return 'foundation';
  if (
    snap.memory_category === 'financial_characteristics' &&
    FOUNDATION_FINANCE_TOPICS.has(snap.topic_key)
  ) {
    return 'foundation';
  }
  if (
    snap.memory_category === 'major_event' ||
    snap.memory_category === 'financial_characteristics'
  ) {
    return 'impact';
  }
  return 'outcome';
}

function resolveCausalNodeStatus(rec: MemoryRecordView): {
  label: string | null;
  tone: CausalChainNode['statusTone'];
} {
  const snap = rec.current;
  if (snap.lifecycle_status === 'invalidated') {
    return { label: '已失效', tone: 'invalidated' };
  }
  if (snap.verification_status === 'disputed') {
    return { label: '存在争议', tone: 'disputed' };
  }
  if (isActiveRisk(snap.memory_type, snap.risk_status)) {
    return { label: snap.risk_status ? RISK_LABELS[snap.risk_status] : '活跃风险', tone: 'risk' };
  }
  if (isOpenTrackingStatus(snap.tracking_status) && snap.tracking_status) {
    return { label: TRACKING_LABELS[snap.tracking_status], tone: 'tracking' };
  }
  if (snap.verification_status === 'pending') {
    return { label: '待复核', tone: 'pending' };
  }
  if (snap.verification_status === 'unverified') {
    return { label: '待核实', tone: 'pending' };
  }
  if (snap.tracking_status === 'completed' || snap.tracking_status === 'terminated') {
    return { label: TRACKING_LABELS[snap.tracking_status], tone: null };
  }
  return { label: null, tone: null };
}

/**
 * Deterministically clusters real <= as_of related_memory_ids edges into 1-3 high-signal
 * cross-stage associative threads ("基础画像与结构特征 · 关键事件与财务表现 · 跟踪进展与核查记录").
 * - Rolls back each memory's versions strictly to the latest version <= as_of (never drops older valid versions).
 * - Requires every thread to span >= 2 distinct stages AND contain >= 1 real cross-stage relation edge.
 * - Never asserts unverified causal direction and never fabricates edges.
 */
export function buildCoreCausalChains(params: {
  profile: CompanyProfileView;
  memories: readonly MemoryRecordView[];
  asOf: string | null;
  maxChains?: number;
}): CoreCausalChainsModel {
  const { profile, memories, asOf, maxChains = 3 } = params;
  const safeMemories = resolveMemoryRecordsAtAsOf(memories, asOf);
  const recById = new Map(safeMemories.map((rec) => [rec.memory_id, rec]));

  // Symmetric undirected adjacency strictly within as_of-visible memories
  const adj = new Map<string, Set<string>>();
  for (const rec of safeMemories) {
    if (!adj.has(rec.memory_id)) adj.set(rec.memory_id, new Set());
    for (const targetId of rec.current.related_memory_ids) {
      if (targetId === rec.memory_id || !recById.has(targetId)) continue;
      adj.get(rec.memory_id)!.add(targetId);
      if (!adj.has(targetId)) adj.set(targetId, new Set());
      adj.get(targetId)!.add(rec.memory_id);
    }
  }

  // Broad omnibus review memos linking >=4 items act as meta-summaries rather than specific bridges
  const omnibusReviewIds = new Set(
    safeMemories
      .filter(
        (rec) =>
          rec.current.memory_category === 'review_record' &&
          (adj.get(rec.memory_id)?.size ?? 0) >= 4,
      )
      .map((rec) => rec.memory_id),
  );

  const anchorScore = (rec: MemoryRecordView): number => {
    const snap = rec.current;
    const deg = adj.get(rec.memory_id)?.size ?? 0;
    if (deg === 0 || omnibusReviewIds.has(rec.memory_id)) return -1;
    let score = 0;
    if (snap.verification_status === 'disputed') score = 100;
    else if (isActiveRisk(snap.memory_type, snap.risk_status)) score = 85;
    else if (isOpenTrackingStatus(snap.tracking_status)) score = 65;
    else if (snap.memory_category === 'major_event' && deg >= 2) score = 50;
    else if (snap.memory_category === 'tracking_issue' && deg >= 2) score = 38;
    else if (snap.memory_category === 'review_record' && deg >= 2) score = 32;
    else if (deg >= 2) score = 20;
    else if (snap.memory_category === 'major_event') score = 14;
    else score = 6;
    return score + Math.min(deg, 6);
  };

  const candidates = [...safeMemories]
    .filter((rec) => anchorScore(rec) > 0)
    .sort((a, b) => {
      const diff = anchorScore(b) - anchorScore(a);
      if (diff !== 0) return diff;
      return (TOPIC_ORDER[a.current.topic_key] ?? 999) - (TOPIC_ORDER[b.current.topic_key] ?? 999);
    });

  const coveredIds = new Set<string>();
  const acceptedNodeSets: Set<string>[] = [];
  const chains: CoreCausalChain[] = [];

  for (const anchor of candidates) {
    if (chains.length >= maxChains) break;
    const anchorId = anchor.memory_id;
    const anchorSnap = anchor.current;
    const isPriorityAnchor =
      anchorSnap.verification_status === 'disputed' ||
      isActiveRisk(anchorSnap.memory_type, anchorSnap.risk_status);

    // Strictly exclude omnibus review memos (never fall back to re-introducing excluded nodes)
    const directNeighbors = Array.from(adj.get(anchorId) ?? []).filter(
      (id) => !omnibusReviewIds.has(id),
    );
    if (directNeighbors.length === 0) continue;

    // Collect candidate pool: anchor + 1-hop neighbors + optional 2-hop neighbors to fill missing stages
    const memberIds = new Set<string>([anchorId]);
    const anchorStage = classifyCausalStage(anchor);
    const presentStages = new Set<CausalStageKey>([anchorStage]);

    const rankNeighbor = (id: string): number => {
      const rec = recById.get(id);
      if (!rec) return -1;
      const snap = rec.current;
      const st = classifyCausalStage(rec);
      let s = 0;
      if (!presentStages.has(st)) s += 30;
      if (snap.verification_status === 'disputed') s += 25;
      if (isActiveRisk(snap.memory_type, snap.risk_status)) s += 20;
      if (snap.memory_category === 'major_event') s += 16;
      if (snap.memory_category === 'financial_characteristics') s += 12;
      if (snap.memory_category === 'company_profile') s += 10;
      if (!coveredIds.has(id)) s += 8;
      s += Math.min(adj.get(id)?.size ?? 0, 5);
      return s;
    };

    const sortedDirect = [...directNeighbors].sort((a, b) => rankNeighbor(b) - rankNeighbor(a));
    for (const nid of sortedDirect) {
      if (memberIds.size >= 6) break;
      memberIds.add(nid);
      const nRec = recById.get(nid);
      if (nRec) presentStages.add(classifyCausalStage(nRec));
    }

    // If thread still has < 5 nodes and is missing stages, pull at most 2 high-signal 2-hop nodes
    if (memberIds.size < 5 && presentStages.size < 3) {
      const twoHopPool = new Set<string>();
      for (const nid of Array.from(memberIds)) {
        if (nid === anchorId || omnibusReviewIds.has(nid)) continue;
        for (const hop2 of adj.get(nid) ?? []) {
          if (!memberIds.has(hop2) && !omnibusReviewIds.has(hop2)) {
            const hop2Rec = recById.get(hop2);
            if (hop2Rec && !presentStages.has(classifyCausalStage(hop2Rec))) {
              twoHopPool.add(hop2);
            }
          }
        }
      }
      const sortedTwoHop = Array.from(twoHopPool).sort((a, b) => rankNeighbor(b) - rankNeighbor(a));
      let addedTwoHop = 0;
      for (const h2 of sortedTwoHop) {
        if (memberIds.size >= 5 || addedTwoHop >= 2) break;
        memberIds.add(h2);
        addedTwoHop += 1;
        const h2Rec = recById.get(h2);
        if (h2Rec) presentStages.add(classifyCausalStage(h2Rec));
      }
    }

    const memberList = Array.from(memberIds);

    // Build edges first so we can verify cross-stage associative linkage (Major 4)
    const edgeSet = new Set<string>();
    const edgePairs: Array<[string, string]> = [];
    let hasCrossStageEdge = false;
    for (const id of memberList) {
      for (const nb of adj.get(id) ?? []) {
        if (!memberIds.has(nb)) continue;
        const [u, v] = id < nb ? [id, nb] : [nb, id];
        const key = `${u}::${v}`;
        if (edgeSet.has(key)) continue;
        edgeSet.add(key);
        edgePairs.push([u, v]);
        const ru = recById.get(u);
        const rv = recById.get(v);
        if (ru && rv && classifyCausalStage(ru) !== classifyCausalStage(rv)) {
          hasCrossStageEdge = true;
        }
      }
    }

    // Enforce genuine cross-stage associative structure (>= 2 stages AND >= 1 cross-stage edge)
    if (presentStages.size < 2 || !hasCrossStageEdge) continue;

    // Unified overlap & Jaccard similarity guard for ALL anchors including priority anchors (Minor 1)
    const newCount = memberList.filter((id) => !coveredIds.has(id)).length;
    if (chains.length > 0) {
      const noveltyRatio = newCount / memberList.length;
      let maxJaccard = 0;
      for (const prevSet of acceptedNodeSets) {
        let intersection = 0;
        for (const id of memberIds) {
          if (prevSet.has(id)) intersection += 1;
        }
        const union = prevSet.size + memberIds.size - intersection;
        const jaccard = union > 0 ? intersection / union : 0;
        if (jaccard > maxJaccard) maxJaccard = jaccard;
      }
      if (maxJaccard >= 0.6) continue;
      if (isPriorityAnchor) {
        if (newCount === 0 || (newCount < 2 && noveltyRatio < 0.35)) continue;
      } else {
        if (newCount < 2 || noveltyRatio < 0.5) continue;
      }
    }

    for (const id of memberList) coveredIds.add(id);
    acceptedNodeSets.push(memberIds);

    // Build stage groups (Foundation -> Impact -> Outcome)
    const stageBuckets = new Map<CausalStageKey, CausalChainNode[]>();
    for (const sk of CAUSAL_STAGE_ORDER) stageBuckets.set(sk, []);

    for (const id of memberList) {
      const rec = recById.get(id)!;
      const snap = rec.current;
      const st = classifyCausalStage(rec);
      const status = resolveCausalNodeStatus(rec);
      const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);
      const openTracking = isOpenTrackingStatus(snap.tracking_status);
      stageBuckets.get(st)!.push({
        memoryId: rec.memory_id,
        topicKey: snap.topic_key,
        topicLabel: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
        category: snap.memory_category,
        categoryShortLabel: CATEGORY_MAP[snap.memory_category]?.shortLabel ?? '',
        stage: st,
        title: snap.title,
        impression: snap.impression ?? snap.title,
        version: snap.version,
        isAnchor: id === anchorId,
        isDisputed: snap.verification_status === 'disputed',
        isActiveRisk: activeRisk,
        isOpenTracking: openTracking,
        lifecycleStatus: snap.lifecycle_status,
        statusLabel: status.label,
        statusTone: status.tone,
        relatedIds: Array.from(adj.get(id) ?? []).filter((rid) => memberIds.has(rid)),
        record: rec,
      });
    }

    const stages: CausalChainStageGroup[] = CAUSAL_STAGE_ORDER.map((sk) => {
      const nodes = stageBuckets.get(sk)!;
      nodes.sort((a, b) => {
        if (a.isAnchor !== b.isAnchor) return a.isAnchor ? -1 : 1;
        return (TOPIC_ORDER[a.topicKey] ?? 999) - (TOPIC_ORDER[b.topicKey] ?? 999);
      });
      return {
        stage: sk,
        label: CAUSAL_STAGE_LABELS[sk],
        nodes,
      };
    }).filter((g) => g.nodes.length > 0);

    const hasDisputed = memberList.some(
      (id) => recById.get(id)?.current.verification_status === 'disputed',
    );
    const hasRisk = memberList.some((id) => {
      const s = recById.get(id)?.current;
      return s ? isActiveRisk(s.memory_type, s.risk_status) : false;
    });
    const hasTracking = memberList.some((id) => {
      const s = recById.get(id)?.current;
      return s ? isOpenTrackingStatus(s.tracking_status) : false;
    });

    const tone: CoreCausalChain['tone'] = hasDisputed
      ? 'disputed'
      : hasRisk
        ? 'risk'
        : hasTracking
          ? 'tracking'
          : 'neutral';
    const toneLabel =
      tone === 'disputed'
        ? '争议关联脉络'
        : tone === 'risk'
          ? '风险关联脉络'
          : tone === 'tracking'
            ? '跟踪关联脉络'
            : '业务与财务脉络';

    const adjacentStageEdgeCounts: number[] = [];
    for (let stIdx = 0; stIdx < stages.length - 1; stIdx += 1) {
      const leftIds = new Set(stages[stIdx]!.nodes.map((n) => n.memoryId));
      const rightIds = new Set(stages[stIdx + 1]!.nodes.map((n) => n.memoryId));
      const directCount = edgePairs.filter(
        ([u, v]) => (leftIds.has(u) && rightIds.has(v)) || (leftIds.has(v) && rightIds.has(u)),
      ).length;
      adjacentStageEdgeCounts.push(directCount);
    }

    const crossTopicEdgeCount = edgePairs.filter(([u, v]) => {
      const ru = recById.get(u);
      const rv = recById.get(v);
      return Boolean(ru && rv && ru.current.topic_key !== rv.current.topic_key);
    }).length;

    chains.push({
      id: `chain-${anchorId}`,
      title: anchorSnap.title,
      tone,
      toneLabel,
      anchorMemoryId: anchorId,
      stages,
      nodeIds: memberList,
      edgePairs,
      adjacentStageEdgeCounts,
      crossTopicEdgeCount,
    });
  }

  const connectedMemoriesCount = Array.from(adj.values()).filter((s) => s.size > 0).length;
  const isolatedMemoriesCount = safeMemories.filter(
    (rec) => (adj.get(rec.memory_id)?.size ?? 0) === 0,
  ).length;
  const otherConnectedCount = safeMemories.filter(
    (rec) => (adj.get(rec.memory_id)?.size ?? 0) > 0 && !coveredIds.has(rec.memory_id),
  ).length;

  return {
    companyName: profile.company.name,
    totalMemories: safeMemories.length,
    connectedMemoriesCount,
    chains,
    unlinkedCount: otherConnectedCount + isolatedMemoriesCount,
    otherConnectedCount,
    isolatedMemoriesCount,
  };
}

// ============================================================================
// 7. Executive Brief, Horizontal AsOf Bar, and Key Milestone Lifecycle Tracks
// ============================================================================

export function getPreferredScrollBehavior(): ScrollBehavior {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return 'auto';
  }
  return 'smooth';
}

export interface BriefBulletItem {
  memoryId: string;
  version: number;
  topicLabel: string;
  text: string;
  tone: 'positive' | 'risk' | 'disputed' | 'tracking' | 'neutral';
  statusLabel: string;
  statusTone: 'verified' | 'risk' | 'disputed' | 'tracking' | 'pending' | 'unverified' | 'neutral';
  record: MemoryRecordView;
}

export interface ExecutiveBriefModel {
  companyCode: string;
  companyName: string;
  recentFocus: string;
  overallPosture: string;
  highlights: BriefBulletItem[];
  risksAndConcerns: BriefBulletItem[];
  followupText: string;
  followupOrigin: 'formal_memory' | 'company_synthesis' | 'empty';
  cutoffLabel: string;
  activeCount: number;
  verifiedCount: number;
  pendingCount: number;
  unverifiedCount: number;
  riskCount: number;
  disputedCount: number;
  openTrackingCount: number;
  invalidatedCount: number;
  coreCovered: number;
  coreTotal: number;
}

export interface MilestoneStatusBadge {
  label: string;
  tone: 'verified' | 'pending' | 'unverified' | 'disputed' | 'risk' | 'tracking' | 'invalidated';
}

export interface KeyMilestoneStage {
  version: number;
  dateLabel: string;
  fullDate: string;
  stageLabel: string;
  detailText: string;
  tone:
    | 'progress'
    | 'completed'
    | 'waiting'
    | 'monitoring'
    | 'disputed'
    | 'risk'
    | 'terminated'
    | 'invalidated'
    | 'unverified';
  isLatest: boolean;
  lifecycleStatus: LifecycleStatus;
  verificationStatus: VerificationStatus;
  riskStatus: RiskStatus | null;
  trackingStatus: TrackingStatus | null;
  isActiveRisk: boolean;
  statusBadges: MilestoneStatusBadge[];
}

export interface KeyMilestoneTrack {
  memoryId: string;
  topicKey: string;
  topicLabel: string;
  title: string;
  currentStatusLabel: string;
  currentStatusBadges: MilestoneStatusBadge[];
  currentTone: KeyMilestoneStage['tone'];
  stages: KeyMilestoneStage[];
  record: MemoryRecordView;
}

export interface AsOfBarNode {
  value: string | null;
  dateLabel: string;
  shortTitle: string;
  fullLabel: string;
  description: string;
  isLatest: boolean;
  isActive: boolean;
}

function stripBracketTag(text: string): string {
  return text.replace(/^【[^】]+】\s*/, '').trim();
}

function formatMonthCutoff(isoOrLabel: string | null, fallbackLabel: string): string {
  const src = isoOrLabel ?? fallbackLabel;
  const m = src.match(/(20\d{2})[-年./](\d{1,2})/);
  if (m) return `${m[1]}年${Number(m[2])}月`;
  return fallbackLabel || '当前最新';
}

function shortenBriefSentence(text: string, maxChars = 64, suffix = ''): string {
  const clean = stripBracketTag(text).replace(/[。；;]+$/, '').trim();
  const body = clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1)}…`;
  return `${body}${suffix}。`;
}

function verificationQualifier(status: VerificationStatus): string {
  if (status === 'pending') return '（待复核）';
  if (status === 'unverified') return '（未核实）';
  if (status === 'disputed') return '（存在争议）';
  return '';
}

function buildBriefRiskStatus(snap: MemorySnapshotView): {
  statusLabel: string;
  statusTone: BriefBulletItem['statusTone'];
  tone: BriefBulletItem['tone'];
} {
  const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);
  const parts: string[] = [];

  if (snap.verification_status === 'disputed') {
    parts.push(VERIFICATION_LABELS.disputed);
  }
  if (activeRisk && snap.risk_status) {
    parts.push(RISK_LABELS[snap.risk_status]);
  }
  if (snap.tracking_status === 'terminated') {
    parts.push(TRACKING_LABELS.terminated);
  } else if (snap.tracking_status && (isOpenTrackingStatus(snap.tracking_status) || activeRisk)) {
    parts.push(TRACKING_LABELS[snap.tracking_status]);
  }
  if (snap.verification_status === 'pending' || snap.verification_status === 'unverified') {
    parts.push(VERIFICATION_LABELS[snap.verification_status]);
  }

  const statusLabel = parts.length > 0 ? parts.join(' · ') : '重点关注';

  if (snap.verification_status === 'disputed') {
    return { statusLabel, statusTone: 'disputed', tone: 'disputed' };
  }
  if (activeRisk || snap.tracking_status === 'terminated') {
    return { statusLabel, statusTone: 'risk', tone: 'risk' };
  }
  if (isOpenTrackingStatus(snap.tracking_status)) {
    return {
      statusLabel,
      statusTone:
        snap.verification_status === 'pending'
          ? 'pending'
          : snap.verification_status === 'unverified'
            ? 'unverified'
            : 'tracking',
      tone: 'tracking',
    };
  }
  if (snap.verification_status === 'pending') {
    return { statusLabel, statusTone: 'pending', tone: 'neutral' };
  }
  if (snap.verification_status === 'unverified') {
    return { statusLabel, statusTone: 'unverified', tone: 'neutral' };
  }
  return { statusLabel, statusTone: 'neutral', tone: 'neutral' };
}

/**
 * Builds a calm, decision-first Executive Brief strictly from <= as_of formal memories
 * and on-demand synthesis. Strictly enforces V1.3 verification / risk / tracking boundaries:
 * - Unlabelled factual highlights require verification_status === 'verified'.
 * - overallPosture never presents disputed records as established facts and explicitly labels pending/unverified records.
 * - Risk & attention bullets always carry explicit textual status labels (never color-only).
 */
export function buildExecutiveBriefModel(
  profile: CompanyProfileView,
  synthesis: CompanySynthesisView | null,
): ExecutiveBriefModel {
  const active = profile.memories;
  // Index active records by topic; prefer verified records over non-verified, and never prefer disputed
  const recordsByTopic = new Map<string, MemoryRecordView[]>();
  for (const rec of active) {
    const arr = recordsByTopic.get(rec.current.topic_key) ?? [];
    arr.push(rec);
    recordsByTopic.set(rec.current.topic_key, arr);
  }
  const pickTopicRecord = (topicKey: string, allowDisputed = false): MemoryRecordView | undefined => {
    const list = recordsByTopic.get(topicKey);
    if (!list || list.length === 0) return undefined;
    const pool = allowDisputed
      ? list
      : list.filter((r) => r.current.verification_status !== 'disputed');
    if (pool.length === 0) return undefined;
    return (
      pool.find((r) => r.current.verification_status === 'verified') ??
      pool.find((r) => r.current.verification_status === 'pending') ??
      pool[0]
    );
  };

  const disputedList = active.filter((r) => r.current.verification_status === 'disputed');
  const riskList = active.filter((r) => isActiveRisk(r.current.memory_type, r.current.risk_status));
  const openTrackingList = active.filter((r) => isOpenTrackingStatus(r.current.tracking_status));
  const closedTrackingList = active.filter(
    (r) =>
      r.current.memory_category === 'tracking_issue' &&
      (r.current.tracking_status === 'completed' || r.current.tracking_status === 'terminated'),
  );
  const majorEvents = active.filter((r) => r.current.memory_category === 'major_event');

  // 1. Recent Focus headline
  const leadAttention =
    disputedList[0] ??
    openTrackingList.find((r) => isActiveRisk(r.current.memory_type, r.current.risk_status)) ??
    riskList[0] ??
    openTrackingList[0] ??
    closedTrackingList[0] ??
    majorEvents[0] ??
    active[0];

  const recentFocus = leadAttention
    ? `${stripBracketTag(leadAttention.current.title)}${verificationQualifier(leadAttention.current.verification_status)}`
    : `${profile.company.short_name || profile.company.name}基本面与信息覆盖跟踪`;

  // 2. Overall Posture (never uses disputed records as unconditional facts; qualifies pending/unverified explicitly)
  const postureParts: string[] = [];
  const mainBiz = pickTopicRecord('main_business', false) ?? pickTopicRecord('identity', false);
  const rev = pickTopicRecord('revenue_performance', false);
  const prof = pickTopicRecord('profitability', false);
  if (mainBiz) {
    postureParts.push(
      shortenBriefSentence(
        mainBiz.current.impression ?? mainBiz.current.title,
        46,
        verificationQualifier(mainBiz.current.verification_status),
      ),
    );
  }
  if (rev) {
    postureParts.push(
      shortenBriefSentence(
        rev.current.impression ?? rev.current.title,
        48,
        verificationQualifier(rev.current.verification_status),
      ),
    );
  } else if (prof) {
    postureParts.push(
      shortenBriefSentence(
        prof.current.impression ?? prof.current.title,
        48,
        verificationQualifier(prof.current.verification_status),
      ),
    );
  }
  if (disputedList.length > 0) {
    postureParts.push(
      `当前存在 ${disputedList.length} 条多源争议记忆待裁定核验，详见下方主要风险与关注。`,
    );
  } else if (
    leadAttention &&
    leadAttention.memory_id !== mainBiz?.memory_id &&
    leadAttention.memory_id !== rev?.memory_id &&
    leadAttention.memory_id !== prof?.memory_id
  ) {
    postureParts.push(
      shortenBriefSentence(
        leadAttention.current.impression ?? leadAttention.current.title,
        50,
        verificationQualifier(leadAttention.current.verification_status),
      ),
    );
  }
  // Strictly keep 6th-category synthesis out of the formal overallPosture text
  const overallPosture =
    postureParts.length > 0
      ? postureParts.join('')
      : profile.company.summary || '当前时点暂无足够已核实归档记忆。';

  // 3. Core Highlights (strictly requires verification_status === 'verified'; excludes disputed, active risk, terminated, negative)
  const highlightTopicOrder = [
    'industry_position',
    'products_services',
    'business_model',
    'cash_flow',
    'profitability',
    'revenue_performance',
    'rd_investment',
    'main_business',
    'ownership',
  ];
  const highlightCandidates: MemoryRecordView[] = [];
  const usedHighlightIds = new Set<string>();
  const NEGATIVE_HIGHLIGHT_RE = /(?:造假|行政处罚|强制退市|摘牌|违约|索赔|立案|亏[损减]|违规|燃爆|风险未闭环)/;
  const addHighlight = (rec: MemoryRecordView | undefined) => {
    if (!rec || usedHighlightIds.has(rec.memory_id)) return;
    if (rec.current.verification_status !== 'verified') return;
    if (isActiveRisk(rec.current.memory_type, rec.current.risk_status)) return;
    if (rec.current.tracking_status === 'terminated') return;
    if (rec.current.topic_key === 'regulatory_attention') return;
    if (NEGATIVE_HIGHLIGHT_RE.test(`${rec.current.title} ${rec.current.impression ?? ''}`)) return;
    usedHighlightIds.add(rec.memory_id);
    highlightCandidates.push(rec);
  };

  // Surface verified & completed major project milestones first (still excluding any active risk!)
  for (const rec of closedTrackingList) {
    if (rec.current.tracking_status === 'completed') addHighlight(rec);
  }
  for (const key of highlightTopicOrder) {
    addHighlight(pickTopicRecord(key, false));
  }

  const highlights: BriefBulletItem[] = highlightCandidates.slice(0, 3).map((rec) => ({
    memoryId: rec.memory_id,
    version: rec.current.version,
    topicLabel: TOPIC_MAP[rec.current.topic_key]?.label ?? rec.current.topic_key,
    text: stripBracketTag(rec.current.impression ?? rec.current.title),
    tone: 'positive',
    statusLabel: VERIFICATION_LABELS.verified,
    statusTone: 'verified',
    record: rec,
  }));

  // 4. Primary Risks & Attention (explicit textual status labels; never color-only)
  const riskCandidates: MemoryRecordView[] = [];
  const usedRiskIds = new Set<string>();
  const addRisk = (rec: MemoryRecordView | undefined) => {
    if (!rec || usedRiskIds.has(rec.memory_id)) return;
    usedRiskIds.add(rec.memory_id);
    riskCandidates.push(rec);
  };

  for (const rec of disputedList) addRisk(rec);
  for (const rec of riskList) addRisk(rec);
  for (const rec of closedTrackingList) {
    if (rec.current.tracking_status === 'terminated') addRisk(rec);
  }
  for (const rec of openTrackingList) addRisk(rec);
  for (const rec of active) {
    if (rec.current.verification_status === 'pending' || rec.current.verification_status === 'unverified') {
      addRisk(rec);
    }
  }
  addRisk(pickTopicRecord('concentration_dependence', true));
  addRisk(pickTopicRecord('operating_efficiency', true));
  addRisk(pickTopicRecord('financial_health', true));

  const risksAndConcerns: BriefBulletItem[] = riskCandidates.slice(0, 3).map((rec) => {
    const snap = rec.current;
    const { statusLabel, statusTone, tone } = buildBriefRiskStatus(snap);
    return {
      memoryId: rec.memory_id,
      version: snap.version,
      topicLabel: TOPIC_MAP[snap.topic_key]?.label ?? snap.topic_key,
      text: stripBracketTag(snap.impression ?? snap.title),
      tone,
      statusLabel,
      statusTone,
      record: rec,
    };
  });

  // 5. Follow-up summary (explicitly distinguish archived tracking memories vs derived AI suggestions)
  const followupSources = openTrackingList.length > 0 ? openTrackingList : closedTrackingList;
  const hasFormalFollowup = followupSources.length > 0;
  const synthesisFollowup = !hasFormalFollowup ? synthesis?.followup_directions[0]?.trim() : undefined;
  const followupOrigin: ExecutiveBriefModel['followupOrigin'] = hasFormalFollowup
    ? 'formal_memory'
    : synthesisFollowup
      ? 'company_synthesis'
      : 'empty';
  const followupText = hasFormalFollowup
    ? followupSources
        .slice(0, 2)
        .map(
          (r) =>
            `${stripBracketTag(r.current.impression ?? r.current.title)}${verificationQualifier(r.current.verification_status)}`,
        )
        .join('；')
    : synthesisFollowup || '当前暂无未结持续跟踪事项，持续关注定期报告与重大公告披露。';

  const metrics = computeProfileVizMetrics(profile);

  return {
    companyCode: profile.company.code,
    companyName: profile.company.name,
    recentFocus,
    overallPosture,
    highlights,
    risksAndConcerns,
    followupText,
    followupOrigin,
    cutoffLabel: formatMonthCutoff(profile.as_of, profile.company.latest_cutoff_label),
    activeCount: metrics.activeTotal,
    verifiedCount: metrics.verification.verified,
    pendingCount: metrics.verification.pending,
    unverifiedCount: metrics.verification.unverified,
    riskCount: metrics.activeRiskCount,
    disputedCount: metrics.verification.disputed,
    openTrackingCount: metrics.openTrackingCount,
    invalidatedCount: metrics.invalidatedCount,
    coreCovered: metrics.coreCovered,
    coreTotal: metrics.coreTotal,
  };
}

function buildSnapshotStatusBadges(snap: MemorySnapshotView): MilestoneStatusBadge[] {
  const badges: MilestoneStatusBadge[] = [];
  const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);

  if (snap.lifecycle_status === 'invalidated') {
    badges.push({ label: LIFECYCLE_LABELS.invalidated, tone: 'invalidated' });
  }
  if (snap.verification_status === 'disputed') {
    badges.push({ label: VERIFICATION_LABELS.disputed, tone: 'disputed' });
  } else if (snap.verification_status === 'pending') {
    badges.push({ label: VERIFICATION_LABELS.pending, tone: 'pending' });
  } else if (snap.verification_status === 'unverified') {
    badges.push({ label: VERIFICATION_LABELS.unverified, tone: 'unverified' });
  }
  if (snap.risk_status) {
    badges.push({
      label: RISK_LABELS[snap.risk_status],
      tone: activeRisk ? 'risk' : 'unverified',
    });
  }
  if (snap.tracking_status) {
    badges.push({
      label: TRACKING_LABELS[snap.tracking_status],
      tone:
        snap.tracking_status === 'terminated'
          ? 'risk'
          : snap.tracking_status === 'completed' && !activeRisk && snap.verification_status === 'verified'
            ? 'verified'
            : 'tracking',
    });
  }
  if (badges.length === 0) {
    badges.push({ label: VERIFICATION_LABELS[snap.verification_status], tone: 'verified' });
  }
  return badges;
}

function deriveMilestoneStageLabel(
  snap: MemorySnapshotView,
  matchedEvent: MemoryEventView | undefined,
): string {
  const text = `${snap.change_reason} ${matchedEvent?.diff_summary ?? ''} ${snap.impression ?? ''}`;
  const activeRisk = isActiveRisk(snap.memory_type, snap.risk_status);
  const notVerified =
    snap.verification_status === 'pending' || snap.verification_status === 'unverified';

  if (snap.lifecycle_status === 'invalidated') {
    if (/(?:处罚|证伪|造假)/.test(text)) return '处罚证伪·失效';
    if (/(?:澄清|否认)/.test(text)) return '澄清证伪·失效';
    return '标记失效';
  }
  if (snap.verification_status === 'disputed') {
    if (/(?:立案|曝光|询证)/.test(text)) return '曝光立案·争议';
    if (/(?:穿透|集中度)/.test(text)) return '穿透存疑·争议';
    return '存在争议';
  }
  if (activeRisk && snap.tracking_status === 'completed') {
    return '跟踪完结·风险未闭环';
  }
  if (snap.tracking_status === 'terminated') {
    if (/(?:重组|并购)/.test(text)) return '重组正式终止';
    return '事项终止';
  }
  if (snap.tracking_status === 'completed') {
    if (notVerified) return '已完结·待核验';
    if (/(?:100%.*转固|转固.*结项|全额转固)/.test(text)) return '100%转固结项';
    return '已完结';
  }

  // Specific milestone phrases from change_reason
  if (/(?:上市委过会|审议意见)/.test(text)) return '上市委过会';
  if (/(?:二轮.*回复|二轮问询.*报送)/.test(text)) return '二轮回复报送';
  if (/(?:发出二轮|二轮.*问询函)/.test(text)) return '二轮问询下发';
  if (/(?:一轮.*回复|首轮.*回复)/.test(text)) return '一轮回复提交';
  if (/(?:下发一轮|一轮.*问询函)/.test(text)) return '一轮问询下发';
  if (/(?:摘牌公告|北交所摘牌|强制退市|摘牌)/.test(text)) return '摘牌公告';
  if (/(?:行政处罚|定案|权威印证)/.test(text)) return '处罚定案印证';
  if (/(?:纠错|差错更正)/.test(text)) return '差错更正';
  if (/(?:试生产|全部投产)/.test(text)) return '试产投产';
  const pctMatch = text.match(/(\d{2,3}(?:\.\d+)?%)/);
  if (pctMatch && /(?:进度|转固)/.test(text)) {
    const semi = text.match(/(20\d{2})\s*(?:半年报|H1)/i);
    const ann = text.match(/(20\d{2})\s*年报/);
    const prefix = semi ? `${semi[1]!.slice(2)}H1 ` : ann ? `${ann[1]!.slice(2)}报 ` : '';
    return `${prefix}${pctMatch[1]!.replace(/\.00%/, '%')}`;
  }
  if (/(?:重启二轮|二轮60%)/.test(text)) return '重启二轮60%';
  if (/(?:久拖|未签协议)/.test(text)) return '久拖待签';
  if (/(?:40%.*交割|交割落地|工商变更)/.test(text)) return '40%交割落地';
  if (/(?:调减为40%|降为参股)/.test(text)) return '调减为40%';
  if (/(?:启动.*并购|并购重组全流程)/.test(text)) return '首轮并购立项';
  if (/(?:立项启动|项目立项)/.test(text)) return '立项启动';
  if (/(?:问询自辩|自辩陈述)/.test(text)) return '问询自辩';
  if (/(?:延期.*回复|补充函证)/.test(text)) return '申请延期回复';

  const semiMatch = text.match(/(20\d{2})\s*(?:半年报|H1)/i);
  if (semiMatch) return `${semiMatch[1]!.slice(2)}半年报`;
  const annMatch = text.match(/(20\d{2})\s*年报/);
  if (annMatch) return `${annMatch[1]!.slice(2)}年报`;

  if (activeRisk && snap.risk_status) {
    return RISK_LABELS[snap.risk_status];
  }
  if (snap.tracking_status) {
    return TRACKING_LABELS[snap.tracking_status];
  }
  return snap.version === 1 ? '初始建档' : `v${snap.version} 更新`;
}

function stageToneOf(snap: MemorySnapshotView): KeyMilestoneStage['tone'] {
  if (snap.lifecycle_status === 'invalidated') return 'invalidated';
  if (snap.verification_status === 'disputed') return 'disputed';
  // Active risk ALWAYS takes precedence over tracking_status (e.g. completed tracking does NOT clear open risk)
  if (isActiveRisk(snap.memory_type, snap.risk_status)) return 'risk';
  if (snap.tracking_status === 'terminated') return 'terminated';
  // Pending / unverified snapshots must not display green verified-completed styling
  if (snap.verification_status === 'pending' || snap.verification_status === 'unverified') {
    return 'unverified';
  }
  if (snap.tracking_status === 'completed') return 'completed';
  if (snap.tracking_status === 'waiting') return 'waiting';
  if (snap.tracking_status === 'monitoring') return 'monitoring';
  return 'progress';
}

function trackStatusLabel(snap: MemorySnapshotView): string {
  const badges = buildSnapshotStatusBadges(snap);
  if (badges.length > 0) {
    return badges.map((b) => b.label).join(' · ');
  }
  return `演进至 v${snap.version}`;
}

/**
 * Extracts up to 3 highest-signal multi-version lifecycle tracks strictly <= as_of.
 * Preserves all 4 orthogonal status dimensions without letting tracking_status hide active risks.
 */
export function buildKeyMilestoneTracks(
  profile: CompanyProfileView,
  events: readonly MemoryEventView[],
  asOf: string | null,
): KeyMilestoneTrack[] {
  const eventByMemVer = new Map<string, MemoryEventView>();
  for (const evt of events) {
    if (!isTimestampAtOrBefore(evt.changed_at, asOf)) continue;
    eventByMemVer.set(`${evt.memory_id}@${evt.to_version}`, evt);
  }

  const scored: Array<{ score: number; rec: MemoryRecordView; versionsAsc: MemorySnapshotView[] }> = [];
  // Strictly iterate active memories at asOf (profile.memories):
  // excludes currently invalidated records, while historical asOf < invalidation time restores the valid record naturally.
  for (const rec of profile.memories) {
    const visibleAsc = [...rec.versions]
      .filter((v) => isTimestampAtOrBefore(v.changed_at, asOf))
      .sort((a, b) => a.version - b.version);
    if (visibleAsc.length < 2) continue;

    const latest = visibleAsc[visibleAsc.length - 1]!;
    let score = visibleAsc.length * 10;
    if (latest.memory_category === 'tracking_issue') score += 45;
    if (latest.memory_category === 'major_event') score += 25;
    if (visibleAsc.some((v) => v.verification_status === 'disputed')) score += 30;
    if (latest.tracking_status === 'completed' || latest.tracking_status === 'terminated') score += 22;
    if (isActiveRisk(latest.memory_type, latest.risk_status)) score += 24;
    if (latest.memory_category === 'company_profile') score -= 12;

    scored.push({ score, rec, versionsAsc: visibleAsc });
  }

  scored.sort((a, b) => b.score - a.score || b.versionsAsc.length - a.versionsAsc.length);

  return scored.slice(0, 3).map(({ rec, versionsAsc }) => {
    const latest = versionsAsc[versionsAsc.length - 1]!;
    const stages: KeyMilestoneStage[] = versionsAsc.map((snap, idx) => {
      const evt = eventByMemVer.get(`${rec.memory_id}@${snap.version}`);
      return {
        version: snap.version,
        dateLabel: snap.changed_at.slice(2, 10),
        fullDate: snap.changed_at.slice(0, 10),
        stageLabel: deriveMilestoneStageLabel(snap, evt),
        detailText: evt?.diff_summary || snap.change_reason || snap.impression || snap.title,
        tone: stageToneOf(snap),
        isLatest: idx === versionsAsc.length - 1,
        lifecycleStatus: snap.lifecycle_status,
        verificationStatus: snap.verification_status,
        riskStatus: snap.risk_status,
        trackingStatus: snap.tracking_status,
        isActiveRisk: isActiveRisk(snap.memory_type, snap.risk_status),
        statusBadges: buildSnapshotStatusBadges(snap),
      };
    });

    return {
      memoryId: rec.memory_id,
      topicKey: latest.topic_key,
      topicLabel: TOPIC_MAP[latest.topic_key]?.label ?? latest.topic_key,
      title: stripBracketTag(latest.title),
      currentStatusLabel: trackStatusLabel(latest),
      currentStatusBadges: buildSnapshotStatusBadges(latest),
      currentTone: stageToneOf(latest),
      stages,
      record: rec,
    };
  });
}

function parsePresetShortMeta(
  preset: { value: string | null; label: string; description: string },
  latestCutoffLabel: string,
): { dateLabel: string; shortTitle: string } {
  const isLatest = preset.value === null;
  const dateSource = isLatest
    ? preset.label.match(/20\d{2}-\d{2}-\d{2}/)?.[0] ?? latestCutoffLabel
    : preset.value!.slice(0, 10);
  const dateLabel = /^\d{4}-\d{2}-\d{2}/.test(dateSource) ? dateSource.slice(2, 7) : dateSource.slice(0, 7);

  // Extract concise subtitle inside parentheses or after middle dot
  const parenMatch = preset.label.match(/[（(]([^）)]+)[）)]/);
  let rawSub = parenMatch ? parenMatch[1]! : preset.description || preset.label;
  rawSub = rawSub
    .replace(/^20\d{2}-\d{2}-\d{2}\s*[·•\-]\s*/, '')
    .replace(/\s*\+\s*.+$/, '')
    .replace(/20(\d{2})(年报|半年报)/g, '$1$2')
    .replace(/招股说明书申报稿/, '招股书')
    .replace(/与审议意见跟踪/, '审议')
    .replace(/正式终止终局/, '终止')
    .replace(/定性与摘牌终局/, '定性摘牌')
    .replace(/\d+(?:\.\d+)?亿参股/, '参股')
    .replace(/交割完成$/, '交割')
    .trim();
  if (!rawSub || /^20\d{2}-\d{2}-\d{2}$/.test(rawSub)) {
    rawSub = isLatest ? '当前最新' : '历史节点';
  }
  const shortTitle = rawSub.length > 10 ? `${rawSub.slice(0, 9)}…` : rawSub;
  return { dateLabel, shortTitle };
}

/**
 * Returns strictly filtered <select> presets for historical as_of replay:
 * - When currentAsOf === null: returns all presets newest-first (null first).
 * - When currentAsOf !== null: strictly excludes all future presets (> currentAsOf)
 *   AND neutralizes the latest-return option label ("返回当前最新") so zero future dates,
 *   event titles, or outcomes ever leak into a historical view.
 */
export function getVisibleAsOfSelectOptions(
  presets: readonly AsOfPreset[],
  currentAsOf: string | null,
): AsOfPreset[] {
  if (currentAsOf === null) {
    return [...presets].sort((a, b) => {
      if (a.value === null && b.value === null) return 0;
      if (a.value === null) return -1;
      if (b.value === null) return 1;
      return compareUtcTimestamps(b.value, a.value);
    });
  }

  const historicalMap = new Map<string, AsOfPreset>();
  for (const preset of presets) {
    if (preset.value !== null && isTimestampAtOrBefore(preset.value, currentAsOf)) {
      historicalMap.set(preset.value, preset);
    }
  }
  if (!historicalMap.has(currentAsOf)) {
    historicalMap.set(currentAsOf, {
      value: currentAsOf,
      label: currentAsOf.slice(0, 10),
      description: `截至 ${currentAsOf.slice(0, 10)} 的历史时点`,
    });
  }

  const historicalDesc = [...historicalMap.values()].sort((a, b) =>
    compareUtcTimestamps(b.value ?? '', a.value ?? ''),
  );
  return [
    { value: null, label: '返回当前最新', description: '' },
    ...historicalDesc,
  ];
}

/**
 * Builds chronological (left = earliest, right = latest) nodes for the horizontal AsOf Timeline Bar.
 * When currentAsOf !== null, strictly hides every preset after currentAsOf (and the future latest preset)
 * so viewing a historical cutoff NEVER reveals later events, titles, or descriptions.
 */
export function buildAsOfTimelineBarModel(
  profile: CompanyProfileView,
  currentAsOf: string | null,
): AsOfBarNode[] {
  let presets: AsOfPreset[];
  if (currentAsOf === null) {
    presets = [...profile.company.as_of_presets];
  } else {
    const filtered = profile.company.as_of_presets.filter(
      (preset) => preset.value !== null && isTimestampAtOrBefore(preset.value, currentAsOf),
    );
    if (!filtered.some((preset) => preset.value === currentAsOf)) {
      filtered.push({
        value: currentAsOf,
        label: currentAsOf.slice(0, 10),
        description: `截至 ${currentAsOf.slice(0, 10)} 的历史时点`,
      });
    }
    presets = filtered;
  }

  // Sort earliest -> latest by numeric epoch milliseconds (value === null pinned rightmost when viewing latest)
  presets.sort((a, b) => {
    if (a.value === null && b.value === null) return 0;
    if (a.value === null) return 1;
    if (b.value === null) return -1;
    return compareUtcTimestamps(a.value, b.value);
  });

  return presets.map((preset) => {
    const { dateLabel, shortTitle } = parsePresetShortMeta(
      preset,
      profile.company.latest_cutoff_label,
    );
    return {
      value: preset.value,
      dateLabel,
      shortTitle,
      fullLabel: preset.label,
      description: preset.description,
      isLatest: preset.value === null,
      isActive: currentAsOf === preset.value,
    };
  });
}

