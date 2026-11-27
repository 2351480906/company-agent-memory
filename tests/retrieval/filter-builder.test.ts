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
  it.each(['主题:', '不要现金流', '主题:不存在', '报告期:明年', '状态:完成', '仅限现金流和其他', 'as_of:2024', '事件起:2024-02-30'])('rejects ambiguous or invalid explicit restriction %s', async query_text => {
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



describe('natural explicit restrictions', () => {
  it.each([
    ['2024年度现金流', '2024'], ['2025Q1营业收入', '2025Q1'],
    ['2024H1现金流', '2024H1'], ['2024上半年现金流', '2024H1'], ['2024年下半年现金流', '2024H2'],
  ])('preserves report period in %s', async (query_text, period) => {
    const f = await ok({ query_text });
    expect(f.conditional_filters.report_periods).toEqual([period]);
    expect(f.condition_origins).toContainEqual({ field: 'report_periods', origin: 'user', explicit: true });
    expect(f.as_of).toBe(null);
  });
  it.each(['只看已验证的现金流', '仅限已核实记忆'])('preserves verification restriction %s', async query_text => {
    const f = await ok({ query_text });
    expect(f.conditional_filters.verification_status).toEqual(['verified']);
    expect(f.condition_origins).toContainEqual({ field: 'verification_status', origin: 'user', explicit: true });
  });
  it.each([['只看已失效的记忆', 'invalidated'], ['只看已失效', 'invalidated'], ['失效记忆', 'invalidated'], ['仅限有效记忆', 'active']])('preserves lifecycle restriction %s', async (query_text, status) => {
    expect((await ok({ query_text })).conditional_filters.lifecycle_status).toEqual([status]);
  });
  it('preserves exclusion of disputed records without interpreting other negations as positive restrictions', async () => {
    const f = await ok({ query_text: '2024年度现金流，不包括争议记录' });
    expect(f.conditional_filters.verification_status).toEqual(['unverified', 'pending', 'verified']);
    expect(f.condition_origins).toContainEqual({ field: 'verification_status', origin: 'user', explicit: true });
  });
  it.each(['优先现金流，不需要已验证记忆', '优先现金流，2024年度现金流', '不需要已验证记忆', '无需已验证记忆', '不需要2024年度现金流', '没有已验证记忆', '避免已失效记忆', '不看已验证记忆', '不要已失效记忆', '不包括未核实记录', '2023至2025年度现金流', '2023年到2025年度现金流', '2024年度和2025年度现金流', '2024H1至2025H2现金流', '2025Q5营业收入', '优先现金流，不包括争议记录', '2025年现金流', '2025年第一季度现金流', '核验通过的现金流'])('rejects unsupported or ambiguous restriction %s', async query_text => {
    expect((await builder.buildRetrievalFilter({ ...input, query_text })).status).toBe('INVALID_INPUT');
  });
  it('rejects natural conditions conflicting with business or controlled conditions', async () => {
    const requests: Partial<BuildRetrievalFilterInput>[] = [
      { query_text: '2024年度现金流', explicit_conditions: { report_periods: ['2023'] } },
      { query_text: '只看已验证记忆', explicit_conditions: { verification_status: ['pending'] } },
      { query_text: '报告期:2023 2024年度现金流', explicit_conditions: {} },
    ];
    for (const request of requests) expect((await builder.buildRetrievalFilter({ ...input, ...request })).status).toBe('INVALID_INPUT');
  });
  it.each(['未来现金流', '非常关注现金流', '现金流', '有2024个客户的现金流', '优先已验证的现金流', '最好看2024年度现金流'])('does not harden ordinary topics, numbers or preferences in %s', async query_text => {
    const f = await ok({ query_text });
    expect(f.conditional_filters).toEqual({ lifecycle_status: ['active'] });
  });
});



describe('finite grammar rejects partial explicit restrictions',()=>{
  it.each([
    '2024-02-01发生的重大事件','2024-02发生的重大事件','2024/02/01发生的重大事件',
    '2024年度及以后现金流','2024年度以前现金流','2024年度以来现金流',
    '只看已验证或待核验记录','只看已验证以及待核验记录','只看已验证、待核验记录',
    '2025q1营业收入','2025h1现金流',
  ])('rejects unsupported restriction before consuming any positive fragment: %s',async query_text=>{
    expect(await builder.buildRetrievalFilter({...input,query_text})).toMatchObject({status:'INVALID_INPUT'});
  });
  it('keeps structured date and multi-status values intact',async()=>{
    const f=await ok({query_text:'事件起:2024-02-01 事件止:2024-02-01 核验状态:verified,pending'});
    expect(f.conditional_filters).toMatchObject({event_from:'2024-02-01',event_to:'2024-02-01',verification_status:['verified','pending']});
  });
});
