import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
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

it('runs governed CLI profile and synthesis commands with pre-authorization, outbound denial and zero formal writes', async () => {
  const directory = await temporaryDirectory('agent-cli-profile-');
  const root = join(directory, 'data');
  const configPath = join(directory, 'host.json');
  const config = {
    root,
    auth: {
      principal_id: 'cli_analyst',
      actor_type: 'human' as const,
      authorized_company_ids: ['cmp_cli'],
      capabilities: ['read' as const, 'write' as const],
    },
    allow_model_outbound: true,
    managed_companies: [{ company_id: 'cmp_cli', company_name: '演示精密（CLI）', aliases: [] }],
  };
  const saveConfig = async () => writeFile(configPath, JSON.stringify(config));
  await saveConfig();
  process.env.COMPANY_AGENT_HOST_CONFIG = configPath;
  process.env.DEEPSEEK_API_KEY = 'controlled-test-key';
  const output: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });

  await main(['init-company', 'cmp_cli']);
  await mkdir(join(root, 'inbox'));
  await writeFile(join(root, 'inbox', 'seed.md'), '【synthetic】主营精密压铸件。');

  let modelCalls = 0;
  let seededMemoryId = '';
  vi.spyOn(PiDeepSeekChatProvider.prototype, 'complete').mockImplementation(async (request) => {
    modelCalls++;
    const prompt = request.messages.at(-1)?.content ?? '';
    const found = /document_id: ([A-Za-z0-9_-]+), chunk_id: ([A-Za-z0-9_-]+)/.exec(prompt);
    const ref = found ? { source_type: 'document_chunk', document_id: found[1], chunk_id: found[2] } : null;
    if (prompt.includes('【来源清单（')) {
      return JSON.stringify({
        company_profile: [{ topic_key: 'main_business', title: '主营业务', body_markdown: '主营精密压铸件[S1]。', source_refs: [ref], time_info: null }],
        financial_characteristics: null,
        major_event: null,
        tracking_issue: null,
        review_record: null,
      });
    }
    if (prompt.includes('候选记忆')) {
      return JSON.stringify({
        decision_status: 'decided',
        action: 'ADD',
        subtype: null,
        target_memory_id: null,
        reason: '正式导入',
        evidence_refs: [ref],
        proposed_patch: null,
        suggested_related_memory_ids: [],
      });
    }
    return JSON.stringify({
      as_of_info: { text: '截至当前CLI正式记忆', citation_keys: ['MREF_1'] },
      overall_stance: { text: '【已有事实】公司主营精密压铸件。', citation_keys: ['MREF_1'] },
      cross_dimension_clues: [],
      highlights_and_risks: { highlights: [{ text: '主营业务明确', citation_keys: ['MREF_1'] }], risks_and_concerns: [] },
      information_gaps: [{ text: '尚缺财务数据', citation_keys: [] }],
      follow_up_focus: [{ text: '补充年报财务指标', citation_keys: [] }],
      cited_memory_refs: [
        { memory_id: seededMemoryId, version: 1, memory_category: 'company_profile', topic_key: 'main_business' },
      ],
    });
  });

  await main(['ingest', 'cmp_cli', 'seed.md', 'basic_info']);
  const ingestOut = JSON.parse(output.at(-1)!);
  seededMemoryId = ingestOut.candidates[0].memory_id;
  const callsAfterSeed = modelCalls;

  const captureCliState = async () => {
    const db = openStorageDatabase(join(root, 'memory.db'));
    try {
      const memories = db.prepare('SELECT * FROM memories ORDER BY memory_id').all();
      const events = db.prepare('SELECT * FROM memory_events ORDER BY event_id').all();
      const synthCount = Number(
        (db.prepare("SELECT COUNT(*) AS n FROM memories WHERE memory_category = 'company_synthesis'").get() as { n: number }).n,
      );
      const files: Array<{ path: string; sha256: string }> = [];
      const walk = async (dir: string): Promise<void> => {
        if (!existsSync(dir)) return;
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else if (entry.isFile()) {
            const bytes = await readFile(full);
            files.push({
              path: relative(root, full).replaceAll('\\', '/'),
              sha256: createHash('sha256').update(bytes).digest('hex'),
            });
          }
        }
      };
      await walk(join(root, 'companies'));
      files.sort((a, b) => a.path.localeCompare(b.path));
      return { memories, events, synthCount, files };
    } finally {
      db.close();
    }
  };

  const stateBefore = await captureCliState();
  const publishedAt = (stateBefore.memories[0] as { updated_at: string }).updated_at;

  // Read-only principal + outbound denied: profile works with 0 model calls; synthesis returns FORBIDDEN with 0 model calls
  config.auth.capabilities = ['read'];
  config.allow_model_outbound = false;
  await saveConfig();

  await main(['profile', 'cmp_cli']);
  const profileOut = JSON.parse(output.at(-1)!);
  expect(profileOut.status).toBe('OK');
  expect(profileOut.data.body).toContain('演示精密（CLI）');
  expect(profileOut.data.source_memories).toEqual([{ memory_id: seededMemoryId, version: 1 }]);
  expect(modelCalls).toBe(callsAfterSeed);

  await main(['profile', 'cmp_cli', publishedAt]);
  const histProfileOut = JSON.parse(output.at(-1)!);
  expect(histProfileOut.status).toBe('OK');
  expect(histProfileOut.data.as_of).toBe(publishedAt);
  expect(modelCalls).toBe(callsAfterSeed);

  // T08: --as-of form for profile
  await main(['profile', 'cmp_cli', '--as-of', publishedAt]);
  expect(JSON.parse(output.at(-1)!)).toMatchObject({ status: 'OK', data: { as_of: publishedAt } });
  expect(modelCalls).toBe(callsAfterSeed);

  await main(['synthesis', 'cmp_cli', '请给出综合观察']);
  const deniedSynthOut = JSON.parse(output.at(-1)!);
  expect(deniedSynthOut.status).toBe('FORBIDDEN');
  expect(modelCalls).toBe(callsAfterSeed);

  // Enable outbound for read-only synthesis (positional as_of and --as-of forms)
  config.allow_model_outbound = true;
  await saveConfig();
  await main(['synthesis', 'cmp_cli', '请给出综合观察', publishedAt]);
  const synthOut = JSON.parse(output.at(-1)!);
  expect(synthOut.status).toBe('OK');
  expect(synthOut.data.as_of).toBe(publishedAt);
  expect(synthOut.data.source_memories).toEqual([{ memory_id: seededMemoryId, version: 1 }]);
  expect(modelCalls).toBe(callsAfterSeed + 1);

  // T08: --as-of form for synthesis
  await main(['synthesis', 'cmp_cli', '--as-of', publishedAt, '请给出综合观察']);
  expect(JSON.parse(output.at(-1)!)).toMatchObject({
    status: 'OK',
    data: { as_of: publishedAt, source_memories: [{ memory_id: seededMemoryId, version: 1 }] },
  });
  expect(modelCalls).toBe(callsAfterSeed + 2);

  // Invalid CLI arguments (non-UTC as_of, malformed --as-of, or spoofed extra JSON args) rejected before runtime/model
  await expect(main(['profile', 'cmp_cli', '2025'])).rejects.toThrow('UTC as_of');
  await expect(main(['profile', 'cmp_cli', '--as-of', '2025'])).rejects.toThrow('UTC as_of');
  await expect(main(['synthesis', 'cmp_cli', '综合观察', '2025'])).rejects.toThrow('UTC as_of');
  await expect(main(['synthesis', 'cmp_cli', '--as-of', '2025', '综合观察'])).rejects.toThrow('UTC timestamp');
  await expect(main(['synthesis', 'cmp_cli', '--as-of', publishedAt])).rejects.toThrow('UTC timestamp and query');
  await expect(main(['synthesis', 'cmp_cli', '综合观察', publishedAt, '{"auth":{}}'])).rejects.toThrow('optional [as_of] only');

  // Unauthorized company rejected before runtime/model
  config.auth.authorized_company_ids = ['cmp_other'];
  await saveConfig();
  await expect(main(['profile', 'cmp_cli'])).rejects.toThrow('read permission required before profile');
  await expect(main(['synthesis', 'cmp_cli', '综合观察'])).rejects.toThrow('read permission required before synthesis');
  expect(modelCalls).toBe(callsAfterSeed + 2);

  // T09: Duplicate company_id in managed_companies rejected at host config validation time
  config.auth.authorized_company_ids = ['cmp_cli'];
  config.managed_companies = [
    { company_id: 'cmp_cli', company_name: '企业A', aliases: [] },
    { company_id: 'cmp_cli', company_name: '企业B', aliases: [] },
  ];
  await saveConfig();
  await expect(main(['profile', 'cmp_cli'])).rejects.toThrow('Duplicate managed_companies entry');
  expect(modelCalls).toBe(callsAfterSeed + 2);

  // Missing config rejected
  delete process.env.COMPANY_AGENT_HOST_CONFIG;
  await expect(main(['profile', 'cmp_cli'])).rejects.toThrow('COMPANY_AGENT_HOST_CONFIG');
  await expect(main(['synthesis', 'cmp_cli', '综合观察'])).rejects.toThrow('COMPANY_AGENT_HOST_CONFIG');

  // Strict zero formal writes verified via full SQLite rows + full companies/ file SHA-256 snapshot
  const stateAfter = await captureCliState();
  expect(stateAfter).toEqual(stateBefore);
  expect(stateAfter.synthCount).toBe(0);
});
