import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CandidateMemory, MemoryHit } from '../../src/domain/memory.js';
import type { RetrievalResult } from '../../src/domain/operations.js';
import { riskStatusSchema, trackingStatusSchema } from '../../src/domain/taxonomy.js';
import { createOpenAICompatibleChatProviderFromEnv } from '../../src/providers/llm-chat.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import type { StateApproval, StateApprover } from '../../src/storage/memory-store.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { DefaultMemoryUpdate } from '../../src/update/index.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const explicitLiveOptIn = process.env.RUN_LIVE_LLM_TEST === '1';
const liveProvider = explicitLiveOptIn
  ? createOpenAICompatibleChatProviderFromEnv(process.env, { loadDotEnv: true })
  : null;
const configured = liveProvider !== null;

if (!configured) {
  console.info(
    '[update-live] skipped: set RUN_LIVE_LLM_TEST=1 (with DEEPSEEK_API_KEY in local .env or shell env) to run the explicit real LLM update smoke test',
  );
}

const liveApprover: StateApprover = ({ proposal, previous, reconfirmation_required }) => {
  const approval: StateApproval = {};
  const suggestions = 'status_suggestions' in proposal ? proposal.status_suggestions : undefined;
  if (suggestions?.verification_status !== undefined) {
    approval.verification_status = suggestions.verification_status;
  }
  if (suggestions?.tracking_status != null) {
    approval.tracking_status = trackingStatusSchema.parse(suggestions.tracking_status);
    if (suggestions.status_as_of != null) approval.status_as_of = suggestions.status_as_of;
  }
  if (suggestions?.risk_status != null) {
    approval.risk_status = riskStatusSchema.parse(suggestions.risk_status);
  }
  for (const dim of reconfirmation_required) {
    if (approval[dim] === undefined && previous) {
      if (dim === 'verification_status') approval.verification_status = previous.metadata.verification_status;
      if (dim === 'tracking_status' && previous.metadata.tracking_status != null) {
        approval.tracking_status = trackingStatusSchema.parse(previous.metadata.tracking_status);
      }
      if (dim === 'risk_status' && previous.metadata.risk_status != null) {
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

describe('explicit live LLM update smoke test', () => {
  it.skipIf(!configured)(
    'runs live DeepSeek update decisions (cold-start ADD, evolve UPDATE, unresolved, cross-type risk ADD) and commits to real SourceStorage',
    async () => {
      const root = await temporaryDirectory('update-live-');
      const db = openStorageDatabase(join(root, 'memory.db'));
      const companyId = 'cmp_live_upd';
      db.prepare('INSERT INTO companies VALUES(?,?,?,?,?)').run(
        companyId,
        '星辰精密科技（synthetic）',
        '[]',
        '2026',
        '2026',
      );
      const store = await SourceStorage.open(root, db, { approveStates: liveApprover });

      try {
        const auth = {
          principal_id: 'live_upd_smoke',
          actor_type: 'system' as const,
          authorized_company_ids: [companyId],
          capabilities: ['read' as const, 'write' as const],
        };

        const ingest = async (opId: string, filename: string, text: string) => {
          const bytes = Buffer.from(text, 'utf8');
          const res = await store.ingestDocument({
            request_id: `req_${opId}`,
            operation_id: opId,
            subject: { type: 'company', id: companyId },
            auth,
            file: {
              filename,
              content: bytes,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            },
            metadata: { document_type: 'annual_report', published_at: '2025-03-20T00:00:00.000Z', report_period: '2024' },
          });
          if (res.status !== 'OK') throw new Error('Live ingest failed');
          return {
            type: 'document_chunk' as const,
            document_id: res.data.document_id,
            chunk_id: res.data.chunk_ids[0]!,
          };
        };

        const ref2024 = await ingest(
          'op_live_doc1',
          'synthetic-2024.md',
          '【synthetic 虚构企业资料】2024年度公司实现营业收入18.60亿元，较2023年度的15.20亿元同比增长22.37%。',
        );
        const ref2025 = await ingest(
          'op_live_doc2',
          'synthetic-2025.md',
          '【synthetic 虚构企业资料】2025年度公司实现营业收入21.40亿元，较2024年度同比增长15.05%，合并报表口径一致。',
        );
        const refInq1 = await ingest(
          'op_live_doc3',
          'synthetic-inq-01.md',
          '【synthetic 虚构企业资料】交易所就2025年报收入确认政策发出问询函（编号：问询函〔2026〕01号），目前处于跟进核查阶段。',
        );
        const refInq2 = await ingest(
          'op_live_doc4',
          'synthetic-inq-08.md',
          '【synthetic 虚构企业资料】交易所就公司与星辰控股关联交易公允性发出专项问询函（编号：问询函〔2026〕08号），目前处于跟进核查阶段。',
        );
        const refAmbigReply = await ingest(
          'op_live_doc5',
          'synthetic-ambig-reply.md',
          '【synthetic 虚构企业资料】公司已于近日向交易所提交了问询函回复材料，目前等待监管审核（未写明具体问询函编号或事项）。',
        );
        const refRiskNotice = await ingest(
          'op_live_doc6',
          'synthetic-csrc-risk.md',
          '【synthetic 虚构企业资料】基于前期2025年报收入确认问询函（问询函〔2026〕01号）核查线索，中国证监会于2026年5月10日对公司涉嫌虚构贸易虚增收入正式立案调查，构成独立长期风险。',
        );

        const updater = new DefaultMemoryUpdate({
          chatProvider: liveProvider,
          companyName: '星辰精密科技（synthetic）',
          maxRetries: 1,
        });

        // 1. Cold-start ADD -> commit v1
        const cand1: CandidateMemory = {
          candidate_id: 'cand_live_1',
          company_id: companyId,
          memory_category: 'financial_characteristics',
          memory_type: 'company_fact',
          topic_key: 'revenue_performance',
          title: '营业收入规模与增长',
          body: '## 当前特征\n2024年度公司实现营业收入18.60亿元，较2023年度的15.20亿元同比增长22.37%[S1]。',
          source_refs: [ref2024],
          report_periods: ['2023', '2024'],
          related_memory_ids: [],
        };
        const noMatch: RetrievalResult = {
          request_id: 'req_live_ret0',
          status: 'NO_MATCH',
          error: { code: 'NO_MATCH', message: 'Empty', retryable: false },
          data: {
            hits: [],
            history: [],
            evidence: [],
            diagnostics: { candidate_count: 0, fallback_steps: [], warnings: [] },
          },
        };
        const resAdd = await updater.proposeUpdate({
          request_id: 'req_live_add',
          subject: { type: 'company', id: companyId },
          auth,
          candidate: cand1,
          retrieval: noMatch,
        });
        expect(resAdd.status).toBe('OK');
        if (resAdd.status !== 'OK') throw new Error(`Live ADD failed: ${JSON.stringify(resAdd)}`);
        expect(resAdd.data.proposal.action).toBe('ADD');

        const committed1 = await store.commitMemory({
          request_id: 'req_live_c1',
          operation_id: 'op_live_m1',
          subject: { type: 'company', id: companyId },
          auth,
          proposal: resAdd.data.proposal,
          retrieval_status: 'NO_MATCH',
        });
        if ((committed1.status !== 'OK' && committed1.status !== 'PARTIAL') || committed1.data.outcome === 'skipped') {
          throw new Error('Live commit1 failed');
        }
        const memId = committed1.data.memory_id;
        const got1 = await store.getMemory({
          request_id: 'req_live_g1',
          subject: { type: 'company', id: companyId },
          auth,
          memory_id: memId,
        });
        if (got1.status !== 'OK') throw new Error('Live get1 failed');

        // 2. Evolve UPDATE -> commit v2
        const cand2: CandidateMemory = {
          candidate_id: 'cand_live_2',
          company_id: companyId,
          memory_category: 'financial_characteristics',
          memory_type: 'company_fact',
          topic_key: 'revenue_performance',
          title: '营业收入规模与增长',
          body: '## 当前特征\n2025年度公司实现营业收入21.40亿元，同比增长15.05%（合并口径一致）[S1]。',
          source_refs: [ref2025],
          report_periods: ['2025'],
          related_memory_ids: [],
        };
        const hit1: MemoryHit = {
          metadata: got1.data.snapshot.metadata,
          body: got1.data.snapshot.body,
          match_reason: ['same_topic_key'],
        };
        const resEvolve = await updater.proposeUpdate({
          request_id: 'req_live_evolve',
          subject: { type: 'company', id: companyId },
          auth,
          candidate: cand2,
          retrieval: {
            request_id: 'req_live_ret1',
            status: 'OK',
            data: {
              hits: [hit1],
              history: [],
              evidence: [],
              diagnostics: { candidate_count: 1, fallback_steps: [], warnings: [] },
            },
          },
        });
        expect(resEvolve.status).toBe('OK');
        if (resEvolve.status !== 'OK') throw new Error(`Live evolve failed: ${JSON.stringify(resEvolve)}`);
        expect(resEvolve.data.proposal.action).toBe('UPDATE');
        expect(resEvolve.data.proposal.subtype).toBe('evolve');

        const committed2 = await store.commitMemory({
          request_id: 'req_live_c2',
          operation_id: 'op_live_m2',
          subject: { type: 'company', id: companyId },
          auth,
          proposal: resEvolve.data.proposal,
          retrieval_status: 'OK',
        });
        expect(['OK', 'PARTIAL']).toContain(committed2.status);

        // Prepare two active regulatory_issue memories in real SourceStorage for scenes 3 & 4
        const seedTracking = async (opId: string, title: string, body: string, ref: typeof refInq1) => {
          const c = await store.commitMemory({
            request_id: `req_${opId}`,
            operation_id: opId,
            subject: { type: 'company', id: companyId },
            auth,
            retrieval_status: 'NO_MATCH',
            proposal: {
              action: 'ADD',
              subtype: 'new',
              target_memory_id: null,
              expected_version: null,
              change_reason: 'Seed synthetic regulatory_issue for live update smoke test',
              evidence_refs: [ref],
              proposed_memory: {
                memory_category: 'tracking_issue',
                memory_type: 'regulatory_issue',
                topic_key: 'regulatory_attention',
                title,
                source_refs: [ref],
                related_memory_ids: [],
                body,
              },
              status_suggestions: {
                origin: 'update',
                tracking_status: 'in_progress',
                status_as_of: '2026-03-15',
                reason: '问询函跟进核查中',
                evidence_refs: [ref],
              },
            },
          });
          if ((c.status !== 'OK' && c.status !== 'PARTIAL') || c.data.outcome === 'skipped') {
            throw new Error(`Seed tracking failed: ${JSON.stringify(c)}`);
          }
          const g = await store.getMemory({
            request_id: `req_get_${opId}`,
            subject: { type: 'company', id: companyId },
            auth,
            memory_id: c.data.memory_id,
          });
          if (g.status !== 'OK') throw new Error('Get seeded tracking failed');
          return g.data.snapshot;
        };

        const inqSnap1 = await seedTracking(
          'op_live_seed_inq1',
          '2025年报收入确认问题问询函跟踪',
          '## 事项\n交易所就2025年报收入确认政策发出问询函（编号：问询函〔2026〕01号），目前处于跟进核查阶段[S1]。',
          refInq1,
        );
        const inqSnap2 = await seedTracking(
          'op_live_seed_inq2',
          '关联交易公允性专项问询函跟踪',
          '## 事项\n交易所就公司与星辰控股关联交易公允性发出专项问询函（编号：问询函〔2026〕08号），目前处于跟进核查阶段[S1]。',
          refInq2,
        );

        // 3. Unresolved ambiguous case (two similar inquiry letters, reply lacks identifier)
        const candAmbig: CandidateMemory = {
          candidate_id: 'cand_live_3',
          company_id: companyId,
          memory_category: 'tracking_issue',
          memory_type: 'regulatory_issue',
          topic_key: 'regulatory_attention',
          title: '公司已提交交易所问询回复',
          body: '## 进展\n公司已于近日向交易所提交了问询函回复材料，目前等待监管审核（未写明具体问询函编号或事项）[S1]。',
          source_refs: [refAmbigReply],
          related_memory_ids: [],
          status_suggestions: {
            origin: 'extraction',
            tracking_status: 'waiting',
            status_as_of: '2026-04-20',
            reason: '等待监管审核',
            evidence_refs: [refAmbigReply],
          },
        };
        const resUnresolved = await updater.proposeUpdate({
          request_id: 'req_live_unresolved',
          subject: { type: 'company', id: companyId },
          auth,
          candidate: candAmbig,
          retrieval: {
            request_id: 'req_live_ret2',
            status: 'OK',
            data: {
              hits: [
                { metadata: inqSnap1.metadata, body: inqSnap1.body, match_reason: ['same_topic_key'] },
                { metadata: inqSnap2.metadata, body: inqSnap2.body, match_reason: ['same_topic_key'] },
              ],
              history: [],
              evidence: [],
              diagnostics: { candidate_count: 2, fallback_steps: [], warnings: [] },
            },
          },
        });
        expect(resUnresolved.status).toBe('ERROR');
        if (resUnresolved.status === 'ERROR') {
          expect(resUnresolved.error.code).toBe('INTERNAL_ERROR');
          expect(resUnresolved.error.retryable).toBe(false);
          expect(resUnresolved.error.message).toMatch(/^UNRESOLVED:/);
        }

        // 4. Cross-type independent risk ADD + related_memory_ids linking original regulatory_issue
        const candRisk: CandidateMemory = {
          candidate_id: 'cand_live_4',
          company_id: companyId,
          memory_category: 'tracking_issue',
          memory_type: 'risk',
          topic_key: 'regulatory_attention',
          title: '涉嫌虚构贸易虚增收入被证监会立案调查风险',
          body: '## 风险说明\n基于前期2025年报收入确认问询函（问询函〔2026〕01号）核查线索，中国证监会于2026年5月10日对公司涉嫌虚构贸易虚增收入正式立案调查，构成独立长期风险[S1]。',
          source_refs: [refRiskNotice],
          related_memory_ids: [],
          status_suggestions: {
            origin: 'extraction',
            tracking_status: 'in_progress',
            status_as_of: '2026-05-10',
            risk_status: 'identified',
            reason: '证监会正式立案构成独立长期风险',
            evidence_refs: [refRiskNotice],
          },
        };
        const resCrossRisk = await updater.proposeUpdate({
          request_id: 'req_live_risk',
          subject: { type: 'company', id: companyId },
          auth,
          candidate: candRisk,
          retrieval: {
            request_id: 'req_live_ret3',
            status: 'OK',
            data: {
              hits: [
                { metadata: inqSnap1.metadata, body: inqSnap1.body, match_reason: ['same_topic_key'] },
              ],
              history: [],
              evidence: [],
              diagnostics: { candidate_count: 1, fallback_steps: [], warnings: [] },
            },
          },
        });
        expect(resCrossRisk.status).toBe('OK');
        if (resCrossRisk.status !== 'OK') {
          throw new Error(`Live cross-type risk ADD failed: ${JSON.stringify(resCrossRisk)}`);
        }
        expect(resCrossRisk.data.proposal.action).toBe('ADD');
        if (resCrossRisk.data.proposal.action === 'ADD') {
          expect(resCrossRisk.data.proposal.proposed_memory.memory_type).toBe('risk');
          expect(resCrossRisk.data.proposal.proposed_memory.related_memory_ids).toContain(
            inqSnap1.memory_id,
          );
        }

        const committedRisk = await store.commitMemory({
          request_id: 'req_live_c3',
          operation_id: 'op_live_m3',
          subject: { type: 'company', id: companyId },
          auth,
          proposal: resCrossRisk.data.proposal,
          retrieval_status: 'OK',
        });
        expect(['OK', 'PARTIAL']).toContain(committedRisk.status);

        console.info(
          `[update-live] model=${liveProvider!.model}, ADD=${resAdd.data.proposal.action}/${resAdd.data.proposal.subtype}, EVOLVE=${resEvolve.data.proposal.action}/${resEvolve.data.proposal.subtype}, UNRESOLVED=${resUnresolved.status}, CROSS_RISK=${resCrossRisk.data.proposal.action}/${resCrossRisk.data.proposal.subtype} (linked=${inqSnap1.memory_id})`,
        );
      } finally {
        store.close();
      }
    },
    120_000,
  );
});
