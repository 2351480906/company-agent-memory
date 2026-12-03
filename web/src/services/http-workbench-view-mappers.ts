import { memoryEventSchema, historicalSnapshotSchema } from '../../../src/domain/memory.js';
import { companyProfileResultSchema, companySynthesisResultSchema, getMemoryResultSchema, resolveSourcesResultSchema } from '../../../src/domain/operations.js';
import { idSchema, reportPeriodSchema, resultSchema, sourceRefSchema, utcSchema } from '../../../src/domain/primitives.js';
import { z } from 'zod';
import type {
  CompanyOverview, CompanyProfileView, CompanySynthesisView, MemoryEventView, MemoryRecordView,
  MemorySnapshotView, ReportPeriod, SourceDocumentView, SourceRefView, SourceSegmentView,
} from './memory-client.js';
import { CORE_P0_TOPICS, isActiveRisk, MEMORY_CATEGORIES, TOPIC_MAP } from './taxonomy.js';
import type { RiskStatus, TrackingStatus } from './taxonomy.js';

export const workbenchProfileSchema = companyProfileResultSchema;
export const workbenchSynthesisSchema = companySynthesisResultSchema;
export const workbenchEventsSchema = resultSchema(z.object({ events: z.array(memoryEventSchema) }).strict());
const sourceSegmentSchema = z.object({ source_ref: sourceRefSchema, available_at: utcSchema, text: z.string(), page: z.number().int().positive().nullable(), section: z.string().nullable(), role: z.enum(['user', 'assistant', 'system', 'tool']).optional(), occurred_at: utcSchema.nullable().optional() }).strict();
const sourceEntrySchema = z.discriminatedUnion('source_kind', [
  z.object({ source_kind: z.literal('document'), company_id: idSchema, document_id: idSchema, title: z.string().min(1), document_type: z.enum(['annual_report', 'prospectus', 'inquiry_letter', 'company_reply', 'disclosure_material', 'review_material', 'research_report', 'basic_info', 'other']), published_at: utcSchema.nullable(), report_period: reportPeriodSchema.nullable(), available_at: utcSchema, segments: z.array(sourceSegmentSchema) }).strict(),
  z.object({ source_kind: z.literal('context'), company_id: idSchema, context_id: idSchema, title: z.string().min(1), source_type: z.enum(['real_conversation', 'synthetic_conversation', 'research_record']), created_at: utcSchema, segments: z.array(sourceSegmentSchema) }).strict(),
]);
export const workbenchSourcesSchema = resultSchema(z.object({ sources: z.array(sourceEntrySchema) }).strict());
export const workbenchMemorySchema = getMemoryResultSchema;
export const workbenchResolveSchema = resolveSourcesResultSchema;

const refView = (ref: z.infer<typeof sourceRefSchema>): SourceRefView => ref.type === 'document_chunk'
  ? { kind: 'document_chunk', document_id: ref.document_id, chunk_id: ref.chunk_id }
  : { kind: 'context_message', context_id: ref.context_id, message_id: ref.message_id };
export const anchorForRef = (ref: z.infer<typeof sourceRefSchema>) => `src:${encodeURIComponent(JSON.stringify(ref))}`;

export function mapSourceEntries(raw: unknown, companyId: string, asOf: string | null = null): SourceDocumentView[] {
  const response = workbenchSourcesSchema.parse(raw);
  if ((response.status !== 'OK' && response.status !== 'PARTIAL') || !response.data) throw new Error(`Source catalog returned ${response.status}`);
  return response.data.sources.map((source): SourceDocumentView => {
    if (source.company_id !== companyId) throw new Error('Source catalog company identity mismatch');
    const isDocument = source.source_kind === 'document';
    const id = isDocument ? source.document_id : source.context_id;
    const refs = source.segments.map((segment) => segment.source_ref);
    if (new Set(refs.map((ref) => JSON.stringify(ref))).size !== refs.length || refs.some((ref) => isDocument
      ? ref.type !== 'document_chunk' || ref.document_id !== source.document_id
      : ref.type !== 'context_message' || ref.context_id !== source.context_id)) throw new Error('Source segment identity mismatch');
    const docType = isDocument ? source.document_type : source.source_type;
    const availableAt = isDocument ? source.available_at : source.created_at;
    if (asOf !== null && (availableAt > asOf || source.segments.some((segment) => segment.available_at > asOf))) throw new Error('Source catalog contains evidence beyond the requested cutoff');
    const segments: SourceSegmentView[] = source.segments.map((segment) => ({
      anchor: anchorForRef(segment.source_ref), source_ref: refView(segment.source_ref),
      title: segment.section ?? (segment.page ? `第 ${segment.page} 页` : segment.role ? `${segment.role}记录` : source.title),
      page: segment.page, section: segment.section, ...(segment.role ? { role: segment.role } : {}),
      ...(segment.role ? { speaker_label: segment.role === 'user' ? '用户记录' : segment.role === 'assistant' ? 'Agent记录' : segment.role } : {}),
      available_at: segment.available_at, text: segment.text,
    }));
    return {
      id, company_id: companyId, source_kind: isDocument ? 'document' : 'context', document_type: docType,
      kind_label: isDocument ? '企业资料' : source.source_type === 'research_record' ? '研究记录' : source.source_type === 'synthetic_conversation' ? '合成会话' : '会话记录',
      title: source.title, published_at: isDocument ? source.published_at : null, available_at: availableAt,
      report_period: isDocument ? source.report_period as SourceDocumentView['report_period'] : null,
      synthetic_note: !isDocument && source.source_type === 'synthetic_conversation' ? '该来源为合成会话内容，不代表真实研究记录。' : '', segments,
    };
  });
}
export function mapSnapshot(snapshotInput: unknown): MemorySnapshotView {
  const snapshot = historicalSnapshotSchema.parse(snapshotInput);
  const m = snapshot.metadata;
  return {
    memory_id: snapshot.memory_id, company_id: m.company_id, version: snapshot.version,
    changed_at: snapshot.changed_at, created_at: m.created_at, updated_at: m.updated_at,
    memory_category: m.memory_category, memory_type: m.memory_type, topic_key: m.topic_key,
    title: m.title, body: snapshot.body, lifecycle_status: m.lifecycle_status,
    verification_status: m.verification_status, tracking_status: m.tracking_status as TrackingStatus | null ?? null,
    status_as_of: m.status_as_of ?? null, risk_status: m.risk_status as RiskStatus | null ?? null,
    effective_from: m.effective_from ?? null, effective_to: m.effective_to ?? null,
    report_periods: [...(m.report_periods ?? [])] as ReportPeriod[], event_time: m.event_time ?? null, work_time: m.work_time ?? null,
    related_memory_ids: [...m.related_memory_ids],
    source_refs: m.source_refs.map((ref, i) => ({ marker: `[S${i + 1}]`, anchor: anchorForRef(ref), ref: refView(ref) })),
    change_reason: '', keywords: [],
  };
}

export function mapEvents(raw: unknown, companyId: string, asOf: string | null = null): MemoryEventView[] {
  const response = workbenchEventsSchema.parse(raw);
  if ((response.status !== 'OK' && response.status !== 'PARTIAL') || !response.data) throw new Error(`Memory history returned ${response.status}`);
  const events = response.data.events;
  if (events.some((event) => event.company_id !== companyId)) throw new Error('Memory history company identity mismatch');
  if (asOf !== null && events.some((event) => event.changed_at > asOf || event.snapshot.changed_at > asOf)) throw new Error('Memory history contains an event beyond the requested cutoff');
  const eventIds = new Set<string>();
  const versions = new Set<string>();
  for (const event of events) {
    const versionKey = `${event.memory_id}:${event.to_version}`;
    if (eventIds.has(event.event_id) || versions.has(versionKey)) throw new Error('Duplicate Memory history event/version');
    eventIds.add(event.event_id);
    versions.add(versionKey);
  }
  const byMemory = new Map<string, typeof events>();
  for (const event of events) byMemory.set(event.memory_id, [...(byMemory.get(event.memory_id) ?? []), event]);
  return events.map((event): MemoryEventView => {
    const history = byMemory.get(event.memory_id)!.filter((item) => item.to_version < event.to_version).sort((a, b) => b.to_version - a.to_version);
    if ((history[0]?.to_version ?? null) !== event.from_version) throw new Error('Memory event chain is incomplete');
    const after = mapSnapshot(event.snapshot);
    after.change_reason = event.change_reason;
    return {
      event_id: event.event_id, operation_id: event.operation_id, company_id: event.company_id, memory_id: event.memory_id,
      memory_title: event.snapshot.metadata.title, memory_category: event.snapshot.metadata.memory_category, topic_key: event.snapshot.metadata.topic_key,
      action: event.action, subtype: event.subtype, from_version: event.from_version, to_version: event.to_version,
      changed_at: event.changed_at,
      actor: { type: event.actor.actor_type === 'human' ? 'human' : event.actor.actor_type === 'system' ? 'system' : 'agent', id: event.actor.principal_id, label: event.actor.actor_type === 'human' ? '人工操作' : '系统/Agent' },
      change_reason: event.change_reason, diff_summary: event.change_reason, diff_highlights: [],
      evidence_anchors: event.evidence_refs.map(anchorForRef),
      before_snapshot: history[0] ? mapSnapshot(history[0].snapshot) : null, after_snapshot: after,
    };
  });
}

export function mapRecord(events: MemoryEventView[], memoryId: string, companyId: string, selected?: unknown, selectedIsCurrent?: boolean, asOf: string | null = null): MemoryRecordView {
  const versions = events.filter((event) => event.memory_id === memoryId).map((event) => event.after_snapshot).sort((a, b) => b.version - a.version);
  if (selected) {
    const snapshot = mapSnapshot(selected);
    if (snapshot.memory_id !== memoryId || snapshot.company_id !== companyId) throw new Error('Memory identity mismatch');
    const verified = versions.find((item) => item.version === snapshot.version);
    if (!verified) throw new Error('Selected Memory snapshot is absent from verified event history');
    const { change_reason: _selectedReason, ...selectedContent } = snapshot;
    const { change_reason: _verifiedReason, ...verifiedContent } = verified;
    if (JSON.stringify(selectedContent) !== JSON.stringify(verifiedContent)) throw new Error('Selected Memory snapshot conflicts with verified event history');
    if (versions[0]?.version !== snapshot.version) throw new Error('Selected Memory version does not match history cutoff');
    if (asOf !== null && snapshot.changed_at > asOf) throw new Error('Selected Memory snapshot is beyond the requested cutoff');
  }
  if (!versions.length) throw new Error('Memory was not present in the authorized event history');
  if (versions.some((item) => item.company_id !== companyId)) throw new Error('Memory record company identity mismatch');
  return { memory_id: memoryId, company_id: companyId, current: versions[0]!, versions, is_as_of_historical: asOf !== null || selectedIsCurrent === false };
}

export function mapProfile(rawProfile: unknown, rawEvents: unknown, company: CompanyOverview, asOf: string | null): CompanyProfileView {
  const response = workbenchProfileSchema.parse(rawProfile);
  if ((response.status !== 'OK' && response.status !== 'PARTIAL') || !response.data) throw new Error(`Profile returned ${response.status}`);
  const profile = response.data;
  if (profile.company_id !== company.company_id || profile.as_of !== asOf) throw new Error('Profile identity or cutoff mismatch');
  const eventResponse = workbenchEventsSchema.parse(rawEvents);
  const events = mapEvents(rawEvents, company.company_id, asOf);
  const allByMemory = new Map<string, MemorySnapshotView[]>();
  for (const event of events) allByMemory.set(event.memory_id, [...(allByMemory.get(event.memory_id) ?? []), event.after_snapshot]);
  const visible = [...allByMemory.values()].map((versions) => versions.sort((a, b) => b.version - a.version)[0]!);
  const active = visible.filter((snapshot) => snapshot.lifecycle_status === 'active');
  const sourceVersions = new Map(profile.source_memories.map((ref) => [ref.memory_id, ref.version]));
  const activeMemories = active.filter((snapshot) => sourceVersions.get(snapshot.memory_id) === snapshot.version);
  if (activeMemories.length !== profile.source_memories.length) throw new Error('Profile source Memory references do not match history');
  const categories = MEMORY_CATEGORIES.map((category) => {
    const items = activeMemories.filter((item) => item.memory_category === category.key);
    const covered = new Set(items.map((item) => item.topic_key));
    return { category: category.key, active_count: items.length, disputed_count: items.filter((item) => item.verification_status === 'disputed').length,
      risk_count: items.filter((item) => isActiveRisk(item.memory_type, item.risk_status)).length,
      total_topics: Object.values(TOPIC_MAP).filter((topic) => topic.category === category.key).length, covered_topics: covered.size };
  });
  const activeTopics = new Set(activeMemories.map((item) => item.topic_key));
  const gaps = Object.values(TOPIC_MAP).filter((topic) => !activeTopics.has(topic.key)).map((topic) => ({ category: topic.category, topic_key: topic.key, label: topic.label, is_core_p0: Boolean(topic.isCoreP0) }));
  const libraryRecords = visible.map((snapshot) => mapRecord(events, snapshot.memory_id, company.company_id, undefined, undefined, asOf));
  const records = activeMemories.map((snapshot) => mapRecord(events, snapshot.memory_id, company.company_id, undefined, undefined, asOf));
  const latestEvent = [...events].sort((a, b) => b.changed_at.localeCompare(a.changed_at))[0] ?? null;
  const coreTotal = CORE_P0_TOPICS.length;
  const coreCovered = CORE_P0_TOPICS.filter((topic) => activeTopics.has(topic.key)).length;
  const reportPeriods = [...new Set(activeMemories.flatMap((item) => item.report_periods))].sort();
  const eventTimes = [...new Set(events.map((event) => event.changed_at))].sort((a, b) => b.localeCompare(a));
  const viewCompany: CompanyOverview = { ...company, summary: profile.body,
    latest_cutoff_label: eventTimes[0] ?? '', report_periods: reportPeriods,
    as_of_presets: [{ value: null, label: '当前最新', description: '使用当前已发布记忆' }, ...eventTimes.map((value) => ({ value, label: value, description: `截至 ${value} 的已发布历史` }))] };
  return {
    company: viewCompany, as_of: profile.as_of, generated_at: profile.generated_at, stale: profile.stale,
    memories: records, library_memories: libraryRecords, backend_information_gaps: [...profile.information_gaps],
    data_incomplete: response.status === 'PARTIAL' || eventResponse.status === 'PARTIAL' || profile.information_gaps.length > 0,
    all_memories_count: visible.length, invalidated_count: visible.filter((item) => item.lifecycle_status === 'invalidated').length,
    disputed_count: activeMemories.filter((item) => item.verification_status === 'disputed').length,
    risk_count: activeMemories.filter((item) => isActiveRisk(item.memory_type, item.risk_status)).length,
    categories_summary: categories, core_topics_covered: coreCovered, core_topics_total: coreTotal,
    core_coverage_pct: coreTotal ? Math.round(coreCovered / coreTotal * 100) : 0,
    information_gaps: gaps, total_snapshots: events.length,
    active_evidence_anchors: new Set(activeMemories.flatMap((item) => item.source_refs.map((ref) => ref.anchor))).size, latest_event: latestEvent,
  };
}

export function mapSynthesis(rawSynthesis: unknown, rawEvents: unknown, company: CompanyOverview, asOf: string | null, queryText: string): CompanySynthesisView {
  const response = workbenchSynthesisSchema.parse(rawSynthesis);
  if ((response.status !== 'OK' && response.status !== 'PARTIAL') || !response.data) throw new Error(`Synthesis returned ${response.status}`);
  const synthesis = response.data;
  if (synthesis.company_id !== company.company_id || synthesis.as_of !== asOf) throw new Error('Synthesis identity or cutoff mismatch');
  const events = mapEvents(rawEvents, company.company_id, asOf);
  const sourceKeys = synthesis.source_memories.map((ref) => `${ref.memory_id}:${ref.version}`);
  if (new Set(sourceKeys).size !== sourceKeys.length) throw new Error('Synthesis contains duplicate source Memory references');
  const versions = new Map(events.map((event) => [`${event.memory_id}:${event.to_version}`, event.after_snapshot]));
  const refs = synthesis.source_memories.map((ref) => {
    const snapshot = versions.get(`${ref.memory_id}:${ref.version}`);
    if (!snapshot) throw new Error('Synthesis cites a Memory version outside authorized history');
    return { memory_id: ref.memory_id, version: ref.version, title: snapshot.title, category: snapshot.memory_category,
      topic_key: snapshot.topic_key, verification_status: snapshot.verification_status, risk_status: snapshot.risk_status };
  });
  return { company_id: company.company_id, as_of: asOf, generated_at: synthesis.generated_at, query_text: queryText,
    is_derived_non_memory: true, disclaimer: '按需生成的派生分析，不属于正式记忆。',
    card_stance: synthesis.body, overall_stance: synthesis.body,
    dimensions: [{ key: 'backend_synthesis', title: '企业综合观察', summary: synthesis.body, highlights: [], citations: refs }],
    caution_memories: refs.filter((item) => item.verification_status === 'disputed' || item.risk_status === 'identified' || item.risk_status === 'under_review'),
    information_gaps: synthesis.information_gaps, followup_directions: [], source_memories: synthesis.source_memories };
}

