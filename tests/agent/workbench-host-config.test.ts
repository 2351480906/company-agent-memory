import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { formatWorkbenchStartupFailure, parseWorkbenchHostConfig } from '../../src/agent/workbench-host.js';

const valid = {
  root: join(tmpdir(), 'workbench-memory'),
  auth: { principal_id: 'operator-1', actor_type: 'human', authorized_company_ids: ['company-1'], capabilities: ['read'] },
  managed_companies: [{ company_id: 'company-1', company_name: '测试企业', aliases: [] }],
};

describe('trusted workbench host config', () => {
  it('defaults model outbound off and derives the permitted company list from trusted config', () => {
    expect(parseWorkbenchHostConfig(valid)).toMatchObject({ allow_model_outbound: false, auth: valid.auth, managed_companies: valid.managed_companies });
  });

  it('rejects request-shaped secrets and malformed trust configuration', () => {
    expect(() => parseWorkbenchHostConfig({ ...valid, allow_model_outbound: 'true' })).toThrow();
    expect(() => parseWorkbenchHostConfig({ ...valid, auth: { ...valid.auth, authorized_company_ids: ['other-company'] } })).toThrow();
    expect(() => parseWorkbenchHostConfig({ ...valid, unknown: 'untrusted' })).toThrow();
  });
});

describe('workbench startup diagnostics', () => {
  it('shows actionable startup errors while redacting configured API keys', () => {
    expect(formatWorkbenchStartupFailure(new Error('invalid setting near deepseek-secret'), ['deepseek-secret']))
      .toBe('Error: invalid setting near [REDACTED]');
  });

  it('reports host config issue paths without printing supplied company values', () => {
    let failure: unknown;
    try { parseWorkbenchHostConfig({ ...valid, company_name: 'confidential-company-name' }); }
    catch (error) { failure = error; }
    const details = formatWorkbenchStartupFailure(failure);
    expect(details).toContain('company_name');
    expect(details).not.toContain('confidential-company-name');
  });
});
