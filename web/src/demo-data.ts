/**
 * Compatibility facade re-exporting synthetic V1.3 demo data & search helper for existing demo tests.
 * New UI code consumes web/src/services/demo-memory-client.ts directly.
 */

import { demoMemoryClient } from './services/demo-memory-client.js';
import { V13_TOPICS, TOPIC_MAP, VERIFICATION_LABELS } from './services/taxonomy.js';
import { formatUtcDateLabel } from './services/validation.js';

const DEFAULT_COMPANY = 'COMP-XUYANG';

export const topics = V13_TOPICS.filter((t) => t.category === 'company_profile').map((t) => t.label);
export const coreTopics = topics.slice(0, 6);

export type Source = {
  id: string;
  title: string;
  kind: string;
  date: string;
  sections: { anchor: string; title: string; text: string }[];
};

export type Version = {
  version: number;
  date: string;
  body: string;
  sourceIds: string[];
  reason: string;
};

export type Memory = {
  id: string;
  topic: string;
  title: string;
  status: '已核实' | '待复核' | '未核实' | '存在争议';
  period: string;
  keywords: string[];
  versions: Version[];
};

export const sources: Source[] = demoMemoryClient.listSources(DEFAULT_COMPANY, null).map((doc) => ({
  id: doc.id,
  title: doc.title,
  kind: doc.kind_label,
  date: formatUtcDateLabel(doc.published_at),
  sections: doc.segments.map((seg) => ({ anchor: seg.anchor, title: seg.title, text: seg.text })),
}));

export const memories: Memory[] = demoMemoryClient.getCompanyProfile(DEFAULT_COMPANY, null).memories.map((rec) => ({
  id: rec.memory_id,
  topic: TOPIC_MAP[rec.current.topic_key]?.label ?? rec.current.topic_key,
  title: rec.current.title,
  status: VERIFICATION_LABELS[rec.current.verification_status] as Memory['status'],
  period: rec.current.report_periods[0] ?? rec.current.event_time ?? rec.current.work_time ?? '2025 年度',
  keywords: rec.current.keywords,
  versions: rec.versions.map((v) => ({
    version: v.version,
    date: v.changed_at.slice(0, 10),
    body: v.body,
    sourceIds: v.source_refs.map((r) => r.anchor),
    reason: v.change_reason,
  })),
}));

export function sourceFor(anchor: string) {
  const resolved = demoMemoryClient.resolveAnchor(DEFAULT_COMPANY, anchor, null);
  if (!resolved) return undefined;
  return {
    source: {
      id: resolved.source.id,
      title: resolved.source.title,
      kind: resolved.source.kind_label,
      date: formatUtcDateLabel(resolved.source.published_at),
      sections: resolved.source.segments.map((seg) => ({ anchor: seg.anchor, title: seg.title, text: seg.text })),
    },
    section: {
      anchor: resolved.segment.anchor,
      title: resolved.segment.title,
      text: resolved.segment.text,
    },
  };
}

// Deterministic presentation-only keyword matching; no model scores or production retrieval claims.
export function searchDemo(query: string, topicLabel: string, verifiedOnly: boolean): Memory[] {
  const matchedTopic = V13_TOPICS.find((t) => t.label === topicLabel);
  const res = demoMemoryClient.searchMemories({
    company_id: DEFAULT_COMPANY,
    query_text: query,
    as_of: null,
    category: 'all',
    topic_key: topicLabel === '全部主题' ? 'all' : (matchedTopic?.key ?? '__unknown__'),
    verified_only: verifiedOnly,
    verification_status: 'all',
    lifecycle_status: 'active',
    tracking_status: 'all',
    risk_status: 'all',
    report_period: 'all',
  });
  return res.hits.map((rec) => ({
    id: rec.memory_id,
    topic: TOPIC_MAP[rec.current.topic_key]?.label ?? rec.current.topic_key,
    title: rec.current.title,
    status: VERIFICATION_LABELS[rec.current.verification_status] as Memory['status'],
    period: rec.current.report_periods[0] ?? rec.current.event_time ?? rec.current.work_time ?? '2025 年度',
    keywords: rec.current.keywords,
    versions: rec.versions.map((v) => ({
      version: v.version,
      date: v.changed_at.slice(0, 10),
      body: v.body,
      sourceIds: v.source_refs.map((r) => r.anchor),
      reason: v.change_reason,
    })),
  }));
}
