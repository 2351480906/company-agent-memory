import { describe, expect, it } from 'vitest';
import type { MemoryRecordView } from '../../web/src/services/memory-client.js';
import { filterMemoryLibraryRecords } from '../../web/src/services/memory-library-filter.js';

function record(input: { id: string; company: string; title: string; body: string; lifecycle: 'active' | 'invalidated'; verification: 'unverified' | 'pending' | 'verified' | 'disputed'; asOf: boolean }): MemoryRecordView {
  const current = {
    memory_id: input.id, company_id: input.company, version: 2, changed_at: '2026-01-01T00:00:00.000Z',
    created_at: '2025-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
    memory_category: 'company_profile' as const, memory_type: 'company_fact' as const, topic_key: 'main_business',
    title: input.title, body: input.body, lifecycle_status: input.lifecycle, verification_status: input.verification,
    tracking_status: null, status_as_of: null, risk_status: null, effective_from: null, effective_to: null,
    report_periods: [], event_time: null, work_time: null, related_memory_ids: [], source_refs: [], change_reason: '', keywords: [],
  };
  return { memory_id: input.id, company_id: input.company, current, versions: [current], is_as_of_historical: input.asOf };
}

describe('deterministic Memory library filters', () => {
  const records = [
    record({ id: 'mem_active_a', company: 'cmp_a', title: '主营业务', body: '精密部件收入增长。', lifecycle: 'active', verification: 'verified', asOf: true }),
    record({ id: 'mem_invalid_a', company: 'cmp_a', title: '旧客户事项', body: '已停止合作。', lifecycle: 'invalidated', verification: 'disputed', asOf: true }),
    record({ id: 'mem_active_b', company: 'cmp_b', title: '主营业务', body: '精密部件收入下降。', lifecycle: 'active', verification: 'pending', asOf: true }),
  ];

  it('matches normalized keywords and status against the selected snapshot without changing company scope', () => {
    expect(filterMemoryLibraryRecords(records.filter((item) => item.company_id === 'cmp_a'), {
      query: '  精密部件 ', verificationStatus: 'verified', lifecycleStatus: 'active',
    }).map((item) => item.memory_id)).toEqual(['mem_active_a']);
  });

  it('shows invalidated records only when lifecycle filters include them', () => {
    expect(filterMemoryLibraryRecords(records.filter((item) => item.company_id === 'cmp_a'), {
      query: '', verificationStatus: 'all', lifecycleStatus: 'active',
    }).map((item) => item.memory_id)).toEqual(['mem_active_a']);
    expect(filterMemoryLibraryRecords(records.filter((item) => item.company_id === 'cmp_a'), {
      query: '', verificationStatus: 'disputed', lifecycleStatus: 'invalidated',
    }).map((item) => item.memory_id)).toEqual(['mem_invalid_a']);
  });
});
