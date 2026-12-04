/**
 * Pure, deterministic visualization data derivations for the Enterprise Memory Workbench.
 * Strictly honors V1.3 frozen semantics (orthogonal verification vs. risk/tracking dimensions,
 * non-memory 6th-category synthesis boundary, and as_of temporal isolation).
 */

import type {
  CompanyCardSummaryView,
  CompanyProfileView,
  CompanySynthesisView,
  MemoryEventView,
  MemoryRecordView,
  MemorySnapshotView,
  SourceDocumentView,
} from './memory-client.js';
import {
  CATEGORY_MAP,
  isActiveRisk,
  MEMORY_CATEGORIES,
  TOPIC_MAP,
  TOPIC_ORDER,
  VERIFICATION_LABELS,
  type EventAction,
  type LifecycleStatus,
  type MemoryCategory,
  type TrackingStatus,
  type VerificationStatus,
} from './taxonomy.js';
import { isTimestampAtOrBefore } from './validation.js';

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
  asOf: string | null;
}): LiveMemoryFlowModel {
  const { profile, sources, recalledMemoryIds, updatedMemoryIds, asOf } = params;
  const recalledSet = new Set(recalledMemoryIds);
  const updatedSet = new Set(updatedMemoryIds);

  const safeActive = profile.memories.filter(
    (rec) =>
      rec.current.lifecycle_status === 'active' &&
      isTimestampAtOrBefore(rec.current.changed_at, asOf),
  );
  const activeMap = new Map(safeActive.map((rec) => [rec.memory_id, rec]));

  const categoryBase = computeCategoryCoverageMetrics(profile);
  const categoryHits: LiveCategoryHitMetric[] = categoryBase.map((cat) => {
    const catMems = safeActive.filter((m) => m.current.memory_category === cat.category);
    return {
      category: cat.category,
      shortLabel: cat.shortLabel,
      tinyLabel: TINY_CATEGORY_LABELS[cat.category],
      coveredTopics: cat.coveredTopics,
      totalTopics: cat.totalTopics,
      coveragePct: cat.coveragePct,
      activeCount: cat.activeCount,
      recalledCount: catMems.filter((m) => recalledSet.has(m.memory_id)).length,
      updatedCount: catMems.filter((m) => updatedSet.has(m.memory_id)).length,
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
  const turnTouched = safeActive
    .filter((rec) => updatedSet.has(rec.memory_id) || recalledSet.has(rec.memory_id))
    .sort((a, b) => {
      const aUpd = updatedSet.has(a.memory_id) ? 0 : 1;
      const bUpd = updatedSet.has(b.memory_id) ? 0 : 1;
      if (aUpd !== bUpd) return aUpd - bUpd;
      return (TOPIC_ORDER[a.current.topic_key] ?? 999) - (TOPIC_ORDER[b.current.topic_key] ?? 999);
    });

  const mode: 'turn_active' | 'company_focus' = turnTouched.length > 0 ? 'turn_active' : 'company_focus';
  const focalRecords =
    turnTouched.length > 0
      ? turnTouched.slice(0, 4)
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
    .slice(0, 4)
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
    recalledCount: safeActive.filter((m) => recalledSet.has(m.memory_id)).length,
    updatedCount: safeActive.filter((m) => updatedSet.has(m.memory_id)).length,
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
  const labelColWidth = 118;
  const leftPad = labelColWidth + 38;
  const step = 92;
  const rightPad = asOf ? 168 : 58;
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
  const laneHeight = 38;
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

