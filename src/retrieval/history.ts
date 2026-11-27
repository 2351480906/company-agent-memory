import {z} from 'zod';
import * as c from '../domain/contracts.js';
import {memoryIndexText,tokenize} from '../storage/index-text.js';
import {relevanceTextForFilter} from './filter-builder.js';
import {recallConfigSchema,type RecallConfig} from './hybrid.js';
import type {SelectionInput} from './metadata-sql.js';
import {reciprocalRankFusion,type RankedRef} from './ranking.js';

const sourceSchema=z.object({marker:z.string().regex(/^\[S[1-9]\d*\]$/),resolution:c.sourceResolutionSchema}).strict();
const hitSchema=z.object({snapshot:c.historicalSnapshotSchema,exact:z.boolean(),scores:z.object({term_frequency:z.number().int().positive().optional(),rrf:z.number().nonnegative()}).strict(),sources:z.array(sourceSchema)}).strict();
export const historicalRecallResultSchema=c.resultSchema(z.object({hits:z.array(hitSchema),diagnostics:z.object({candidate_count:z.number().int().nonnegative(),lexical:z.object({state:z.enum(['complete','unavailable']),reason:z.string().nullable()}).strict(),vector:z.object({state:z.literal('unavailable'),reason:z.string()}).strict(),source_unavailable_count:z.number().int().nonnegative()}).strict()}).strict());
export type HistoricalRecallResult=z.infer<typeof historicalRecallResultSchema>;
type Resolution=z.infer<typeof c.sourceResolutionSchema>;
const identity=(value:{memory_id:string;version:number})=>JSON.stringify([value.memory_id,value.version]);

/** Only verified historical snapshots enter this function; no current index or model is used. */
export async function historicalRecall(input:SelectionInput,snapshots:readonly c.HistoricalSnapshot[],dictionary:readonly string[],configuration:RecallConfig,readSource:(ref:c.SourceRef,asOf:string)=>Promise<Resolution>):Promise<HistoricalRecallResult>{
 const request_id=input.request_id,filter=input.filter,config=recallConfigSchema.parse(configuration);
 const failure=(status:'ERROR'|'INVALID_INPUT',code:'SOURCE_UNAVAILABLE'|'INVALID_INPUT',message:string):HistoricalRecallResult=>({request_id,status,error:{code,message,retryable:false}});
 if(filter.as_of===null)return failure('INVALID_INPUT','INVALID_INPUT','Historical recall requires an as_of cutoff');
 const relevance=relevanceTextForFilter(filter);
 if(relevance===null)return failure('INVALID_INPUT','INVALID_INPUT','Query restrictions do not match the validated filter');
 const terms=[...new Set(tokenize(relevance,dictionary))];
 const ranked:RankedRef[]=terms.length?snapshots.flatMap(snapshot=>{
  const frequencies=new Map<string,number>();
  for(const token of tokenize(memoryIndexText(snapshot.metadata,snapshot.body),dictionary))frequencies.set(token,(frequencies.get(token)??0)+1);
  if(!terms.every(term=>frequencies.has(term)))return [];
  return [{memory_id:snapshot.memory_id,version:snapshot.version,score:terms.reduce((sum,term)=>sum+frequencies.get(term)!,0)}];
 }).sort((a,b)=>b.score-a.score||(a.memory_id<b.memory_id?-1:a.memory_id>b.memory_id?1:a.version-b.version)):[];
 const exactIds=filter.condition_origins.some(origin=>origin.field==='memory_ids'&&origin.explicit&&origin.origin!=='model')?new Set(filter.conditional_filters.memory_ids??[]):new Set<string>();
 const fused=reciprocalRankFusion([ranked.slice(0,config.keyword_top_k)],config.rrf_k);
 const rrf=new Map(fused.map(value=>[identity(value),value.score])),frequency=new Map(ranked.map(value=>[identity(value),value.score]));
 const eligible=new Set([...rrf.keys(),...snapshots.filter(snapshot=>exactIds.has(snapshot.memory_id)).map(identity)]);
 const softTopics=new Set(filter.soft_filters.topic_keys??[]);
 const hits=snapshots.filter(snapshot=>eligible.has(identity(snapshot))).map(snapshot=>({snapshot,exact:exactIds.has(snapshot.memory_id),scores:{rrf:rrf.get(identity(snapshot))??0,...(frequency.has(identity(snapshot))?{term_frequency:frequency.get(identity(snapshot))!}:{})}}))
  .sort((a,b)=>Number(b.exact)-Number(a.exact)||b.scores.rrf-a.scores.rrf||Number(softTopics.has(b.snapshot.metadata.topic_key))-Number(softTopics.has(a.snapshot.metadata.topic_key))||(a.snapshot.memory_id<b.snapshot.memory_id?-1:a.snapshot.memory_id>b.snapshot.memory_id?1:a.snapshot.version-b.snapshot.version));
 const pinned=hits.filter(hit=>hit.exact),ordinary=hits.filter(hit=>!hit.exact).slice(0,Math.max(0,config.top_k-pinned.length));
 if(snapshots.length&&!terms.length&&!pinned.length)return failure('ERROR','SOURCE_UNAVAILABLE','Metadata-only historical query requires R4 result routing');
 let unavailable=0;
 const resolved=[];
 for(const hit of [...pinned,...ordinary]){
  const sources=[];
  for(const [index,ref] of hit.snapshot.metadata.source_refs.entries()){
   const resolution=await readSource(ref,filter.as_of);
   if(resolution.status!=='FOUND')unavailable++;
   sources.push({marker:`[S${index+1}]`,resolution});
  }
  resolved.push({...hit,sources});
 }
 const data={hits:resolved,diagnostics:{candidate_count:snapshots.length,lexical:{state:terms.length?'complete' as const:'unavailable' as const,reason:terms.length?null:'No semantic text; exact IDs only'},vector:{state:'unavailable' as const,reason:'Historical embeddings are not stored; current vectors are excluded'},source_unavailable_count:unavailable}};
 if(unavailable||!terms.length&&pinned.length)return {request_id,status:'PARTIAL',data,error:{code:'SOURCE_UNAVAILABLE',message:unavailable?'Historical source evidence incomplete':'Historical semantic ranking unavailable; exact IDs retained',retryable:false}};
 return {request_id,status:'OK',data};
}
