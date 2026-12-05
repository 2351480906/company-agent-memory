import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { parseWorkbenchHostConfig, resolveWorkbenchWebOrigin } from '../../src/agent/workbench-host.js';

const valid = {
  root: join(tmpdir(), 'workbench-memory'),
  auth: { principal_id: 'operator-1', actor_type: 'human', authorized_company_ids: ['company-1'], capabilities: ['read'] },
  managed_companies: [{ company_id: 'company-1', company_name: '测试企业', aliases: [] }],
};

describe('trusted workbench host config', () => {
  it('builds an exact loopback Origin from a valid web port', () => {
    expect(resolveWorkbenchWebOrigin('5175')).toBe('http://127.0.0.1:5175');
    expect(resolveWorkbenchWebOrigin(undefined)).toBe('http://127.0.0.1:5173');
    expect(() => resolveWorkbenchWebOrigin('70000')).toThrow();
  });

  it('defaults model outbound off and derives the permitted company list from trusted config', () => {
    expect(parseWorkbenchHostConfig(valid)).toMatchObject({ allow_model_outbound: false, auth: valid.auth, managed_companies: valid.managed_companies });
  });

  it('rejects request-shaped secrets and malformed trust configuration', () => {
    expect(() => parseWorkbenchHostConfig({ ...valid, allow_model_outbound: 'true' })).toThrow();
    expect(() => parseWorkbenchHostConfig({ ...valid, auth: { ...valid.auth, authorized_company_ids: ['other-company'] } })).toThrow();
    expect(() => parseWorkbenchHostConfig({ ...valid, unknown: 'untrusted' })).toThrow();
  });
});
