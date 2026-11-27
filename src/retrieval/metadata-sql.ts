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
 // Numeric Julian days avoid SQLite's NULL date() upper bound beyond year 9999.
 const year=`CAST(substr(${event},1,4) AS INTEGER)`;
 const leap=`(${year}%4=0 AND (${year}%100<>0 OR ${year}%400=0))`;
 const month=`CAST(substr(${event},6,2) AS INTEGER)`;
 const days=`CASE length(${event}) WHEN 4 THEN CASE WHEN ${leap} THEN 366 ELSE 365 END WHEN 7 THEN CASE WHEN ${month}=2 THEN CASE WHEN ${leap} THEN 29 ELSE 28 END WHEN ${month} IN (4,6,9,11) THEN 30 ELSE 31 END ELSE 1 END`;
 const numericStart=`julianday(${start})`, end=`(${numericStart}+${days})`;
 const julian=(millis:number)=>millis/86_400_000+2_440_587.5;
 if(f.event_from){clauses.push(`${end}>?`);params.push(julian(c.businessTimeBounds(f.event_from).start));}
 if(f.event_to){clauses.push(`${numericStart}<?`);params.push(julian(c.businessTimeBounds(f.event_to).end));}
 if(!historical)return {sql:`SELECT memory_id,version FROM memories WHERE ${clauses.join(' AND ')} ORDER BY memory_id`,params};
 // Snapshot selection precedes ALL metadata constraints, including lifecycle.
 params.unshift(filter.company_id,filter.as_of!);
 return {sql:`WITH ranked AS (SELECT e.*,ROW_NUMBER() OVER(PARTITION BY memory_id ORDER BY changed_at DESC,to_version DESC) AS rn FROM memory_events e WHERE company_id=? AND changed_at<=?) SELECT memory_id,to_version AS version FROM ranked WHERE rn=1 AND ${clauses.join(' AND ')} ORDER BY memory_id`,params};
}
