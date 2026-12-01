import { z } from 'zod';
import * as c from '../domain/contracts.js';

/** Minimal trusted Agent request for CompanyProfile. Caller never supplies auth, retrieval, providers or paths. */
export const companyProfileRequestSchema = z.object({
  request_id: c.idSchema,
  subject: c.subjectSchema,
  as_of: c.utcSchema.nullable(),
}).strict();
export type CompanyProfileRequest = z.infer<typeof companyProfileRequestSchema>;

/** Minimal trusted Agent request for Category-6 CompanySynthesis. Caller never supplies auth, retrieval, providers or outbound flags. */
export const companySynthesisRequestSchema = z.object({
  request_id: c.idSchema,
  subject: c.subjectSchema,
  query_text: z.string().trim().min(1),
  as_of: c.utcSchema.nullable(),
}).strict();
export type CompanySynthesisRequest = z.infer<typeof companySynthesisRequestSchema>;

/** Safe structured observability record emitted by AgentRuntime (never includes secrets, memory bodies or raw sources). */
export interface AgentProfileObservability {
  operation: 'getCompanyProfile' | 'generateCompanySynthesis';
  request_id: string;
  company_id: string;
  as_of: string | null;
  status: c.CompanyProfileResult['status'] | c.CompanySynthesisResult['status'];
  error_code: z.infer<typeof c.errorCodeSchema> | null;
  principal_id: string;
  actor_type: c.AuthContext['actor_type'];
  model: string | null;
  token_usage: null;
  elapsed_ms: number;
}
