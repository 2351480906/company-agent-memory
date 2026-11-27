import { describe, expect, it } from 'vitest';
import { RetrievalFilterBuilder } from '../../src/retrieval/filter-builder.js';
import { buildRetrievalFilterResultSchema, type BuildRetrievalFilterInput } from '../../src/domain/contracts.js';
import { candidate } from '../fixtures/contracts.js';
const input: BuildRetrievalFilterInput = { request_id: 'r1', subject: { type: 'company', id: 'co1' }, auth: { principal_id: 'p1', actor_type: 'human', authorized_company_ids: ['co1'], capabilities: ['read'] }, query_text: '', mode: 'read', explicit_conditions: {}, as_of: null, read_scope: 'focused' };
const builder = new RetrievalFilterBuilder();
async function ok(overrides: Partial<BuildRetrievalFilterInput> = {}) {
  const result = await builder.buildRetrievalFilter({ ...input, ...overrides });
  expect(buildRetrievalFilterResultSchema.safeParse(result).success).toBe(true);
  if (result.status !== 'OK') throw new Error(JSON.stringify(result));
  return result.data;
}
describe('RetrievalFilterBuilder', () => {
  it('defaults all current Read scopes to active and preserves business list order', async () => {
    expect((await ok({ read_scope: 'profile' })).conditional_filters.lifecycle_status).toEqual(['active']);
    expect((await ok({ read_scope: 'synthesis' })).conditional_filters.lifecycle_status).toEqual(['active']);
    expect((await ok({ explicit_conditions: { memory_ids: ['b', 'a'] }, query_text: 'memory_ids:a,b' })).conditional_filters.memory_ids).toEqual(['b', 'a']);
  });
  it('defaults current focused Read to active with rule provenance', async () => {
    const filter = await ok();
    expect(filter.conditional_filters).toEqual({ lifecycle_status: ['active'] });
    expect(filter.condition_origins).toEqual([{ field: 'lifecycle_status', origin: 'rule', explicit: false }]);
  });
  it('uses Update candidate topic as a soft hint without lifecycle restriction', async () => {
    const f = await ok({ mode: 'update', candidate: { ...candidate, company_id: 'co1' } });
    expect(f.conditional_filters).toEqual({});
    expect(f.soft_filters).toEqual({ topic_keys: ['main_business'] });
    expect((await builder.buildRetrievalFilter({ ...input, mode: 'update', candidate })).status).toBe('INVALID_INPUT');
  });
  it('does not apply active to historical reads', async () => {
    expect((await ok({ read_scope: 'history' })).conditional_filters).toEqual({});
    expect((await ok({ as_of: '2025-01-01T00:00:00.000Z' })).conditional_filters).toEqual({});
  });
  it('keeps business conditions and infers topics only as soft preferences', async () => {
    const f = await ok({ query_text: '现金流情况', explicit_conditions: { report_periods: ['2024'], lifecycle_status: ['invalidated'] } });
    expect(f.conditional_filters.report_periods).toEqual(['2024']);
    expect(f.soft_filters.topic_keys).toEqual(['cash_flow']);
    expect(f.condition_origins).toContainEqual({ field: 'report_periods', origin: 'business', explicit: true });
  });
  it('parses explicit controlled syntax and preserves date precision', async () => {
    const f = await ok({ query_text: '主题:现金流 报告期:2024Q1,2023 事件起:2024年2月 事件止:2024-03 记忆ID:m1,m2' });
    expect(f.conditional_filters).toMatchObject({ topic_keys: ['cash_flow'], report_periods: ['2024Q1', '2023'], event_from: '2024-02', event_to: '2024-03', memory_ids: ['m1', 'm2'] });
    expect(f.as_of).toBe(null);
  });
  it.each(['主题:', '不要现金流', '失效记忆', '主题:不存在', '报告期:明年', '状态:完成', '仅限现金流和其他', 'as_of:2024', '事件起:2024-02-30'])('rejects ambiguous or invalid explicit restriction %s', async query_text => {
    expect((await builder.buildRetrievalFilter({ ...input, query_text })).status).toBe('INVALID_INPUT');
  });
  it('rejects conflicting explicit restrictions and discards incompatible inferred hints', async () => {
    expect((await builder.buildRetrievalFilter({ ...input, query_text: '主题:现金流', explicit_conditions: { topic_keys: ['identity'] } })).status).toBe('INVALID_INPUT');
    expect((await ok({ query_text: '现金流', explicit_conditions: { memory_categories: ['company_profile'] } })).soft_filters).toEqual({});
  });
  it('enforces minimal header, User, authorization, then complete schema', async () => {
    expect((await builder.buildRetrievalFilter({ request_id: 'r1', subject: { type: 'user', id: 'u1' } })).status).toBe('UNSUPPORTED_SUBJECT');
    expect((await builder.buildRetrievalFilter({ request_id: 'r1', subject: input.subject })).status).toBe('FORBIDDEN');
    expect((await builder.buildRetrievalFilter(null)).status).toBe('INVALID_INPUT');
    expect((await builder.buildRetrievalFilter({ ...input, subject: { type: 'user', id: 'u1' }, query_text: 42 })).status).toBe('UNSUPPORTED_SUBJECT');
    expect((await builder.buildRetrievalFilter({ ...input, auth: { ...input.auth, authorized_company_ids: [] }, query_text: 42 })).status).toBe('FORBIDDEN');
    expect((await builder.buildRetrievalFilter({ ...input, query_text: 42 })).status).toBe('INVALID_INPUT');
  });
});


