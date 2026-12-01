import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from '../../src/agent/cli.js';
import { PiDeepSeekChatProvider } from '../../src/providers/pi-deepseek-chat.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const originalConfig = process.env.COMPANY_AGENT_HOST_CONFIG;
const originalKey = process.env.DEEPSEEK_API_KEY;
afterEach(() => {
  if (originalConfig === undefined) delete process.env.COMPANY_AGENT_HOST_CONFIG; else process.env.COMPANY_AGENT_HOST_CONFIG = originalConfig;
  if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = originalKey;
  vi.restoreAllMocks();
});

it('checks trusted CLI authorization before inbox bytes and runs valid import and read-only query', async () => {
  const directory = await temporaryDirectory('agent-cli-');
  const root = join(directory, 'data');
  const configPath = join(directory, 'host.json');
  const config = { root, auth: { principal_id: 'cli_operator', actor_type: 'human', authorized_company_ids: ['cmp_cli'], capabilities: ['read', 'write'] }, allow_model_outbound: true, managed_companies: [{ company_id: 'cmp_cli', company_name: '演示企业', aliases: [] }] };
  const saveConfig = async () => writeFile(configPath, JSON.stringify(config));
  await saveConfig();
  process.env.COMPANY_AGENT_HOST_CONFIG = configPath;
  process.env.DEEPSEEK_API_KEY = 'controlled-test-key';
  const output: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true; });
  await main(['init-company', 'cmp_cli']);
  await mkdir(join(root, 'inbox'));
  await writeFile(join(root, 'inbox', 'good.md'), '【synthetic】主营压铸件。');
  let modelCalls = 0;
  vi.spyOn(PiDeepSeekChatProvider.prototype, 'complete').mockImplementation(async request => {
    modelCalls++;
    const prompt = request.messages.at(-1)?.content ?? '';
    const found = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    const ref = found ? { source_type: 'document_chunk', document_id: found[1], chunk_id: found[2] } : null;
    if (prompt.includes('【来源清单（')) return JSON.stringify({ company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营压铸件[S1]。', source_refs: [ref], time_info: null }], financial_characteristics: null, major_event: null, tracking_issue: null, review_record: null });
    if (prompt.includes('候选记忆')) return JSON.stringify({ decision_status: 'decided', action: 'ADD', subtype: null, target_memory_id: null, reason: '正式导入', evidence_refs: [ref], proposed_patch: null, suggested_related_memory_ids: [] });
    return '主营压铸件[C1]。';
  });
  config.auth.authorized_company_ids = ['cmp_other'];
  await saveConfig();
  await expect(main(['ingest', 'cmp_cli', 'missing.md', 'basic_info'])).rejects.toThrow('permissions required before inbox access');
  expect(modelCalls).toBe(0);
  config.auth.authorized_company_ids = ['cmp_cli'];
  await saveConfig();
  await expect(main(['ingest', 'cmp_cli', '../good.md', 'basic_info'])).rejects.toThrow('inbox basename');
  await main(['ingest', 'cmp_cli', 'good.md', 'basic_info']);
  expect(JSON.parse(output.at(-1)!)).toMatchObject({ status: 'partial', candidates: [{ status: 'published_indexes_pending', action: 'ADD', version: 1 }] });
  const db = openStorageDatabase(join(root, 'memory.db'));
  expect(db.prepare('SELECT COUNT(*) AS n FROM memory_events').get()?.n).toBe(1);
  db.close();
  config.auth.capabilities = ['read'];
  await saveConfig();
  await main(['ask', 'cmp_cli', '主营业务']);
  expect(JSON.parse(output.at(-1)!).context_status).toBeUndefined();
  delete process.env.COMPANY_AGENT_HOST_CONFIG;
  await expect(main(['ask', 'cmp_cli', '主营业务'])).rejects.toThrow('COMPANY_AGENT_HOST_CONFIG');
});
