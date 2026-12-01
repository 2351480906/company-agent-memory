import { beforeEach, describe, expect, it } from 'vitest';
import { coreTopics, memories, searchDemo, sourceFor } from '../../web/src/demo-data.js';
import { demoMemoryClient } from '../../web/src/services/demo-memory-client.js';
import { V13_TOPICS } from '../../web/src/services/taxonomy.js';

beforeEach(() => {
  demoMemoryClient.resetDemoState();
});

describe('synthetic presentation data (backwards-compatible facade)', () => {
  it('matches natural-language example questions without matching unrelated topics', () => {
    expect(searchDemo('公司如何盈利？', '全部主题', false).map((memory) => memory.id)).toEqual(['MEM-002']);
    expect(searchDemo('核心产品有哪些？', '全部主题', false).map((memory) => memory.id)).toEqual(['MEM-006']);
  });
  it('retains explicit topic and verification constraints even when no results remain', () => {
    expect(searchDemo('公司如何盈利？', '股权与控制', false)).toEqual([]);
    expect(searchDemo('竞争优势', '全部主题', true)).toEqual([]);
    expect(searchDemo('未知信息', '全部主题', false)).toEqual([]);
  });
  it('resolves every historical and current evidence anchor to a synthetic source', () => {
    for (const memory of memories) {
      for (const version of memory.versions) {
        for (const anchor of version.sourceIds) expect(sourceFor(anchor)?.section.text).toContain('虚构材料');
      }
    }
    expect(coreTopics).toHaveLength(6);
  });
});

describe('V1.3 DemoMemoryClient contract alignment & pure Long-Term Memory boundaries', () => {
  it('provides 6 distinct synthetic BSE-style companies and all 41 frozen V1.3 topics', () => {
    expect(demoMemoryClient.listCompanies().map((c) => c.company_id)).toEqual([
      'COMP-XUYANG',
      'COMP-QINGHE',
      'COMP-XINGLAN',
      'COMP-HUACHEN',
      'COMP-MINGYUAN',
      'COMP-ZERUI',
    ]);
    expect(V13_TOPICS).toHaveLength(41);
  });

  it('validates 1-based [Sn] markers against source_refs across every synthetic snapshot', () => {
    for (const company of demoMemoryClient.listCompanies()) {
      const profile = demoMemoryClient.getCompanyProfile(company.company_id, null);
      for (const rec of profile.memories) {
        for (const snap of rec.versions) {
          for (const match of snap.body.matchAll(/\[S(\d+)\]/g)) {
            const idx = Number(match[1]);
            expect(idx).toBeGreaterThanOrEqual(1);
            expect(idx).toBeLessThanOrEqual(snap.source_refs.length);
            const binding = snap.source_refs[idx - 1]!;
            expect(binding.marker).toBe(`[S${idx}]`);
            expect(demoMemoryClient.resolveAnchor(company.company_id, binding.anchor)?.segment.text).toContain('虚构材料');
          }
        }
      }
    }
  });

  it('detects multiple companies in a single turn and recalls memories across both', () => {
    const detected = demoMemoryClient.detectCompaniesFromText('对比旭阳新材和清禾精密材料的毛利率与风险');
    expect(detected).toEqual(['COMP-XUYANG', 'COMP-QINGHE']);

    const turn = demoMemoryClient.runAgentTurn({
      text: '对比旭阳新材和清禾精密材料的毛利率与风险',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(turn.detected_company_ids).toEqual(['COMP-XUYANG', 'COMP-QINGHE']);
    expect(turn.assistant_message.recalled_memories?.some((m) => m.company_id === 'COMP-XUYANG')).toBe(true);
    expect(turn.assistant_message.recalled_memories?.some((m) => m.company_id === 'COMP-QINGHE')).toBe(true);
  });

  it('returns explicit memory_gap instead of stateless RAG document fallback when topic has no memory', () => {
    const res = demoMemoryClient.searchMemories({
      company_id: 'COMP-XUYANG',
      query_text: '华东成品周转仓租赁情况？',
      as_of: null,
      category: 'all',
      topic_key: 'all',
      verified_only: false,
      verification_status: 'all',
      lifecycle_status: 'active',
      tracking_status: 'all',
      risk_status: 'all',
      report_period: 'all',
    });
    expect(res.status).toBe('NO_MATCH');
    expect(res.hits).toHaveLength(0);

    const turn = demoMemoryClient.runAgentTurn({
      text: '旭阳新材华东成品周转仓的租赁情况？',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(turn.assistant_message.answer_kind).toBe('memory_gap');
    expect(turn.assistant_message.text).toContain('信息缺口');
  });

  it('excludes invalidated memories from current profile and replays historical states via as_of', () => {
    const latest = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    expect(latest.memories.some((m) => m.memory_id === 'MEM-013')).toBe(false);
    expect(latest.invalidated_count).toBe(1);

    const beforeClarification = demoMemoryClient.getCompanyProfile('COMP-XUYANG', '2026-03-20T23:59:59Z');
    const mem13 = beforeClarification.memories.find((m) => m.memory_id === 'MEM-013');
    expect(mem13?.current.version).toBe(1);
    expect(mem13?.current.lifecycle_status).toBe('active');
    expect(mem13?.current.verification_status).toBe('unverified');

    const q3Replay = demoMemoryClient.getCompanyProfile('COMP-XUYANG', '2025-10-01T23:59:59Z');
    const mem1 = q3Replay.memories.find((m) => m.memory_id === 'MEM-001');
    expect(mem1?.current.version).toBe(1);
    expect(mem1?.current.body).not.toContain('新能源装备');
  });

  it('marks 6th-category company_synthesis as derived non-memory with caution refs and respects as_of cutoff', () => {
    const synth = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', null);
    expect(synth.is_derived_non_memory).toBe(true);
    expect(synth.disclaimer).toContain('非正式长期记忆');
    expect(synth.source_memories.length).toBeGreaterThan(0);
    expect(synth.caution_memories.some((m) => m.memory_id === 'MEM-008' && m.verification_status === 'disputed')).toBe(true);
    expect(synth.card_stance.endsWith('。')).toBe(true);

    // P0-1: Historical as_of synthesis must NOT leak future 2026 disputes/inquiries
    const synth2025 = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', '2025-10-01T23:59:59Z');
    expect(synth2025.overall_stance).not.toContain('同一控制口径争议');
    expect(synth2025.overall_stance).not.toContain('问询');

    const synthMar2026 = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', '2026-03-20T23:59:59Z');
    expect(synthMar2026.overall_stance).toContain('传闻');
    expect(synthMar2026.overall_stance).not.toContain('问询');
  });

  it('prevents closed risk false-flagging, isolates invalidated rumor without MEM-001 collision, and returns EVT-004', () => {
    const compareTurn = demoMemoryClient.runAgentTurn({
      text: '对比旭阳新材和清禾精密材料的毛利率与风险',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(compareTurn.assistant_message.text).not.toContain('法律合规跟进 [风险]');

    const rumorTurn = demoMemoryClient.runAgentTurn({
      text: '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(rumorTurn.assistant_message.recalled_memories?.map((m) => m.memory_id)).toEqual(['MEM-013']);
    expect(rumorTurn.latest_event_id).toBe('EVT-004');
  });
});
