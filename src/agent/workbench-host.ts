import { isAbsolute } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import { PiDeepSeekChatProvider } from '../providers/pi-deepseek-chat.js';
import { createEmbeddingProvider } from './embedding-config.js';
import { AgentRuntime } from './runtime.js';
import { createWorkbenchHttpServer } from './http-server.js';
import { createWorkbenchRouteHandler } from './workbench-workflows.js';

const managedCompanySchema = z.object({
  company_id: c.idSchema,
  company_name: z.string().trim().min(1),
  aliases: z.array(z.string().trim().min(1)).default([]),
}).strict();

const workbenchHostConfigSchema = z.object({
  root: z.string().min(1).refine(isAbsolute, 'Storage root must be absolute'),
  auth: c.authContextSchema,
  allow_model_outbound: z.boolean().default(false),
  deepseek_model: z.string().trim().min(1).optional(),
  embedding_provider: z.enum(['qwen', 'dashscope']).optional(),
  qwen: z.object({ endpoint: z.string(), revision: z.string(), runtime: z.string(), dimensions: z.number().int().positive() }).strict().optional(),
  managed_companies: z.array(managedCompanySchema).default([]),
}).strict().superRefine((config, ctx) => {
  const seen = new Set<string>();
  for (const [index, company] of config.managed_companies.entries()) {
    if (seen.has(company.company_id)) ctx.addIssue({ code: 'custom', path: ['managed_companies', index, 'company_id'], message: 'Duplicate company ID' });
    seen.add(company.company_id);
    if (!config.auth.authorized_company_ids.includes(company.company_id)) {
      ctx.addIssue({ code: 'custom', path: ['managed_companies', index, 'company_id'], message: 'Company is not authorized by host AuthContext' });
    }
  }
});

export type WorkbenchHostConfig = z.infer<typeof workbenchHostConfigSchema>;

export function parseWorkbenchHostConfig(value: unknown): WorkbenchHostConfig {
  return workbenchHostConfigSchema.parse(value);
}

export function formatWorkbenchStartupFailure(error: unknown, secrets: readonly (string | undefined)[] = []): string {
  if (error instanceof z.ZodError) {
    const issues = error.issues.map(issue => {
      const path = issue.path.join('.') || 'config';
      return issue.code === 'unrecognized_keys'
        ? `${path}:unknown_keys(${issue.keys.join(',')})`
        : `${path}:${issue.code}`;
    });
    return `ZodError: Invalid workbench host configuration (${issues.join(', ')})`;
  }
  const name = error instanceof Error ? error.name : 'Error';
  let message = error instanceof Error ? error.message : 'Unknown startup failure';
  for (const secret of secrets) if (secret) message = message.replaceAll(secret, '[REDACTED]');
  message = message.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
  return `${name}: ${message}`;
}

export interface WorkbenchHost {
  origin: string;
  close(): Promise<void>;
}

export async function startWorkbenchHost(configPath: string, options: { port?: number; allowedOrigin?: string } = {}): Promise<WorkbenchHost> {
  if (!isAbsolute(configPath)) throw new Error('Trusted absolute host config path is required');
  const config = parseWorkbenchHostConfig(JSON.parse(await readFile(configPath, 'utf8')));
  const apiKey = process.env.DEEPSEEK_API_KEY;
  const chatProvider = config.allow_model_outbound && apiKey
    ? new PiDeepSeekChatProvider({ apiKey, ...(config.deepseek_model ? { model: config.deepseek_model } : {}) })
    : null;
  const embeddingProvider = createEmbeddingProvider({
    allow_model_outbound: config.allow_model_outbound,
    ...(config.embedding_provider ? { embedding_provider: config.embedding_provider } : {}),
    ...(config.qwen ? { qwen: config.qwen } : {}),
  });
  const companyNames = Object.fromEntries(config.managed_companies.map((company) => [company.company_id, company.company_name]));
  const runtime = await AgentRuntime.open({
    root: config.root,
    auth: config.auth,
    allowModelOutbound: config.allow_model_outbound,
    chatProvider,
    ...(embeddingProvider ? { embeddingProvider } : {}),
    companyNames,
  });
  try {
    const http = await createWorkbenchHttpServer({
      allowedOrigin: options.allowedOrigin ?? 'http://127.0.0.1:5173',
      maxBodyBytes: 1_048_576,
      port: options.port ?? 4318,
      handler: createWorkbenchRouteHandler(runtime, config),
    });
    return {
      origin: http.origin,
      close: async () => { await http.close(); runtime.close(); },
    };
  } catch (error) {
    runtime.close();
    throw error;
  }
}

export async function main(): Promise<void> {
  const configPath = process.env.COMPANY_AGENT_HOST_CONFIG;
  if (!configPath || !isAbsolute(configPath)) throw new Error('Trusted absolute COMPANY_AGENT_HOST_CONFIG is required');
  const port = process.env.WORKBENCH_API_PORT ? Number(process.env.WORKBENCH_API_PORT) : 4318;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid WORKBENCH_API_PORT');
  const host = await startWorkbenchHost(configPath, { port });
  process.stdout.write(`Local workbench API listening at ${host.origin}\n`);
  const close = () => { void host.close().finally(() => { process.exitCode = 0; }); };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (process.argv[1] && isAbsolute(process.argv[1]) && process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const details = formatWorkbenchStartupFailure(error, [process.env.DEEPSEEK_API_KEY, process.env.QWEN_EMBEDDING_API_KEY]);
    process.stderr.write(`Workbench host failed: ${details}\n`);
    process.exitCode = 1;
  });
}
