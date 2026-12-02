import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import { PiDeepSeekChatProvider } from '../providers/pi-deepseek-chat.js';
import { resolveDataPath } from '../storage/paths.js';
import { openStorageDatabase } from '../storage/database.js';
import { createEmbeddingProvider } from './embedding-config.js';
import { AgentRuntime } from './runtime.js';

const hostConfigSchema = z.object({
  root: z.string().min(1),
  auth: c.authContextSchema,
  allow_model_outbound: z.boolean(),
  deepseek_model: z.string().optional(),
  embedding_provider: z.enum(['qwen', 'dashscope']).optional(),
  qwen: z.object({ endpoint: z.string(), revision: z.string(), runtime: z.string(), dimensions: z.number().int().positive() }).strict().optional(),
  managed_companies: z.array(
    z.object({ company_id: c.idSchema, company_name: z.string().min(1), aliases: z.array(z.string().min(1)) }).strict(),
  ).superRefine((items, ctx) => {
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      if (seen.has(item.company_id)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'company_id'],
          message: `Duplicate managed_companies entry for company_id: ${item.company_id}`,
        });
      }
      seen.add(item.company_id);
    }
  }).optional(),
}).strict();

function parseProfileArgs(rest: string[]): { as_of: string | null } {
  if (rest.length === 0) return { as_of: null };
  const rawAsOf = rest.length === 1 ? rest[0] : rest.length === 2 && rest[0] === '--as-of' ? rest[1] : null;
  if (!rawAsOf || !c.utcSchema.safeParse(rawAsOf).success) {
    throw new Error('profile accepts only an optional valid UTC as_of timestamp');
  }
  return { as_of: rawAsOf };
}

function parseSynthesisArgs(rest: string[]): { query_text: string; as_of: string | null } {
  if (rest.length === 0) throw new Error('synthesis requires a query and optional UTC as_of timestamp');
  if (rest[0] === '--as-of') {
    if (rest.length !== 3 || !c.utcSchema.safeParse(rest[1]).success) {
      throw new Error('synthesis --as-of requires a valid UTC timestamp and query');
    }
    const query_text = rest[2]!.trim();
    if (!query_text) throw new Error('synthesis requires a non-empty query');
    return { query_text, as_of: rest[1]! };
  }
  if (rest.length > 2) throw new Error('synthesis accepts <query> and optional [as_of] only');
  const query_text = rest[0]!.trim();
  if (!query_text) throw new Error('synthesis requires a non-empty query');
  if (rest.length === 1) return { query_text, as_of: null };
  if (!c.utcSchema.safeParse(rest[1]).success) {
    throw new Error('synthesis requires a valid UTC as_of timestamp');
  }
  return { query_text, as_of: rest[1]! };
}

/** CLI arguments never supply AuthContext. The operator provisions this file outside the source tree. */
export async function main(args: string[]): Promise<void> {
  const configPath = process.env.COMPANY_AGENT_HOST_CONFIG;
  if (!configPath || !isAbsolute(configPath)) throw new Error('Trusted absolute COMPANY_AGENT_HOST_CONFIG is required');
  const config = hostConfigSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')));
  const [command, companyId, ...rest] = args;
  if (!command || !companyId || !c.idSchema.safeParse(companyId).success) throw new Error('Command and valid company ID required');
  if (command === 'ingest') {
    const [filename, document_type, report_period] = rest;
    if (!config.auth.authorized_company_ids.includes(companyId) || !config.auth.capabilities.includes('read') || !config.auth.capabilities.includes('write')) throw new Error('Trusted company read and write permissions required before inbox access');
    if (!filename || filename !== basename(filename) || !/^[A-Za-z0-9._-]+$/.test(filename) || rest.length < 2 || rest.length > 3 || !c.ingestDocumentInputSchema.shape.metadata.safeParse({ document_type, published_at: null, report_period: report_period ?? null }).success) throw new Error('ingest requires an inbox basename and valid document metadata');
  }
  let profileArgs: { as_of: string | null } | undefined;
  let synthesisArgs: { query_text: string; as_of: string | null } | undefined;
  if (command === 'profile' || command === 'synthesis') {
    if (!config.auth.authorized_company_ids.includes(companyId) || !config.auth.capabilities.includes('read')) {
      throw new Error(`Trusted company read permission required before ${command}`);
    }
    if (command === 'profile') profileArgs = parseProfileArgs(rest);
    else synthesisArgs = parseSynthesisArgs(rest);
  }
  if (command === 'init-company') {
    const company = config.managed_companies?.find(item => item.company_id === companyId);
    if (!company || rest.length) throw new Error('Company must be provisioned in trusted host configuration');
    await mkdir(config.root, { recursive: true });
    const db = openStorageDatabase(join(config.root, 'memory.db'));
    try {
      db.prepare('INSERT INTO companies(company_id,company_name,aliases_json,created_at,updated_at) VALUES(?,?,?,?,?)').run(company.company_id, company.company_name, JSON.stringify(company.aliases), new Date().toISOString(), new Date().toISOString());
    } finally { db.close(); }
    process.stdout.write(`${JSON.stringify({ status: 'OK', company_id: companyId })}\n`);
    return;
  }
  const key = process.env.DEEPSEEK_API_KEY;
  const chatProvider = config.allow_model_outbound && key ? new PiDeepSeekChatProvider({ apiKey: key, ...(config.deepseek_model ? { model: config.deepseek_model } : {}) }) : null;
  const embeddingProvider = createEmbeddingProvider({
    allow_model_outbound: config.allow_model_outbound,
    ...(config.embedding_provider ? { embedding_provider: config.embedding_provider } : {}),
    ...(config.qwen ? { qwen: config.qwen } : {}),
  });
  const companyNames = config.managed_companies
    ? Object.fromEntries(config.managed_companies.map(item => [item.company_id, item.company_name]))
    : undefined;
  const runtime = await AgentRuntime.open({
    root: config.root,
    auth: config.auth,
    allowModelOutbound: config.allow_model_outbound,
    chatProvider,
    ...(embeddingProvider ? { embeddingProvider } : {}),
    ...(companyNames ? { companyNames } : {}),
  });
  try {
    const subject = { type: 'company' as const, id: companyId };
    const request_id = `req_${randomUUID().replaceAll('-', '')}`;
    const source_operation_id = `op_${randomUUID().replaceAll('-', '')}`;
    let output: unknown;
    if (command === 'ingest') {
      const [filename, document_type, report_period] = rest;
      const path = await resolveDataPath(config.root, `inbox/${filename!}`);
      const content = await readFile(path);
      output = await runtime.ingestDocument({ request_id, subject, source_operation_id, file: { filename: filename!, content, sha256: createHash('sha256').update(content).digest('hex') }, metadata: { document_type: document_type as c.IngestDocumentInput['metadata']['document_type'], published_at: null, report_period: report_period ?? null } });
    } else if (command === 'append-context') {
      const [session_id, message_id, ...bodyParts] = rest;
      if (!session_id || !message_id || !bodyParts.length) throw new Error('append-context requires session ID, message ID and user text');
      output = await runtime.appendContext({ request_id, subject, source_operation_id, session_id, source_type: 'research_record', messages: [{ message_id, role: 'user', body: bodyParts.join(' '), occurred_at: new Date().toISOString(), source_refs: [] }] });
    } else if (command === 'ask') {
      const historical = rest[0] === '--as-of';
      const as_of = historical ? rest[1] : null;
      if (historical && !c.utcSchema.safeParse(as_of).success) throw new Error('ask requires a valid UTC as_of timestamp');
      const query_text = rest.slice(historical ? 2 : 0).join(' ').trim();
      if (!query_text) throw new Error('ask requires a research question');
      const request = { request_id, subject, query_text, explicit_conditions: {}, as_of: as_of ?? null, read_scope: historical ? 'history' as const : 'focused' as const };
      output = config.auth.capabilities.includes('write')
        ? await runtime.researchSession({ ...request, source_operation_id, session_id: `session_${randomUUID().replaceAll('-', '')}`, user_message_id: `msg_${randomUUID().replaceAll('-', '')}`, assistant_message_id: `msg_${randomUUID().replaceAll('-', '')}`, occurred_at: new Date().toISOString() })
        : await runtime.ask(request);
    } else if (command === 'inspect-memory') {
      if (rest.length !== 1) throw new Error('inspect-memory requires a Memory ID');
      output = await runtime.inspectMemory({ request_id, subject, memory_id: rest[0]! });
    } else if (command === 'resolve-source') {
      const [kind, sourceId, messageId] = rest;
      const ref = kind === 'document_chunk' ? { type: 'document_chunk' as const, document_id: sourceId, chunk_id: messageId } : kind === 'context_message' ? { type: 'context_message' as const, context_id: sourceId, message_id: messageId } : null;
      if (!ref || !c.sourceRefSchema.safeParse(ref).success) throw new Error('resolve-source requires a valid typed SourceRef');
      output = await runtime.resolveSources({ request_id, subject, source_refs: [ref as c.SourceRef], as_of: null });
    } else if (command === 'rebuild-indexes') {
      const scope = rest[0];
      if (scope !== 'fts' && scope !== 'embeddings' && scope !== 'all') throw new Error('rebuild-indexes requires fts, embeddings or all');
      output = await runtime.rebuildIndexes({ request_id, subject, scope });
    } else if (command === 'profile') {
      output = await runtime.getCompanyProfile({ request_id, subject, as_of: profileArgs!.as_of });
    } else if (command === 'synthesis') {
      output = await runtime.generateCompanySynthesis({ request_id, subject, query_text: synthesisArgs!.query_text, as_of: synthesisArgs!.as_of });
    } else throw new Error('Unknown Agent command');
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } finally { runtime.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch(() => { process.stderr.write('Agent command failed; check trusted configuration and input\n'); process.exitCode = 1; });
}
