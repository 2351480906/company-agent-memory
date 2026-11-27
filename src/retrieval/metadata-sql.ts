import type { SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import * as c from '../domain/contracts.js';

/** Internal adapter schema; not a new public MemoryStorage port. */
export const selectionInputSchema=z.object({request_id:c.idSchema,subject:c.subjectSchema,auth:c.authContextSchema,filter:c.retrievalFilterSchema}).strict().refine(v=>v.subject.id===v.filter.company_id,'Filter/subject mismatch');
export const selectionResultSchema=c.resultSchema(z.object({snapshots:z.array(c.historicalSnapshotSchema)}).strict()).refine(v=>v.status!=='PARTIAL','Selection is atomic');
export type SelectionInput=z.infer<typeof selectionInputSchema>;
export type SelectionResult=z.infer<typeof selectionResultSchema>;

/** No user-controlled identifiers or operators enter SQL; values are bound. */
export function compileMetadataSelection(raw:c.RetrievalFilter):{sql:string;params:SQLInputValue[]} {
 const filter=c.retrievalFilterSchema.parse(raw), historical=filter.as_of!==null;
 const params:SQLInputValue[]=[filter.company_id];
 const clauses=['company_id=?'];
 const field=(key:string)=>historical?`json_extract(snapshot_json,'$.metadata.${key}')`:key;
 const columns={memory_ids:'memory_id',memory_categories:'memory_category',memory_types:'memory_type',topic_keys:'topic_key',subject_keys:'subject_key',lifecycle_status:'lifecycle_status',verification_status:'verification_status',tracking_status:'tracking_status',risk_status:'risk_status'} as const;
 const f=filter.conditional_filters;
 for(const [key,column] of Object.entries(columns)) {
  const values=f[key as keyof typeof columns];
  if(values){clauses.push(`${field(column)} IN (${values.map(()=>'?').join(',')})`);params.push(...values);}
 }
 if(f.report_periods){
  const expression=historical?"json_extract(snapshot_json,'$.metadata.report_periods')":'report_periods_json';
  clauses.push(`EXISTS(SELECT 1 FROM json_each(${expression}) WHERE value IN (${f.report_periods.map(()=>'?').join(',')}))`);params.push(...f.report_periods);
 }
 const event=field('event_time');
 const start=`CASE length(${event}) WHEN 4 THEN ${event}||'-01-01' WHEN 7 THEN ${event}||'-01' ELSE ${event} END`;
 const end=`date(${start},CASE length(${event}) WHEN 4 THEN '+1 year' WHEN 7 THEN '+1 month' ELSE '+1 day' END)`;
 if(f.event_from){clauses.push(`${end}>?`);params.push(new Date(c.businessTimeBounds(f.event_from).start).toISOString().slice(0,10));}
 if(f.event_to){clauses.push(`${start}<?`);params.push(new Date(c.businessTimeBounds(f.event_to).end).toISOString().slice(0,10));}
 if(!historical)return {sql:`SELECT memory_id,version FROM memories WHERE ${clauses.join(' AND ')} ORDER BY memory_id`,params};
 // Snapshot selection precedes ALL metadata constraints, including lifecycle.
 params.unshift(filter.company_id,filter.as_of!);
 return {sql:`WITH ranked AS (SELECT e.*,ROW_NUMBER() OVER(PARTITION BY memory_id ORDER BY changed_at DESC,to_version DESC) AS rn FROM memory_events e WHERE company_id=? AND changed_at<=?) SELECT memory_id,to_version AS version FROM ranked WHERE rn=1 AND ${clauses.join(' AND ')} ORDER BY memory_id`,params};
}
