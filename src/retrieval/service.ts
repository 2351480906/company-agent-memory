import {z} from 'zod';
import * as c from '../domain/contracts.js';
import type {MemoryRetrieval} from '../domain/ports.js';
import {canonical} from '../storage/source-files.js';
import type {SourceStorage} from '../storage/source-store.js';
import {topicLabels} from '../storage/index-text.js';
import {RetrievalFilterBuilder,parseRetrievalQueryText,relevanceTextForFilter} from './filter-builder.js';
import type {SelectionInput} from './metadata-sql.js';

type FailureCode=z.infer<typeof c.errorCodeSchema>;
type Data=Extract<c.RetrievalResult,{status:'OK'}>['data'];
type Snapshot=c.HistoricalSnapshot;
const header=z.object({request_id:c.idSchema,subject:c.subjectSchema}).passthrough();
const empty=(count=0):Data=>({hits:[],history:[],evidence:[],diagnostics:{candidate_count:count,fallback_steps:[],warnings:[]}});
const identity=(snapshot:Snapshot)=>`${snapshot.memory_id}:${snapshot.version}:${snapshot.content_hash}`;
const sourceKey=(ref:c.SourceRef)=>canonical(ref);

/** Public Retrieval coordinator. Storage remains the only authority for snapshots and sources. */
export class RetrievalService implements MemoryRetrieval {
 private readonly builder=new RetrievalFilterBuilder();
 constructor(private readonly storage:SourceStorage){}
 buildRetrievalFilter(input:c.BuildRetrievalFilterInput):Promise<c.BuildRetrievalFilterResult>{return this.builder.buildRetrievalFilter(input);}

 private fail(request_id:string,status:'ERROR'|'INVALID_INPUT'|'FORBIDDEN'|'UNSUPPORTED_SUBJECT',code:FailureCode,message:string):c.RetrievalResult{
  return c.retrievalResultSchema.parse({request_id,status,error:{code,message,retryable:false}});
 }
 private finish(request_id:string,data:Data,code:FailureCode|null=null,message='Retrieval incomplete'):c.RetrievalResult{
  if(code)return c.retrievalResultSchema.parse({request_id,status:'PARTIAL',data,error:{code,message,retryable:false}});
  if(!data.hits.length)return c.retrievalResultSchema.parse({request_id,status:'NO_MATCH',data,error:{code:'NO_MATCH',message:'No authorized Memory matched the complete checked scope',retryable:false}});
  return c.retrievalResultSchema.parse({request_id,status:'OK',data});
 }
 private checked<T extends z.ZodType>(raw:unknown,schema:T):{input:z.infer<T>}|{result:c.RetrievalResult}{
  const h=header.safeParse(raw),request_id=h.success?h.data.request_id:'invalid_request';
  if(!h.success)return {result:this.fail(request_id,'INVALID_INPUT','INVALID_INPUT','Invalid request header')};
  if(h.data.subject.type==='user')return {result:this.fail(request_id,'UNSUPPORTED_SUBJECT','UNSUPPORTED_SUBJECT','User Memory is unsupported')};
  const auth=c.authContextSchema.safeParse(h.data.auth);
  if(!auth.success||!auth.data.authorized_company_ids.includes(h.data.subject.id)||!auth.data.capabilities.includes('read'))return {result:this.fail(request_id,'FORBIDDEN','FORBIDDEN','Company read permission required')};
  const parsed=schema.safeParse(raw);
  if(!parsed.success)return {result:this.fail(request_id,'INVALID_INPUT','INVALID_INPUT','Invalid Retrieval input')};
  return {input:parsed.data};
 }
 private internalFailure(result:{status:string;error?:{code:FailureCode;message:string}},request_id:string):c.RetrievalResult{
  const status=result.status;
  if(status==='INVALID_INPUT'||status==='FORBIDDEN'||status==='UNSUPPORTED_SUBJECT')return this.fail(request_id,status,status,result.error?.message??'Storage rejected request');
  return this.fail(request_id,'ERROR',result.error?.code??'INCONSISTENT_STORAGE',result.error?.message??'Storage read failed');
 }
 private selection(input:SelectionInput){return this.storage.selectRetrievalCandidates(input);}
 private hit(snapshot:Snapshot,reasons:string[],scores?:c.MemoryHit['scores']):c.MemoryHit{
  return {metadata:snapshot.metadata,body:snapshot.body,match_reason:reasons,...(scores?{scores}:{})};
 }
 private async sources(input:SelectionInput,snapshots:readonly Snapshot[],data:Data):Promise<{status:'FORBIDDEN'|'ERROR'|'PARTIAL';code:FailureCode;message:string}|null>{
  const seen=new Set<string>();let unavailable=false;
  for(const snapshot of snapshots){
   const refs=snapshot.metadata.source_refs;
   const result=await this.storage.resolveSources({request_id:input.request_id,subject:input.subject,auth:input.auth,source_refs:refs,as_of:input.filter.as_of});
   if(result.status!=='OK'&&result.status!=='PARTIAL'&&result.status!=='NO_MATCH')return result.status==='FORBIDDEN'?{status:'FORBIDDEN',code:'FORBIDDEN',message:'Source outside selected company'}:{status:'ERROR',code:result.status==='ERROR'?result.error.code:'INCONSISTENT_STORAGE',message:'Source authority validation failed'};
   if(result.status==='NO_MATCH'){unavailable=true;data.diagnostics.warnings.push(`Source evidence unavailable for ${snapshot.memory_id}@${snapshot.version}`);continue;}
   if(result.status==='PARTIAL'){unavailable=true;data.diagnostics.warnings.push(`Some source evidence unavailable for ${snapshot.memory_id}@${snapshot.version}`);}
   for(const resolution of result.data.sources)if(resolution.status==='FOUND'){
    const key=sourceKey(resolution.evidence.ref);if(!seen.has(key)){seen.add(key);data.evidence.push(resolution.evidence);}
   }
  }
  return unavailable?{status:'PARTIAL',code:'SOURCE_UNAVAILABLE',message:'Source evidence incomplete'}:null;
 }
 private async stable(input:SelectionInput,previous:readonly Snapshot[]):Promise<boolean>{
  const current=await this.selection(input);
  return current.status==='OK'&&canonical(current.data.snapshots.map(identity))===canonical(previous.map(identity));
 }
 private async history(input:SelectionInput,snapshots:readonly Snapshot[],data:Data):Promise<FailureCode|null>{
  for(const snapshot of snapshots){
   for(let version=1;version<snapshot.version;version++){
    const old=await this.storage.getMemory({request_id:input.request_id,subject:input.subject,auth:input.auth,memory_id:snapshot.memory_id,version});
    if(old.status!=='OK')return old.status==='ERROR'?old.error.code:'MISSING_SNAPSHOT';
    data.history.push(old.data.snapshot);
   }
  }
  return null;
 }
 async retrieveForRead(raw:c.RetrieveForReadInput):Promise<c.RetrievalResult>{
  const checked=this.checked(raw,c.retrieveForReadInputSchema);
  if('result'in checked)return checked.result;
  const input=checked.input,request_id=input.request_id;
  const original=input.filter;
  const defaultActive=original.as_of===null&&original.read_scope!=='history'&&original.conditional_filters.lifecycle_status===undefined;
  const {lifecycle_status:_softLifecycle,...remainingSoft}=original.soft_filters;
  const filter:c.RetrievalFilter=defaultActive?{
   ...original,conditional_filters:{...original.conditional_filters,lifecycle_status:['active']},soft_filters:remainingSoft,
   condition_origins:[...original.condition_origins.filter(origin=>origin.field!=='lifecycle_status'),{field:'lifecycle_status',origin:'rule',explicit:false}],
  }:original;
  if(filter.read_scope==='history'&&filter.as_of===null)return this.fail(request_id,'INVALID_INPUT','INVALID_INPUT','history scope requires as_of');
  if(relevanceTextForFilter(original)===null)return this.fail(request_id,'INVALID_INPUT','INVALID_INPUT','Explicit query restrictions do not match filter');
  const parsed=parseRetrievalQueryText(original.query_text);
  const listing=/^(?:请)?(?:列出|展示|显示|查看)\s*(?:全部|所有)(.*)$/u.exec(parsed.residual.trim());
  if(listing){
   const requestedTopic=listing[1]!.trim().replace(/(?:的)?(?:记忆|记录)$/u,'');
   const topic=Object.entries(topicLabels).find(([,label])=>label===requestedTopic)?.[0];
   const topics=filter.conditional_filters.topic_keys;
   const alignedTopic=topic!==undefined&&topics?.length===1&&topics[0]===topic&&original.condition_origins.some(origin=>origin.field==='topic_keys'&&origin.explicit&&origin.origin!=='model');
   if((requestedTopic&&!topic)||(topic&&!alignedTopic)||!original.condition_origins.some(origin=>origin.explicit))return this.fail(request_id,'INVALID_INPUT','INVALID_INPUT','Complete listing requires an unambiguous structured scope');
  }
  const selectionInput:SelectionInput={request_id,subject:input.subject,auth:input.auth,filter};
  try{
   const selected=await this.selection(selectionInput);
   if(selected.status!=='OK')return this.internalFailure(selected,request_id);
   const snapshots=selected.data.snapshots,data=empty(snapshots.length);
   if(defaultActive&&_softLifecycle)data.diagnostics.warnings.push('Soft lifecycle preference did not override the current active default');
   const requested=filter.conditional_filters.memory_ids??[];
   const missing=requested.filter(id=>!snapshots.some(s=>s.memory_id===id));
   if(missing.length)data.diagnostics.warnings.push(`Requested IDs not returned in this company and filter scope: ${missing.join(', ')}`);
   if(!snapshots.length){data.diagnostics.fallback_steps.push('agent_source_fallback_available');return this.finish(request_id,data);}
   const metadataOnly=Boolean(listing)||!parsed.residual.trim()||filter.read_scope==='profile'||filter.read_scope==='synthesis'||requested.length>0;
   let incomplete:FailureCode|null=null;
   let chosen:Snapshot[]=[];
   if(metadataOnly){
    data.diagnostics.fallback_steps.push('complete_metadata_selection');
    chosen=snapshots;
    data.hits=chosen.map(s=>this.hit(s,[requested.includes(s.memory_id)?'exact_id':'metadata_filter',...(filter.as_of?['historical_snapshot']:[])]));
   }else if(filter.as_of){
    const ranked=await this.storage.recallHistoricalCandidates(selectionInput);
    if(ranked.status!=='OK'&&ranked.status!=='PARTIAL')return this.internalFailure(ranked,request_id);
    chosen=ranked.data.hits.map(h=>h.snapshot);
    data.hits=ranked.data.hits.map(h=>this.hit(h.snapshot,[h.exact?'exact_id':'historical_snapshot_lexical'],h.scores.rrf?{rrf:h.scores.rrf}:undefined));
    data.diagnostics.fallback_steps.push('historical_snapshot_lexical');
    data.diagnostics.warnings.push('Historical vectors unavailable; lexical scan does not provide complete semantic coverage');
    incomplete='SOURCE_UNAVAILABLE';
   }else{
    const ranked=await this.storage.recallCurrentCandidates(selectionInput);
    if(ranked.status!=='OK'&&ranked.status!=='PARTIAL')return this.internalFailure(ranked,request_id);
    chosen=ranked.data.hits.map(h=>h.snapshot);
    data.hits=ranked.data.hits.map(h=>this.hit(h.snapshot,[h.exact?'exact_id':'hybrid_recall'],h.scores));
    for(const [name,branch]of Object.entries(ranked.data.diagnostics) as [string,unknown][]){
     if(name==='keyword'||name==='vector'){
      const value=branch as {state:string;reason:string|null};if(value.state!=='complete'){data.diagnostics.fallback_steps.push(`${name}_${value.state}`);if(value.reason)data.diagnostics.warnings.push(value.reason);}
     }
    }
    if(ranked.status==='PARTIAL'||!chosen.length)incomplete=ranked.status==='PARTIAL'?ranked.error.code:'SOURCE_UNAVAILABLE';
   }
   const initiallyAuthorized=new Set(snapshots.map(identity));
   if(chosen.some(snapshot=>!initiallyAuthorized.has(identity(snapshot))))return this.fail(request_id,'ERROR','INCONSISTENT_STORAGE','Ranked Memory was outside the initially verified candidate scope');
   if(filter.as_of)data.history.push(...chosen);
   const sourceFailure=await this.sources(selectionInput,chosen,data);
   if(sourceFailure?.status==='FORBIDDEN')return this.fail(request_id,'FORBIDDEN','FORBIDDEN',sourceFailure.message);
   if(sourceFailure?.status==='ERROR')return this.fail(request_id,'ERROR',sourceFailure.code,sourceFailure.message);
   if(sourceFailure)incomplete=sourceFailure.code;
   if(missing.length)incomplete??='SOURCE_UNAVAILABLE';
   if(!await this.stable(selectionInput,snapshots))return this.fail(request_id,'ERROR','INCONSISTENT_STORAGE','Memory scope changed during Retrieval');
   return this.finish(request_id,data,incomplete,'Retrieval coverage or source evidence incomplete');
  }catch{return this.fail(request_id,'ERROR','INCONSISTENT_STORAGE','Retrieval authority or source validation failed');}
 }

 async retrieveForUpdate(raw:c.RetrieveForUpdateInput):Promise<c.RetrievalResult>{
  const checked=this.checked(raw,c.retrieveForUpdateInputSchema);
  if('result'in checked)return checked.result;
  const input=checked.input,request_id=input.request_id;
  const filter:c.RetrievalFilter={mode:'update',company_id:input.subject.id,query_text:'',hard_filters:{company_id:input.subject.id},conditional_filters:{},soft_filters:{topic_keys:[input.candidate.topic_key]},condition_origins:[{field:'topic_keys',origin:'rule',explicit:false}],as_of:input.as_of,read_scope:'history'};
  const selectionInput:SelectionInput={request_id,subject:input.subject,auth:input.auth,filter};
  try{
   const candidateEvidence=await this.storage.resolveSources({request_id,subject:input.subject,auth:input.auth,source_refs:input.candidate.source_refs,as_of:input.as_of});
   if(candidateEvidence.status==='FORBIDDEN')return this.fail(request_id,'FORBIDDEN','FORBIDDEN','Candidate source outside selected company');
   if(candidateEvidence.status!=='OK')return this.fail(request_id,'ERROR',candidateEvidence.status==='ERROR'?candidateEvidence.error.code:'SOURCE_UNAVAILABLE','Candidate evidence unavailable or invalid at Update cutoff');
   const selected=await this.selection(selectionInput);
   if(selected.status!=='OK')return this.internalFailure(selected,request_id);
   const snapshots=selected.data.snapshots,data=empty(snapshots.length);
   if(!snapshots.length){
    if(input.target_memory_ids.length){data.diagnostics.warnings.push(`Requested IDs not returned in this company and cutoff: ${input.target_memory_ids.join(', ')}`);return this.finish(request_id,data,'SOURCE_UNAVAILABLE','Explicit Update target not available at cutoff; do not infer ADD');}
    return this.finish(request_id,data);
   }
   const lexicalTitle=input.candidate.title.trim();
   const lexicalFilter={...filter,query_text:lexicalTitle};
   const lexicalInput:SelectionInput={...selectionInput,filter:lexicalFilter};
   const lexical=lexicalTitle&&relevanceTextForFilter(lexicalFilter)!==null?await this.storage.recallHistoricalCandidates(lexicalInput):null;
   const lexicalIncomplete=lexical===null||lexical.status!=='OK';
   const lexicalIds=new Set<string>();
   if(lexical?.status==='OK'||lexical?.status==='PARTIAL')for(const hit of lexical.data.hits)lexicalIds.add(identity(hit.snapshot));
   else if(lexical)data.diagnostics.warnings.push(`Historical lexical comparison unavailable: ${lexical.error.message}`);
   if(lexical?.status==='FORBIDDEN'||lexical?.status==='UNSUPPORTED_SUBJECT'||lexical?.status==='INVALID_INPUT'||lexical?.status==='ERROR'&&lexical.error.code==='INCONSISTENT_STORAGE')return this.internalFailure(lexical,request_id);
   if(lexical===null)data.diagnostics.warnings.push('Candidate title cannot safely enter the finite historical lexical query grammar');
   const authorized=new Set(snapshots.map(identity));
   if([...lexicalIds].some(key=>!authorized.has(key)))return this.fail(request_id,'ERROR','INCONSISTENT_STORAGE','Historical lexical hit was outside the initially verified candidate scope');
   const targets=new Set(input.target_memory_ids),related=new Set(input.candidate.related_memory_ids),candidateRefs=new Set(input.candidate.source_refs.map(sourceKey));
   const scored=snapshots.map(snapshot=>{
    const m=snapshot.metadata,exact=targets.has(snapshot.memory_id),sameTopic=m.topic_key===input.candidate.topic_key,relatedHit=related.has(snapshot.memory_id)||m.related_memory_ids.includes(input.candidate.candidate_id),sourceOverlap=m.source_refs.some(ref=>candidateRefs.has(sourceKey(ref))),subjectMatch=Boolean(input.candidate.subject_key&&m.subject_key===input.candidate.subject_key),periodMatch=Boolean(m.report_periods?.some(period=>input.candidate.report_periods?.includes(period)));
    const historicalLexical=lexicalIds.has(identity(snapshot));
    const weight=Number(exact)*100+Number(sameTopic)*10+Number(relatedHit)*5+Number(sourceOverlap)*4+Number(historicalLexical)*3+Number(subjectMatch)*2+Number(periodMatch);
    const reasons=[...(exact?['exact_id']:[]),...(sameTopic?['same_topic']:[]),...(relatedHit?['related_memory']:[]),...(sourceOverlap?['source_overlap']:[]),...(historicalLexical?['historical_lexical']:[]),...(subjectMatch?['same_subject']:[]),...(periodMatch?['report_period_overlap']:[])];
    return {snapshot,weight,reasons:reasons.length?reasons:['complete_scope']};
   }).sort((a,b)=>b.weight-a.weight||a.snapshot.memory_id.localeCompare(b.snapshot.memory_id));
   const chosen=scored.map(item=>item.snapshot);
   data.hits=scored.map(item=>this.hit(item.snapshot,item.reasons));
   data.diagnostics.fallback_steps.push('historical_metadata_comparison');
   data.diagnostics.warnings.push('All verified old Memories retained; weights only order results. Historical vectors unavailable; Retrieval does not decide fact identity');
   const missing=[...targets].filter(id=>!chosen.some(s=>s.memory_id===id));
   if(missing.length)data.diagnostics.warnings.push(`Requested IDs not returned in this company and cutoff: ${missing.join(', ')}`);
   const historyFailure=await this.history(selectionInput,chosen,data);
   if(historyFailure)return this.fail(request_id,'ERROR',historyFailure,'Historical version chain unavailable');
   const sourceFailure=await this.sources(selectionInput,chosen,data);
   if(sourceFailure?.status==='FORBIDDEN')return this.fail(request_id,'FORBIDDEN','FORBIDDEN',sourceFailure.message);
   if(sourceFailure?.status==='ERROR')return this.fail(request_id,'ERROR',sourceFailure.code,sourceFailure.message);
   if(!await this.stable(selectionInput,snapshots))return this.fail(request_id,'ERROR','INCONSISTENT_STORAGE','Memory scope changed during Update Retrieval');
   const incomplete=sourceFailure?.code??(missing.length||lexicalIncomplete?'SOURCE_UNAVAILABLE':null);
   return this.finish(request_id,data,incomplete,'Update comparison coverage or source evidence incomplete; do not infer ADD');
  }catch{return this.fail(request_id,'ERROR','INCONSISTENT_STORAGE','Update Retrieval authority or source validation failed');}
 }
}
