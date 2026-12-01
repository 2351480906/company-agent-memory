import { describe, expect, it } from 'vitest';
import {
  companyProfileRequestSchema,
  companySynthesisRequestSchema,
} from '../../src/agent/profile-workflow.js';

const subject = { type: 'company' as const, id: 'cmp_agent_profile' };

describe('Agent Profile / Synthesis request contract boundaries', () => {
  it('accepts valid current and historical requests and rejects caller-supplied privilege or runtime fields', () => {
    expect(
      companyProfileRequestSchema.safeParse({
        request_id: 'req_prof_cur',
        subject,
        as_of: null,
      }).success,
    ).toBe(true);
    expect(
      companyProfileRequestSchema.safeParse({
        request_id: 'req_prof_hist',
        subject,
        as_of: '2026-06-01T00:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      companySynthesisRequestSchema.safeParse({
        request_id: 'req_synth_cur',
        subject,
        query_text: '请总结企业整体经营趋势与主要风险主线',
        as_of: null,
      }).success,
    ).toBe(true);

    // Rejects business report period mistaken for UTC as_of, or empty/whitespace synthesis query
    expect(
      companyProfileRequestSchema.safeParse({
        request_id: 'req_bad_asof',
        subject,
        as_of: '2025',
      }).success,
    ).toBe(false);
    expect(
      companySynthesisRequestSchema.safeParse({
        request_id: 'req_blank_query',
        subject,
        query_text: '   \t\n ',
        as_of: null,
      }).success,
    ).toBe(false);

    // Rejects caller-supplied auth, retrieval, memory hits, providers, outbound permission, company override, SQL or file path
    const forbiddenFields: Array<Record<string, unknown>> = [
      { auth: { principal_id: 'spoof', actor_type: 'system', authorized_company_ids: ['cmp_agent_profile'], capabilities: ['read'] } },
      { retrieval: { status: 'OK' } },
      { hits: [] },
      { chatProvider: {} },
      { embeddingProvider: {} },
      { allowModelOutbound: true },
      { company_name: '冒名企业' },
      { sql: 'SELECT * FROM memories' },
      { file_path: 'companies/cmp_agent_profile/profile.md' },
    ];
    for (const extra of forbiddenFields) {
      expect(
        companyProfileRequestSchema.safeParse({
          request_id: 'req_prof_extra',
          subject,
          as_of: null,
          ...extra,
        }).success,
      ).toBe(false);
      expect(
        companySynthesisRequestSchema.safeParse({
          request_id: 'req_synth_extra',
          subject,
          query_text: '综合观察',
          as_of: null,
          ...extra,
        }).success,
      ).toBe(false);
    }
  });
});
