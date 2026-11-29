import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CandidateMemory, HistoricalSnapshot, MemoryHit } from '../../src/domain/memory.js';
import type { RetrievalResult } from '../../src/domain/operations.js';
import type { SourceRef } from '../../src/domain/primitives.js';
import { riskStatusSchema, trackingStatusSchema } from '../../src/domain/taxonomy.js';
import type { ChatCompletionProvider } from '../../src/providers/llm-chat.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import type { StateApproval, StateApprover } from '../../src/storage/memory-store.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { DefaultMemoryUpdate } from '../../src/update/index.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const stores: SourceStorage[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const COMPANY_ID = 'cmp_upd_int';
const auth = {
  principal_id: 'update_orch_01',
  actor_type: 'system' as const,
  authorized_company_ids: [COMPANY_ID],
  capabilities: ['read' as const, 'write' as const],
};

/**
 * 测试专用可信 StateApprover：显式确认提案中的状态建议、重确认旧结论及独立风险准入。
 * 真实生产环境中由可信宿主或人工审核策略提供，绝不由模型提供。
 */
const testApprover: StateApprover = ({ proposal, previous, reconfirmation_required }) => {
  const approval: StateApproval = {};
  const suggestions = 'status_suggestions' in proposal ? proposal.status_suggestions : undefined;

  if (suggestions?.verification_status !== undefined) {
    approval.verification_status = suggestions.verification_status;
  }
  if (suggestions?.tracking_status != null) {
    approval.tracking_status = trackingStatusSchema.parse(suggestions.tracking_status);
    if (suggestions.status_as_of != null) {
      approval.status_as_of = suggestions.status_as_of;
    }
  }
  if (suggestions?.risk_status != null) {
    approval.risk_status = riskStatusSchema.parse(suggestions.risk_status);
  }

  for (const dim of reconfirmation_required) {
    if (approval[dim] === undefined && previous) {
      if (dim === 'verification_status') {
        approval.verification_status = previous.metadata.verification_status;
      } else if (dim === 'tracking_status' && previous.metadata.tracking_status != null) {
        approval.tracking_status = trackingStatusSchema.parse(previous.metadata.tracking_status);
      } else if (dim === 'risk_status' && previous.metadata.risk_status != null) {
        approval.risk_status = riskStatusSchema.parse(previous.metadata.risk_status);
      }
    }
  }

  const targetType =
    proposal.action === 'SKIP'
      ? null
      : proposal.action === 'INVALIDATE'
        ? previous?.metadata.memory_type
        : proposal.proposed_memory.memory_type;
  if (targetType === 'risk' && previous?.metadata.memory_type !== 'risk') {
    approval.independent_risk_approved = true;
  }

  return approval;
};

async function createRealStorage() {
  const root = await temporaryDirectory('update-storage-int-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.prepare('INSERT INTO companies VALUES(?,?,?,?,?)').run(
    COMPANY_ID,
    '华明新材（synthetic）',
    '["华明新材"]',
    '2026',
    '2026',
  );
  const store = await SourceStorage.open(root, db, { approveStates: testApprover });
  stores.push(store);
  return { store };
}

async function ingestDoc(store: SourceStorage, opId: string, filename: string, content: string): Promise<SourceRef> {
  const bytes = Buffer.from(content, 'utf8');
  const res = await store.ingestDocument({
    request_id: `req_${opId}`,
    operation_id: opId,
    subject: { type: 'company', id: COMPANY_ID },
    auth,
    file: {
      filename,
      content: bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    metadata: { document_type: 'annual_report', published_at: '2025-03-20T00:00:00.000Z', report_period: '2024' },
  });
  if (res.status !== 'OK') throw new Error(`ingestDocument failed: ${JSON.stringify(res)}`);
  return { type: 'document_chunk', document_id: res.data.document_id, chunk_id: res.data.chunk_ids[0]! };
}

async function appendCtx(store: SourceStorage, opId: string, messageId: string, body: string): Promise<SourceRef> {
  const res = await store.appendContext({
    request_id: `req_${opId}`,
    operation_id: opId,
    subject: { type: 'company', id: COMPANY_ID },
    auth,
    session_id: 'sess_upd_int',
    source_type: 'research_record',
    messages: [
      {
        message_id: messageId,
        role: 'user',
        body,
        source_refs: [],
        occurred_at: '2026-04-15T08:00:00.000Z',
      },
    ],
  });
  if (res.status !== 'OK') throw new Error(`appendContext failed: ${JSON.stringify(res)}`);
  return { type: 'context_message', context_id: res.data.context_id, message_id: messageId };
}

function toRawRef(ref: SourceRef) {
  return ref.type === 'document_chunk'
    ? { source_type: 'document_chunk' as const, document_id: ref.document_id, chunk_id: ref.chunk_id }
    : { source_type: 'context_message' as const, context_id: ref.context_id, message_id: ref.message_id };
}

function snapshotToHit(snapshot: HistoricalSnapshot): MemoryHit {
  return {
    metadata: snapshot.metadata,
    body: snapshot.body,
    match_reason: ['integration_test_lookup'],
  };
}

function okRetrieval(hits: MemoryHit[]): RetrievalResult {
  return {
    request_id: 'req_ret',
    status: 'OK',
    data: {
      hits,
      history: [],
      evidence: [],
      diagnostics: { candidate_count: hits.length, fallback_steps: [], warnings: [] },
    },
  };
}

function noMatchRetrieval(): RetrievalResult {
  return {
    request_id: 'req_ret_empty',
    status: 'NO_MATCH',
    error: { code: 'NO_MATCH', message: 'Empty recall', retryable: false },
    data: {
      hits: [],
      history: [],
      evidence: [],
      diagnostics: { candidate_count: 0, fallback_steps: [], warnings: [] },
    },
  };
}

function singleResponseProvider(payload: unknown): ChatCompletionProvider {
  return {
    model: 'controlled-int-test',
    async complete() {
      return JSON.stringify(payload);
    },
  };
}

async function getCurrentSnapshot(store: SourceStorage, memoryId: string): Promise<HistoricalSnapshot> {
  const res = await store.getMemory({
    request_id: `req_get_${memoryId}`,
    subject: { type: 'company', id: COMPANY_ID },
    auth,
    memory_id: memoryId,
  });
  if (res.status !== 'OK') throw new Error(`getMemory failed: ${JSON.stringify(res)}`);
  return res.data.snapshot;
}

describe('DefaultMemoryUpdate -> real SourceStorage.commitMemory end-to-end integration', () => {
  it('commits ADD -> SKIP -> corroborate -> refine -> evolve -> correct -> FLAG_DISPUTE -> INVALIDATE cleanly', async () => {
    const { store } = await createRealStorage();
    const ref1 = await ingestDoc(store, 'op_doc_1', '2024-annual.md', '【synthetic】2024年营收10.00亿元。');
    const ref2 = await ingestDoc(store, 'op_doc_2', '2024-audit-confirm.md', '【synthetic】审计附注独立确认2024年营收10.00亿元。');
    const ref3 = await ingestDoc(store, 'op_doc_3', '2024-segment.md', '【synthetic】其中华东地区贡献6.20亿元。');
    const ref4 = await ingestDoc(store, 'op_doc_4', '2025-annual.md', '【synthetic】2025年营收12.40亿元。');
    const ref5 = await ingestDoc(store, 'op_doc_5', '2024-correction.md', '【synthetic】会计差错更正：2024年营收更正为8.80亿元。');
    const ref6 = await appendCtx(store, 'op_ctx_6', 'msg_dispute', '【synthetic】外部专家访谈称2025年实际营收仅9.50亿元，存在口径外退货争议。');
    const ref7 = await appendCtx(store, 'op_ctx_7', 'msg_invalid', '【synthetic】核查确认整条记录误归属同名公司，无替代事实。');

    // 1. ADD (v1)
    const addUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'ADD',
        subtype: null,
        target_memory_id: null,
        reason: '冷启动新增营收表现记忆。',
        evidence_refs: [toRawRef(ref1)],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      }),
    });
    const addCand: CandidateMemory = {
      candidate_id: 'cand_add',
      company_id: COMPANY_ID,
      memory_category: 'financial_characteristics',
      memory_type: 'company_fact',
      topic_key: 'revenue_performance',
      title: '营业收入规模与增长',
      body: '## 当前特征\n2024年度营业收入10.00亿元[S1]。',
      source_refs: [ref1],
      report_periods: ['2024'],
      related_memory_ids: [],
    };
    const addRes = await addUpdater.proposeUpdate({
      request_id: 'req_u_add',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: addCand,
      retrieval: noMatchRetrieval(),
    });
    expect(addRes.status).toBe('OK');
    if (addRes.status !== 'OK') throw new Error('ADD proposal failed');

    const commit1 = await store.commitMemory({
      request_id: 'req_c_1',
      operation_id: 'op_mem_1',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: addRes.data.proposal,
      retrieval_status: 'NO_MATCH',
    });
    expect(['OK', 'PARTIAL']).toContain(commit1.status);
    if (commit1.status !== 'OK' && commit1.status !== 'PARTIAL') throw new Error('commit1 failed');
    if (commit1.data.outcome === 'skipped') throw new Error('expected committed');
    const memoryId = commit1.data.memory_id;
    expect(commit1.data.version).toBe(1);

    // 2. SKIP (duplicate -> no version increment)
    let snap = await getCurrentSnapshot(store, memoryId);
    const skipUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'SKIP',
        subtype: null,
        target_memory_id: memoryId,
        reason: '同一来源重复提取。',
        evidence_refs: [toRawRef(ref1)],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      }),
    });
    const skipRes = await skipUpdater.proposeUpdate({
      request_id: 'req_u_skip',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: addCand,
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(skipRes.status).toBe('OK');
    if (skipRes.status !== 'OK') throw new Error('SKIP proposal failed');
    const commitSkip = await store.commitMemory({
      request_id: 'req_c_skip',
      operation_id: 'op_mem_skip',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: skipRes.data.proposal,
      retrieval_status: 'OK',
    });
    expect(commitSkip.status).toBe('OK');
    if (commitSkip.status === 'OK') {
      expect(commitSkip.data.outcome).toBe('skipped');
      expect(commitSkip.data.publication).toBe('not_applicable');
    }
    expect((await getCurrentSnapshot(store, memoryId)).version).toBe(1);

    // 3. UPDATE / corroborate (v2)
    snap = await getCurrentSnapshot(store, memoryId);
    const corrUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'UPDATE',
        subtype: 'corroborate',
        target_memory_id: memoryId,
        reason: '审计附注独立佐证2024年营收。',
        evidence_refs: [toRawRef(ref2)],
        proposed_patch: {
          title: null,
          body_markdown: '## 当前特征\n2024年度营业收入10.00亿元[S1]，获审计附注独立印证[S2]。',
          time_info: null,
          tracking_status_proposal: null,
          risk_status_proposal: null,
          verification_status_proposal: null,
        },
        suggested_related_memory_ids: [],
      }),
    });
    const corrRes = await corrUpdater.proposeUpdate({
      request_id: 'req_u_corr',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...addCand, candidate_id: 'cand_corr', source_refs: [ref2] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(corrRes.status).toBe('OK');
    if (corrRes.status !== 'OK') throw new Error('corroborate failed');
    const commit2 = await store.commitMemory({
      request_id: 'req_c_2',
      operation_id: 'op_mem_2',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: corrRes.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(commit2.status);
    snap = await getCurrentSnapshot(store, memoryId);
    expect(snap.version).toBe(2);
    expect(snap.metadata.source_refs).toEqual([ref1, ref2]);

    // 4. UPDATE / refine (v3)
    const refineUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'UPDATE',
        subtype: 'refine',
        target_memory_id: memoryId,
        reason: '补充华东地区收入细节。',
        evidence_refs: [toRawRef(ref3)],
        proposed_patch: {
          title: null,
          body_markdown: '## 当前特征\n2024年度营业收入10.00亿元[S1][S2]，其中华东地区贡献6.20亿元[S3]。',
          time_info: null,
          tracking_status_proposal: null,
          risk_status_proposal: null,
          verification_status_proposal: null,
        },
        suggested_related_memory_ids: [],
      }),
    });
    const refineRes = await refineUpdater.proposeUpdate({
      request_id: 'req_u_refine',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...addCand, candidate_id: 'cand_refine', source_refs: [ref3] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(refineRes.status).toBe('OK');
    if (refineRes.status !== 'OK') throw new Error('refine failed');
    const commit3 = await store.commitMemory({
      request_id: 'req_c_3',
      operation_id: 'op_mem_3',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: refineRes.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(commit3.status);
    snap = await getCurrentSnapshot(store, memoryId);
    expect(snap.version).toBe(3);

    // 5. UPDATE / evolve (v4)
    const evolveUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'UPDATE',
        subtype: 'evolve',
        target_memory_id: memoryId,
        reason: '新增2025年度营业收入数据。',
        evidence_refs: [toRawRef(ref4)],
        proposed_patch: {
          title: null,
          body_markdown: '## 跨期特征\n- 2024年：10.00亿元[S1][S2]（华东6.20亿元[S3]）。\n- 2025年：12.40亿元[S4]。',
          time_info: {
            event_time: null,
            report_periods: ['2024', '2025'],
            effective_from: null,
            effective_to: null,
            status_as_of: null,
            work_time: null,
          },
          tracking_status_proposal: null,
          risk_status_proposal: null,
          verification_status_proposal: null,
        },
        suggested_related_memory_ids: [],
      }),
    });
    const evolveRes = await evolveUpdater.proposeUpdate({
      request_id: 'req_u_evolve',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...addCand, candidate_id: 'cand_evolve', source_refs: [ref4], report_periods: ['2025'] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(evolveRes.status).toBe('OK');
    if (evolveRes.status !== 'OK') throw new Error('evolve failed');
    const commit4 = await store.commitMemory({
      request_id: 'req_c_4',
      operation_id: 'op_mem_4',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: evolveRes.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(commit4.status);
    snap = await getCurrentSnapshot(store, memoryId);
    expect(snap.version).toBe(4);
    expect(snap.metadata.report_periods).toEqual(['2024', '2025']);

    // 6. UPDATE / correct (v5)
    const correctUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'UPDATE',
        subtype: 'correct',
        target_memory_id: memoryId,
        reason: '更正公告调减2024年度营收至8.80亿元。',
        evidence_refs: [toRawRef(ref5)],
        proposed_patch: {
          title: null,
          body_markdown:
            '## 跨期特征\n- 2024年：原披露10.00亿元[S1][S2]（华东6.20亿元[S3]），后更正为8.80亿元[S5]。\n- 2025年：12.40亿元[S4]。',
          time_info: {
            event_time: null,
            report_periods: ['2024', '2025'],
            effective_from: null,
            effective_to: null,
            status_as_of: null,
            work_time: null,
          },
          tracking_status_proposal: null,
          risk_status_proposal: null,
          verification_status_proposal: null,
        },
        suggested_related_memory_ids: [],
      }),
    });
    const correctRes = await correctUpdater.proposeUpdate({
      request_id: 'req_u_correct',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...addCand, candidate_id: 'cand_correct', source_refs: [ref5], report_periods: ['2024'] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(correctRes.status).toBe('OK');
    if (correctRes.status !== 'OK') throw new Error('correct failed');
    const commit5 = await store.commitMemory({
      request_id: 'req_c_5',
      operation_id: 'op_mem_5',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: correctRes.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(commit5.status);
    snap = await getCurrentSnapshot(store, memoryId);
    expect(snap.version).toBe(5);

    // 7. FLAG_DISPUTE (v6)
    const disputeUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'FLAG_DISPUTE',
        subtype: null,
        target_memory_id: memoryId,
        reason: '2025年营收存在年报与外部访谈矛盾，无法裁决。',
        evidence_refs: [toRawRef(ref6)],
        proposed_patch: {
          title: null,
          body_markdown:
            '## 争议记录\n- 2024年：更正后8.80亿元[S5]（原10.00亿元[S1][S2][S3]）。\n- 2025年：年报披露12.40亿元[S4]，外部访谈称实际9.50亿元[S6]，待核查。',
          time_info: null,
          tracking_status_proposal: null,
          risk_status_proposal: null,
          verification_status_proposal: 'disputed',
        },
        suggested_related_memory_ids: [],
      }),
    });
    const disputeRes = await disputeUpdater.proposeUpdate({
      request_id: 'req_u_dispute',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...addCand, candidate_id: 'cand_dispute', source_refs: [ref6], report_periods: ['2025'] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(disputeRes.status).toBe('OK');
    if (disputeRes.status !== 'OK') throw new Error('dispute failed');
    const commit6 = await store.commitMemory({
      request_id: 'req_c_6',
      operation_id: 'op_mem_6',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: disputeRes.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(commit6.status);
    snap = await getCurrentSnapshot(store, memoryId);
    expect(snap.version).toBe(6);
    expect(snap.metadata.verification_status).toBe('disputed');
    expect(snap.metadata.source_refs).toEqual([ref1, ref2, ref3, ref4, ref5, ref6]);

    // 8. INVALIDATE (v7)
    const preInvalidBody = snap.body;
    const invUpdater = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'INVALIDATE',
        subtype: null,
        target_memory_id: memoryId,
        reason: '核查确认整条记录误归属同名公司。',
        evidence_refs: [toRawRef(ref7)],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      }),
    });
    const invRes = await invUpdater.proposeUpdate({
      request_id: 'req_u_inv',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...addCand, candidate_id: 'cand_inv', source_refs: [ref7] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(invRes.status).toBe('OK');
    if (invRes.status !== 'OK') throw new Error('invalidate failed');
    const commit7 = await store.commitMemory({
      request_id: 'req_c_7',
      operation_id: 'op_mem_7',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: invRes.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(commit7.status);
    snap = await getCurrentSnapshot(store, memoryId);
    expect(snap.version).toBe(7);
    expect(snap.metadata.lifecycle_status).toBe('invalidated');
    expect(snap.body).toBe(preInvalidBody);
  });

  it('commits tracking_issue status_change and cross-type independent risk ADD + related link + risk_status progression', async () => {
    const { store } = await createRealStorage();
    const refInquiry = await ingestDoc(store, 'op_trk_1', 'inquiry.md', '【synthetic】交易所发出贸易业务问询函。');
    const refReply = await ingestDoc(store, 'op_trk_2', 'reply.md', '【synthetic】公司已提交问询回复并完成阶段跟踪。');
    const refRisk = await ingestDoc(store, 'op_trk_3', 'csrc-notice.md', '【synthetic】证监会就涉嫌虚构贸易正式立案调查。');
    const refRiskResolved = await ingestDoc(store, 'op_trk_4', 'csrc-close.md', '【synthetic】证监会结案并经中介机构专项核查确认整改到位。');

    // 1. ADD regulatory_issue (v1)
    const trkAddCand: CandidateMemory = {
      candidate_id: 'cand_trk_1',
      company_id: COMPANY_ID,
      memory_category: 'tracking_issue',
      memory_type: 'regulatory_issue',
      topic_key: 'regulatory_attention',
      title: '2024年报贸易业务问询跟踪',
      body: '## 事项\n交易所发出问询函[S1]。',
      source_refs: [refInquiry],
      related_memory_ids: [],
      status_suggestions: {
        origin: 'extraction',
        tracking_status: 'in_progress',
        status_as_of: '2025-05-10',
        reason: '问询核查进行中',
        evidence_refs: [refInquiry],
      },
    };
    const u1 = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'ADD',
        subtype: null,
        target_memory_id: null,
        reason: '新增监管问询持续跟踪事项。',
        evidence_refs: [toRawRef(refInquiry)],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      }),
    });
    const r1 = await u1.proposeUpdate({
      request_id: 'req_t_add',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: trkAddCand,
      retrieval: noMatchRetrieval(),
    });
    if (r1.status !== 'OK') throw new Error('trk ADD failed');
    const c1 = await store.commitMemory({
      request_id: 'req_tc_1',
      operation_id: 'op_trk_mem_1',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: r1.data.proposal,
      retrieval_status: 'NO_MATCH',
    });
    if ((c1.status !== 'OK' && c1.status !== 'PARTIAL') || c1.data.outcome === 'skipped') {
      throw new Error('trk commit1 failed');
    }
    const trackingId = c1.data.memory_id;
    let trkSnap = await getCurrentSnapshot(store, trackingId);
    expect(trkSnap.metadata.tracking_status).toBe('in_progress');
    expect(trkSnap.metadata.status_as_of).toBe('2025-05-10');

    // 2. UPDATE / status_change on regulatory_issue (in_progress -> completed)
    const u2 = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'UPDATE',
        subtype: 'status_change',
        target_memory_id: trackingId,
        reason: '公司已提交完整问询回复，常规问询办理完成。',
        evidence_refs: [toRawRef(refReply)],
        proposed_patch: {
          title: null,
          body_markdown: '## 进展\n- 2025-05-10：发出问询函[S1]。\n- 2025-06-20：提交完整回复[S2]。',
          time_info: {
            event_time: null,
            report_periods: [],
            effective_from: null,
            effective_to: null,
            status_as_of: '2025-06-20',
            work_time: null,
          },
          tracking_status_proposal: 'completed',
          risk_status_proposal: null,
          verification_status_proposal: null,
        },
        suggested_related_memory_ids: [],
      }),
    });
    const r2 = await u2.proposeUpdate({
      request_id: 'req_t_sc',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: {
        ...trkAddCand,
        candidate_id: 'cand_trk_2',
        source_refs: [refReply],
        status_suggestions: {
          origin: 'extraction',
          tracking_status: 'completed',
          status_as_of: '2025-06-20',
          reason: '公司已提交完整问询回复',
          evidence_refs: [refReply],
        },
      },
      retrieval: okRetrieval([snapshotToHit(trkSnap)]),
    });
    if (r2.status !== 'OK') throw new Error(`trk status_change failed: ${JSON.stringify(r2)}`);
    const c2 = await store.commitMemory({
      request_id: 'req_tc_2',
      operation_id: 'op_trk_mem_2',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: r2.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(c2.status);
    trkSnap = await getCurrentSnapshot(store, trackingId);
    expect(trkSnap.version).toBe(2);
    expect(trkSnap.metadata.tracking_status).toBe('completed');
    expect(trkSnap.metadata.status_as_of).toBe('2025-06-20');

    // 3. Cross-type independent risk ADD linked to trackingId (related_memory_ids verified by real Storage!)
    const riskCand: CandidateMemory = {
      candidate_id: 'cand_risk_1',
      company_id: COMPANY_ID,
      memory_category: 'tracking_issue',
      memory_type: 'risk',
      topic_key: 'regulatory_attention',
      title: '涉嫌虚构贸易被证监会立案调查风险',
      body: '## 风险\n2025-11-04 证监会正式立案调查[S1]。',
      source_refs: [refRisk],
      related_memory_ids: [],
      status_suggestions: {
        origin: 'extraction',
        tracking_status: 'in_progress',
        status_as_of: '2025-11-04',
        risk_status: 'identified',
        reason: '正式立案构成独立长期风险',
        evidence_refs: [refRisk],
      },
    };
    const u3 = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'ADD',
        subtype: null,
        target_memory_id: null,
        reason: '新增独立风险并关联原常规问询跟踪事项。',
        evidence_refs: [toRawRef(refRisk)],
        proposed_patch: null,
        suggested_related_memory_ids: [trackingId],
      }),
    });
    const r3 = await u3.proposeUpdate({
      request_id: 'req_risk_add',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: riskCand,
      retrieval: okRetrieval([snapshotToHit(trkSnap)]),
    });
    if (r3.status !== 'OK') throw new Error(`risk ADD failed: ${JSON.stringify(r3)}`);
    const c3 = await store.commitMemory({
      request_id: 'req_tc_3',
      operation_id: 'op_risk_mem_1',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: r3.data.proposal,
      retrieval_status: 'OK',
    });
    if ((c3.status !== 'OK' && c3.status !== 'PARTIAL') || c3.data.outcome === 'skipped') {
      throw new Error(`risk commit failed: ${JSON.stringify(c3)}`);
    }
    const riskId = c3.data.memory_id;
    let riskSnap = await getCurrentSnapshot(store, riskId);
    expect(riskSnap.metadata.memory_type).toBe('risk');
    expect(riskSnap.metadata.related_memory_ids).toEqual([trackingId]);
    expect(riskSnap.metadata.risk_status).toBe('identified');

    // 4. UPDATE / status_change on risk (risk_status: identified -> resolved with independent verification)
    const u4 = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'UPDATE',
        subtype: 'status_change',
        target_memory_id: riskId,
        reason: '证监会结案且中介机构核查确认整改到位，风险状态由 identified 变更为 resolved。',
        evidence_refs: [toRawRef(refRiskResolved)],
        proposed_patch: {
          title: null,
          body_markdown: '## 风险轨迹\n- 2025-11-04：立案调查[S1]。\n- 2026-06-01：结案并核查确认整改到位[S2]。',
          time_info: {
            event_time: null,
            report_periods: [],
            effective_from: null,
            effective_to: null,
            status_as_of: '2026-06-01',
            work_time: null,
          },
          tracking_status_proposal: 'completed',
          risk_status_proposal: 'resolved',
          verification_status_proposal: null,
        },
        suggested_related_memory_ids: [],
      }),
    });
    const r4 = await u4.proposeUpdate({
      request_id: 'req_risk_sc',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: {
        ...riskCand,
        candidate_id: 'cand_risk_2',
        source_refs: [refRiskResolved],
        status_suggestions: {
          origin: 'extraction',
          tracking_status: 'completed',
          status_as_of: '2026-06-01',
          risk_status: 'resolved',
          reason: '结案并经中介机构专项核查确认整改到位',
          evidence_refs: [refRiskResolved],
        },
      },
      retrieval: okRetrieval([snapshotToHit(riskSnap)]),
    });
    if (r4.status !== 'OK') throw new Error(`risk status_change failed: ${JSON.stringify(r4)}`);
    const c4 = await store.commitMemory({
      request_id: 'req_tc_4',
      operation_id: 'op_risk_mem_2',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: r4.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(c4.status);
    riskSnap = await getCurrentSnapshot(store, riskId);
    expect(riskSnap.version).toBe(2);
    expect(riskSnap.metadata.risk_status).toBe('resolved');
    expect(riskSnap.metadata.tracking_status).toBe('completed');
    expect(riskSnap.metadata.lifecycle_status).toBe('active'); // resolved is NOT invalidated
  });

  it('commits Extraction-shaped risk ADD (no risk_status in candidate) with identified risk_status, UPDATE/correct status_as_of, and SKIP on invalidated hit', async () => {
    const { store } = await createRealStorage();
    const refRisk1 = await ingestDoc(store, 'op_mf_1', 'risk-csrc.md', '【synthetic】证监会就涉嫌虚增收入立案调查。');
    const refFixDate = await ingestDoc(store, 'op_mf_2', 'risk-date-fix.md', '【synthetic】更正公告说明立案通知送达日期为2025-11-02。');
    const refInvalidate = await ingestDoc(store, 'op_mf_3', 'retract.md', '【synthetic】核查确认该项误归属同名公司，无替代事实。');

    // 1. MF-1: Direct Extraction-shaped risk candidate WITHOUT status_suggestions (tracking_status=null, no risk_status)
    const extractionShapedRisk: CandidateMemory = {
      candidate_id: 'cand_ext_risk',
      company_id: COMPANY_ID,
      memory_category: 'tracking_issue',
      memory_type: 'risk',
      topic_key: 'regulatory_attention',
      title: '涉嫌虚增收入被立案调查风险',
      body: '## 风险说明\n证监会立案调查[S1]。',
      source_refs: [refRisk1],
      related_memory_ids: [],
    };
    const uRiskAdd = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'ADD',
        subtype: null,
        target_memory_id: null,
        reason: '新增独立长期风险（Extraction 未带 risk_status）',
        evidence_refs: [toRawRef(refRisk1)],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      }),
    });
    const rRiskAdd = await uRiskAdd.proposeUpdate({
      request_id: 'req_mf_risk_add',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: extractionShapedRisk,
      retrieval: noMatchRetrieval(),
    });
    expect(rRiskAdd.status).toBe('OK');
    if (rRiskAdd.status !== 'OK') throw new Error(`MF-1 ADD failed: ${JSON.stringify(rRiskAdd)}`);

    const cRiskAdd = await store.commitMemory({
      request_id: 'req_mf_c1',
      operation_id: 'op_mf_mem_1',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: rRiskAdd.data.proposal,
      retrieval_status: 'NO_MATCH',
    });
    expect(['OK', 'PARTIAL']).toContain(cRiskAdd.status);
    if ((cRiskAdd.status !== 'OK' && cRiskAdd.status !== 'PARTIAL') || cRiskAdd.data.outcome === 'skipped') {
      throw new Error('Expected committed risk');
    }
    const riskId = cRiskAdd.data.memory_id;
    let snap = await getCurrentSnapshot(store, riskId);
    expect(snap.metadata.memory_type).toBe('risk');
    expect(snap.metadata.risk_status).toBe('identified');

    // 2. MF-3: UPDATE/correct setting tracking_status + earlier/corrected status_as_of commits cleanly
    const uCorrectDate = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'UPDATE',
        subtype: 'correct',
        target_memory_id: riskId,
        reason: '更正公告确认通知送达日期为2025-11-02，补充跟踪状态及观察日期',
        evidence_refs: [toRawRef(refFixDate)],
        proposed_patch: {
          title: null,
          body_markdown: '## 风险说明\n证监会立案调查[S1]，更正确认送达日期为2025-11-02[S2]。',
          time_info: {
            event_time: null,
            report_periods: [],
            effective_from: null,
            effective_to: null,
            status_as_of: '2025-11-02',
            work_time: null,
          },
          tracking_status_proposal: 'in_progress',
          risk_status_proposal: null,
          verification_status_proposal: null,
        },
        suggested_related_memory_ids: [],
      }),
    });
    const rCorrect = await uCorrectDate.proposeUpdate({
      request_id: 'req_mf_correct',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...extractionShapedRisk, candidate_id: 'cand_fix', source_refs: [refFixDate] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(rCorrect.status).toBe('OK');
    if (rCorrect.status !== 'OK') throw new Error(`MF-3 correct failed: ${JSON.stringify(rCorrect)}`);
    const cCorrect = await store.commitMemory({
      request_id: 'req_mf_c2',
      operation_id: 'op_mf_mem_2',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: rCorrect.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(cCorrect.status);
    snap = await getCurrentSnapshot(store, riskId);
    expect(snap.version).toBe(2);
    expect(snap.metadata.tracking_status).toBe('in_progress');
    expect(snap.metadata.status_as_of).toBe('2025-11-02');
    expect(snap.metadata.risk_status).toBe('identified');

    // 3. MF-4: Invalidate memory, then SKIP repeated candidate targeting the invalidated memory without resurrection
    const uInv = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'INVALIDATE',
        subtype: null,
        target_memory_id: riskId,
        reason: '核查确认误归属同名公司',
        evidence_refs: [toRawRef(refInvalidate)],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      }),
    });
    const rInv = await uInv.proposeUpdate({
      request_id: 'req_mf_inv',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: { ...extractionShapedRisk, candidate_id: 'cand_inv', source_refs: [refInvalidate] },
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    if (rInv.status !== 'OK') throw new Error('MF-4 invalidate failed');
    const cInv = await store.commitMemory({
      request_id: 'req_mf_c3',
      operation_id: 'op_mf_mem_3',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: rInv.data.proposal,
      retrieval_status: 'OK',
    });
    expect(['OK', 'PARTIAL']).toContain(cInv.status);
    snap = await getCurrentSnapshot(store, riskId);
    expect(snap.version).toBe(3);
    expect(snap.metadata.lifecycle_status).toBe('invalidated');

    const uSkipDead = new DefaultMemoryUpdate({
      chatProvider: singleResponseProvider({
        decision_status: 'decided',
        action: 'SKIP',
        subtype: null,
        target_memory_id: riskId,
        reason: '重复出现已失效的误归属资料，跳过防止复活',
        evidence_refs: [toRawRef(refRisk1)],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      }),
    });
    const rSkipDead = await uSkipDead.proposeUpdate({
      request_id: 'req_mf_skip_dead',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      candidate: extractionShapedRisk,
      retrieval: okRetrieval([snapshotToHit(snap)]),
    });
    expect(rSkipDead.status).toBe('OK');
    if (rSkipDead.status !== 'OK') throw new Error(`MF-4 SKIP dead failed: ${JSON.stringify(rSkipDead)}`);
    const cSkipDead = await store.commitMemory({
      request_id: 'req_mf_c4',
      operation_id: 'op_mf_mem_4',
      subject: { type: 'company', id: COMPANY_ID },
      auth,
      proposal: rSkipDead.data.proposal,
      retrieval_status: 'OK',
    });
    expect(cSkipDead.status).toBe('OK');
    if (cSkipDead.status === 'OK') {
      expect(cSkipDead.data.outcome).toBe('skipped');
      expect(cSkipDead.data.publication).toBe('not_applicable');
    }
    expect((await getCurrentSnapshot(store, riskId)).version).toBe(3);
  });
});
