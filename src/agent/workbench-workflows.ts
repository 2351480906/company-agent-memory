import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import type { AgentRuntime } from './runtime.js';
import type { WorkbenchHostConfig } from './workbench-host.js';
import type { WorkbenchHttpHandlerRequest, WorkbenchHttpHandlerResponse } from './http-server.js';

type RuntimeRoutes = {
  ask: (request: Parameters<AgentRuntime['ask']>[0]) => Promise<unknown>;
  getCompanyProfile: (request: Parameters<AgentRuntime['getCompanyProfile']>[0]) => Promise<unknown>;
  generateCompanySynthesis: (request: Parameters<AgentRuntime['generateCompanySynthesis']>[0]) => Promise<unknown>;
  inspectMemory: (request: Parameters<AgentRuntime['inspectMemory']>[0]) => Promise<unknown>;
  resolveSources: (request: Parameters<AgentRuntime['resolveSources']>[0]) => Promise<unknown>;
  listCompanyEvents: (request: Parameters<AgentRuntime['listCompanyEvents']>[0]) => Promise<unknown>;
  listCompanySources: (request: Parameters<AgentRuntime['listCompanySources']>[0]) => Promise<unknown>;
};

const turnSchema = z.object({
  company_ids: z.array(c.idSchema).max(1).default([]),
  text: z.string().trim().min(1).max(20_000),
  conversation_history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4_000) }).strict()).max(8).default([]),
  as_of: c.utcSchema.nullable(),
  read_scope: z.enum(['focused', 'profile', 'history']).default('focused'),
  explicit_conditions: c.buildRetrievalFilterInputSchema.shape.explicit_conditions.default({}),
}).strict();
const companySearchSchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  as_of: c.utcSchema.nullable(),
  read_scope: z.enum(['focused', 'profile', 'history']).default('focused'),
  explicit_conditions: c.buildRetrievalFilterInputSchema.shape.explicit_conditions.default({}),
}).strict();
const synthesisSchema = z.object({ query_text: z.string().trim().min(1).max(20_000), as_of: c.utcSchema.nullable() }).strict();
const sourceResolveSchema = z.object({ source_refs: z.array(c.sourceRefSchema).min(1).max(100), as_of: c.utcSchema.nullable() }).strict();

const requestId = () => `req_${randomUUID().replaceAll('-', '')}`;
const companySubject = (companyId: string) => ({ type: 'company' as const, id: companyId });
const invalid = (): WorkbenchHttpHandlerResponse => ({ status: 400, data: { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: 'Invalid workbench request' } } });
const invalidCompany = (): WorkbenchHttpHandlerResponse => ({ status: 400, data: { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: '请在问题中明确写出一个已授权企业名称。' } } });
const companyContextConflict = (companyName: string): WorkbenchHttpHandlerResponse => ({ status: 400, data: { status: 'INVALID_INPUT', error: { code: 'INVALID_INPUT', message: `当前对话已绑定${companyName}，问题提及了其他或多家企业。请新建对话后再查询。` } } });
const forbidden = (): WorkbenchHttpHandlerResponse => ({ status: 403, data: { status: 'FORBIDDEN', error: { code: 'FORBIDDEN', message: 'Company access denied' } } });

function decodePathSegment(value: string): string | null {
  try { return decodeURIComponent(value); }
  catch { return null; }
}

function findCompaniesInText(text: string, companies: WorkbenchHostConfig['managed_companies']) {
  const normalizedText = text.toLocaleLowerCase();
  return companies.filter((company) => [company.company_name, ...company.aliases]
    .some((label) => label.trim() && normalizedText.includes(label.trim().toLocaleLowerCase())));
}

export function createWorkbenchRouteHandler(runtime: RuntimeRoutes, config: WorkbenchHostConfig) {
  const authorized = new Set(config.auth.authorized_company_ids);
  const managed = new Map(config.managed_companies.map((company) => [company.company_id, company]));

  return async (request: WorkbenchHttpHandlerRequest): Promise<WorkbenchHttpHandlerResponse> => {
    if (request.signal.aborted) return { status: 499, data: { status: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'Request cancelled' } } };
    if (request.method === 'GET' && request.pathname === '/api/companies') {
      if (!config.auth.capabilities.includes('read')) return forbidden();
      return { status: 200, data: config.managed_companies.filter((company) => authorized.has(company.company_id)) };
    }
    if (request.method === 'POST' && request.pathname === '/api/agent/turn') {
      const parsed = turnSchema.safeParse(request.body);
      if (!parsed.success) return invalid();
      const contextCompanyId = parsed.data.company_ids[0];
      const matches = findCompaniesInText(parsed.data.text, config.managed_companies);
      let companyId: string;
      if (contextCompanyId) {
        companyId = contextCompanyId;
        if (!authorized.has(companyId) || !managed.has(companyId)) return forbidden();
        if (matches.some((match) => match.company_id !== companyId)) return companyContextConflict(managed.get(companyId)!.company_name);
      } else {
        if (matches.length !== 1) return invalidCompany();
        companyId = matches[0]!.company_id;
      }
      if (!authorized.has(companyId) || !managed.has(companyId)) return forbidden();
      const results = [];
      if (!request.signal.aborted) results.push(await runtime.ask({
        request_id: requestId(),
        subject: companySubject(companyId),
        query_text: parsed.data.text,
        conversation_history: parsed.data.conversation_history,
        explicit_conditions: parsed.data.explicit_conditions,
        as_of: parsed.data.as_of,
        read_scope: parsed.data.read_scope,
      }));
      if (request.signal.aborted) return { status: 499, data: { status: 'ERROR', error: { code: 'INTERNAL_ERROR', message: 'Request cancelled' } } };
      return { status: 200, data: { results } };
    }
    const companyPath = request.pathname.match(/^\/api\/companies\/([^/]+)\/(profile|synthesis|search|events|sources|memories\/([^/]+)|sources\/resolve)$/);
    if (!companyPath) return { status: 404, data: { error: { code: 'NOT_FOUND', message: 'Workbench route not found' } } };
    const companyId = decodePathSegment(companyPath[1]!);
    if (companyId === null) return invalid();
    if (!c.idSchema.safeParse(companyId).success || !authorized.has(companyId) || !managed.has(companyId)) {
      return forbidden();
    }
    const subject = companySubject(companyId);
    const request_id = requestId();
    if (request.method === 'GET' && (companyPath[2] === 'events' || companyPath[2] === 'sources')) {
      const asOfValues = new URLSearchParams(request.search).getAll('as_of');
      if (asOfValues.length > 1) return invalid();
      const asOf = asOfValues[0] ?? null;
      const parsedAsOf = c.utcSchema.nullable().safeParse(asOf);
      if (!parsedAsOf.success) return invalid();
      const readRequest = { request_id, subject, as_of: parsedAsOf.data };
      return { status: 200, data: companyPath[2] === 'events'
        ? await runtime.listCompanyEvents(readRequest)
        : await runtime.listCompanySources(readRequest) };
    }
    if (request.method === 'GET' && companyPath[2] === 'profile') {
      const asOfValues = new URLSearchParams(request.search).getAll('as_of');
      if (asOfValues.length > 1) return invalid();
      const asOf = asOfValues[0] ?? null;
      const parsedAsOf = c.utcSchema.nullable().safeParse(asOf);
      if (!parsedAsOf.success) return invalid();
      return { status: 200, data: await runtime.getCompanyProfile({ request_id, subject, as_of: parsedAsOf.data }) };
    }
    if (request.method === 'POST' && companyPath[2] === 'synthesis') {
      const parsed = synthesisSchema.safeParse(request.body);
      if (!parsed.success) return invalid();
      return { status: 200, data: await runtime.generateCompanySynthesis({ request_id, subject, ...parsed.data }) };
    }
    if (request.method === 'POST' && companyPath[2] === 'search') {
      const parsed = companySearchSchema.safeParse(request.body);
      if (!parsed.success) return invalid();
      return { status: 200, data: await runtime.ask({ request_id, subject, query_text: parsed.data.text, explicit_conditions: parsed.data.explicit_conditions, as_of: parsed.data.as_of, read_scope: parsed.data.read_scope }) };
    }
    if (request.method === 'GET' && companyPath[2]!.startsWith('memories/')) {
      const memoryId = decodePathSegment(companyPath[3]!);
      if (memoryId === null) return invalid();
      const params = new URLSearchParams(request.search);
      const versionValues = params.getAll('version');
      const asOfValues = params.getAll('as_of');
      if (versionValues.length > 1 || asOfValues.length > 1) return invalid();
      const versionRaw = versionValues[0] ?? null;
      const version = versionRaw === null ? undefined : Number(versionRaw);
      const asOf = asOfValues[0] ?? null;
      if ((version !== undefined && (!Number.isInteger(version) || version <= 0)) || (asOf !== null && !c.utcSchema.safeParse(asOf).success)) return invalid();
      const result = await runtime.inspectMemory({ request_id, subject, memory_id: memoryId, ...(version ? { version } : {}), ...(asOf !== null ? { as_of: asOf } : {}) });
      return { status: 200, data: result };
    }
    if (request.method === 'POST' && companyPath[2] === 'sources/resolve') {
      const parsed = sourceResolveSchema.safeParse(request.body);
      if (!parsed.success) return invalid();
      return { status: 200, data: await runtime.resolveSources({ request_id, subject, ...parsed.data }) };
    }
    return { status: 404, data: { error: { code: 'NOT_FOUND', message: 'Workbench route not found' } } };
  };
}
