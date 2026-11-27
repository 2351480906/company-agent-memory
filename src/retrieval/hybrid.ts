import {z} from 'zod';
import * as c from '../domain/contracts.js';
import type {EmbeddingProvider} from '../providers/embedding.js';
import {qwenQueryText} from '../providers/qwen-http.js';
import {indexInputHash,normalizeEmbedding} from '../storage/embeddings.js';
import {memoryIndexText} from '../storage/index-text.js';
import type {IndexManager} from '../storage/indexes.js';
import {canonical} from '../storage/source-files.js';
import {exactSearch,reciprocalRankFusion,type RankedRef} from './ranking.js';
import {relevanceTextForFilter} from './filter-builder.js';
import type {SelectionInput} from './metadata-sql.js';

export const recallConfigSchema=z.object({keyword_top_k:z.number().int().positive().max(10000).default(30),vector_top_k:z.number().int().positive().max(10000).default(30),top_k:z.number().int().positive().max(10000).default(10),rrf_k:z.number().positive().default(60)}).strict();
export type RecallConfig=z.input<typeof recallConfigSchema>;
const branchSchema=z.object({state:z.enum(['complete','partial','unavailable']),missing:z.array(c.idSchema),code:c.errorCodeSchema.nullable(),reason:z.string().nullable()}).strict();
type Branch=z.infer<typeof branchSchema>;
export const recallResultSchema=c.resultSchema(z.object({hits:z.array(z.object({snapshot:c.historicalSnapshotSchema,exact:z.boolean(),scores:z.object({bm25:z.number().optional(),cosine:z.number().optional(),rrf:z.number()}).strict()}).strict()),diagnostics:z.object({candidate_count:z.number().int().nonnegative(),keyword:branchSchema,vector:branchSchema}).strict()}).strict());
export type RecallResult=z.infer<typeof recallResultSchema>;
const complete=():Branch=>({state:'complete',missing:[],code:null,reason:null});
const unavailable=(code:Branch['code'],reason:string,missing:string[]=[]):Branch=>({state:'unavailable',missing,code,reason});
const identity=(v:{memory_id:string;version:number})=>JSON.stringify([v.memory_id,v.version]);
const instruction='Given a company research query, retrieve relevant company memory passages that answer the query';

/** Internal recall only. Caller holds Storage authorization/recovery/serial gate. */
export async function hybridRecall(input:SelectionInput,snapshots:readonly c.HistoricalSnapshot[],indexes:IndexManager,provider:EmbeddingProvider|undefined,configuration:RecallConfig):Promise<RecallResult>{
 const request_id=input.request_id,filter=input.filter,config=recallConfigSchema.parse(configuration);
 const error=(code:z.infer<typeof c.errorCodeSchema>,message:string):RecallResult=>({request_id,status:'ERROR',error:{code,message,retryable:false}});
 if(filter.as_of!==null||filter.read_scope==='history')return error('SOURCE_UNAVAILABLE','R2 does not use current indexes for historical recall; R3 required');
 const relevanceText=relevanceTextForFilter(filter);
 if(relevanceText===null)return {request_id,status:'INVALID_INPUT',error:{code:'INVALID_INPUT',message:'Query restrictions do not match the validated filter',retryable:false}};
 let keyword=complete(),vector=complete();let keywords:RankedRef[]=[],vectors:RankedRef[]=[];
 if(snapshots.length){
  if(!relevanceText){
   keyword=unavailable('SOURCE_UNAVAILABLE','Metadata-only query has no keyword ranking; R4 routing required');vector=unavailable('SOURCE_UNAVAILABLE','Metadata-only query has no vector ranking; R4 routing required');
  }else{
   try{
    const found=await indexes.rankCurrentFts(filter.company_id,snapshots,relevanceText);keywords=found.matches;
    if(found.missing.length)keyword={state:found.missing.length===snapshots.length?'unavailable':'partial',missing:found.missing,code:'SOURCE_UNAVAILABLE',reason:'FTS indexes missing, stale or invalid'};
   }catch{keyword=unavailable('INCONSISTENT_STORAGE','FTS read or integrity failure');}
   if(!provider)vector=unavailable('MODEL_UNAVAILABLE','Query embedding Provider not configured');
   else{
    const descriptor=structuredClone(provider.descriptor);
    let query:number[]|undefined;
    try{
     const encoded=await provider.embed([qwenQueryText(relevanceText,instruction)]);
     if(encoded.length!==1||!encoded[0]||canonical(descriptor)!==canonical(provider.descriptor))throw new Error('Provider identity or query count changed');
     query=normalizeEmbedding(encoded[0],descriptor.dimensions);
    }catch{vector=unavailable('MODEL_UNAVAILABLE','Query embedding unavailable or invalid');}
    if(query){
     const values:{memory_id:string;version:number;vector:number[]}[]=[];const failures:string[]=[];
     try{
      for(const snapshot of snapshots){
       const binding={company_id:filter.company_id,memory_id:snapshot.memory_id,version:snapshot.version,content_hash:snapshot.content_hash,input_hash:indexInputHash(memoryIndexText(snapshot.metadata,snapshot.body),'memory-title-topic-body-v1'),descriptor};
       const stored=await indexes.readBoundEmbedding(binding);
       if(stored)values.push({memory_id:snapshot.memory_id,version:snapshot.version,vector:stored});
       else{vector.missing.push(snapshot.memory_id);failures.push(indexes.explainUnavailableEmbedding(binding));}
      }
      vectors=exactSearch(query,values);
      if(vector.missing.length)vector={state:values.length?'partial':'unavailable',missing:vector.missing,code:'SOURCE_UNAVAILABLE',reason:[...new Set(failures)].join(',')};
     }catch{vector=unavailable('INCONSISTENT_STORAGE','Vector read or integrity failure');vectors=[];}
    }
   }
  }
 }
 const exactIds=filter.condition_origins.some(o=>o.field==='memory_ids'&&o.explicit&&o.origin!=='model')?new Set(filter.conditional_filters.memory_ids??[]):new Set<string>();
 const byKey=new Map(snapshots.map(s=>[identity(s),s]));
 const fused=reciprocalRankFusion([keywords.slice(0,config.keyword_top_k),vectors.slice(0,config.vector_top_k)],config.rrf_k);
 const scores=new Map(fused.map(r=>[identity(r),r.score]));
 const keys=new Set([...scores.keys(),...snapshots.filter(s=>exactIds.has(s.memory_id)).map(identity)]);
 const bm25=new Map(keywords.map(r=>[identity(r),r.score])),cosine=new Map(vectors.map(r=>[identity(r),r.score]));
 const softTopics=new Set(filter.soft_filters.topic_keys??[]);
 const hits=[...keys].map(key=>{
  const snapshot=byKey.get(key);if(!snapshot)throw new Error('Ranked identity outside authorized candidate set');
  return {snapshot,exact:exactIds.has(snapshot.memory_id),scores:{rrf:scores.get(key)??0,...(bm25.has(key)?{bm25:bm25.get(key)!}:{}),...(cosine.has(key)?{cosine:cosine.get(key)!}:{})}};
 }).sort((a,b)=>Number(b.exact)-Number(a.exact)||b.scores.rrf-a.scores.rrf||Number(softTopics.has(b.snapshot.metadata.topic_key))-Number(softTopics.has(a.snapshot.metadata.topic_key))||(a.snapshot.memory_id<b.snapshot.memory_id?-1:a.snapshot.memory_id>b.snapshot.memory_id?1:a.snapshot.version-b.snapshot.version));
 const pinned=hits.filter(h=>h.exact),ordinary=hits.filter(h=>!h.exact).slice(0,Math.max(0,config.top_k-pinned.length));
 if(snapshots.length&&keyword.state==='unavailable'&&vector.state==='unavailable'&&!pinned.length)return error(vector.code==='MODEL_UNAVAILABLE'?'MODEL_UNAVAILABLE':'SOURCE_UNAVAILABLE',`Both recall routes unavailable: ${keyword.reason}; ${vector.reason}`);
 const data={hits:[...pinned,...ordinary],diagnostics:{candidate_count:snapshots.length,keyword,vector}};
 if(keyword.state!=='complete'||vector.state!=='complete')return {request_id,status:'PARTIAL',data,error:{code:vector.code??keyword.code??'SOURCE_UNAVAILABLE',message:'Recall incomplete; not evidence of absence',retryable:false}};
 return {request_id,status:'OK',data};
}
