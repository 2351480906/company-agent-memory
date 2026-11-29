import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {afterEach,expect,it,vi} from 'vitest';
import * as c from '../../src/domain/contracts.js';
import {RetrievalService} from '../../src/retrieval/service.js';
import {SourceStorage} from '../../src/storage/source-store.js';
import {openStorageDatabase} from '../../src/storage/database.js';
import {temporaryDirectory} from '../storage/temp-dir.js';

const stores:SourceStorage[]=[];
afterEach(()=>{for(const store of stores.splice(0))store.close();vi.useRealTimers();vi.restoreAllMocks();});
const auth:c.AuthContext={principal_id:'p',actor_type:'human',authorized_company_ids:['cmp','other'],capabilities:['read','write']};
const header={request_id:'r4',subject:{type:'company' as const,id:'cmp'},auth};
async function setup(){
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
 const root=await temporaryDirectory('r4-'),db=openStorageDatabase(join(root,'memory.db'));
 db.exec("INSERT INTO companies VALUES('cmp','虚构企业','[]','2026','2026'); INSERT INTO companies VALUES('other','另一企业','[]','2026','2026')");
 const store=await SourceStorage.open(root,db,{retrieval:{top_k:1,keyword_top_k:1,vector_top_k:1}});stores.push(store);
 const source=await store.appendContext({...header,operation_id:'source',session_id:'s',source_type:'research_record',messages:[{message_id:'m',role:'user',body:'虚构的公司研究证据',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});if(source.status!=='OK')throw new Error('source');
 const ref:c.SourceRef={type:'context_message',context_id:source.data.context_id,message_id:'m'};
 vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'));
 const add=async(operation_id:string,topic:c.TopicKey,body:string,company='cmp',period?:string,evidenceRef:c.SourceRef=ref)=>{
  const proposal:c.UpdateProposal={action:'ADD',subtype:'new',target_memory_id:null,expected_version:null,change_reason:'synthetic',evidence_refs:[evidenceRef],proposed_memory:{memory_category:topic==='cash_flow'?'financial_characteristics':'company_profile',memory_type:'company_fact',topic_key:topic,title:topic==='cash_flow'?'现金流':'主营业务',body,source_refs:[evidenceRef],related_memory_ids:[],...(period?{report_periods:[period]}:{})}};
  const result=await store.commitMemory({...header,subject:{type:'company',id:company},operation_id,retrieval_status:'NO_MATCH',proposal});if((result.status!=='OK'&&result.status!=='PARTIAL')||result.data.outcome==='skipped')throw new Error(JSON.stringify(result));return {id:result.data.memory_id,proposal};
 };
 const service=new RetrievalService(store);
 const sourceRef=async(operation_id:string,company='cmp'):Promise<c.SourceRef>=>{
  const subject={type:'company' as const,id:company};
  const result=await store.appendContext({...header,subject,operation_id,session_id:`session_${operation_id}`,source_type:'research_record',messages:[{message_id:`message_${operation_id}`,role:'user',body:`虚构${operation_id}证据`,occurred_at:new Date().toISOString(),source_refs:[]}]});
  if(result.status!=='OK')throw new Error(JSON.stringify(result));
  return {type:'context_message',context_id:result.data.context_id,message_id:`message_${operation_id}`};
 };
 const read=async(query_text:string,options:{as_of?:string|null;read_scope?:c.RetrievalFilter['read_scope'];explicit_conditions?:c.RetrievalFilter['conditional_filters']}={})=>{
  const filter=await service.buildRetrievalFilter({...header,mode:'read',query_text,as_of:options.as_of??null,read_scope:options.read_scope??'focused',explicit_conditions:options.explicit_conditions??{}});
  if(filter.status!=='OK')throw new Error(JSON.stringify(filter));return service.retrieveForRead({...header,filter:filter.data});
 };
 return {root,db,store,service,ref,add,read,sourceRef};
}

it('validates both public ports and distinguishes User, forbidden and invalid input',async()=>{
 const f=await setup();const input={...header,filter:{mode:'read',company_id:'cmp',query_text:'',hard_filters:{company_id:'cmp'},conditional_filters:{},soft_filters:{},condition_origins:[],as_of:null,read_scope:'focused'}};
 expect(await f.service.retrieveForRead({...input,subject:{type:'user',id:'u'}} as c.RetrieveForReadInput)).toMatchObject({status:'UNSUPPORTED_SUBJECT'});
 expect(await f.service.retrieveForRead({...input,auth:{...auth,capabilities:[]}} as c.RetrieveForReadInput)).toMatchObject({status:'FORBIDDEN'});
 expect(await f.service.retrieveForRead({...input,filter:{...input.filter,company_id:'other'}} as c.RetrieveForReadInput)).toMatchObject({status:'INVALID_INPUT'});
 expect(c.retrievalResultSchema.safeParse(await f.read('主题:现金流')).success).toBe(true);
});

it('returns full authorized metadata scope without Top-K or fabricated scores',async()=>{
 const f=await setup();const a=await f.add('a','cash_flow','经营净流入 [S1]','cmp','2024');const b=await f.add('b','cash_flow','资金周转改善 [S1]','cmp','2025');
 const result=await f.read('主题:现金流');expect(c.retrievalResultSchema.safeParse(result).success).toBe(true);
 expect(result).toMatchObject({status:'OK',data:{evidence:[{ref:f.ref}],diagnostics:{candidate_count:2}}});
 if(result.status!=='OK')throw new Error('read');expect(result.data.hits.map(hit=>hit.metadata.memory_id).sort()).toEqual([a.id,b.id].sort());expect(result.data.hits.every(hit=>hit.scores===undefined)).toBe(true);
 expect(await f.read('报告期:2024')).toMatchObject({status:'OK',data:{hits:[{metadata:{memory_id:a.id}}]}});
 expect(await f.read('',{read_scope:'profile'})).toMatchObject({status:'OK',data:{hits:expect.any(Array)}});
});

it('keeps exact hits and reports only requested IDs excluded by company or conditions',async()=>{
 const f=await setup();const a=await f.add('a','cash_flow','现金流改善 [S1]','cmp','2024');
 const result=await f.read(`记忆ID:${a.id},other_id 报告期:2024`);expect(result).toMatchObject({status:'PARTIAL',data:{hits:[{metadata:{memory_id:a.id}}],diagnostics:{warnings:[expect.stringContaining('other_id')]}}});
 expect(JSON.stringify(result)).not.toContain('belongs to another company');
});

it('routes as_of to historical body and source, and does not treat a current invalidation as past state',async()=>{
 const f=await setup();const a=await f.add('old','cash_flow','旧型方案 [S1]','cmp','2024');
 vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
 expect(await f.store.commitMemory({...header,operation_id:'invalidate',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:a.id,expected_version:1,change_reason:'synthetic',evidence_refs:[f.ref]}})).toMatchObject({data:{version:2}});
 expect(await f.read('旧型方案',{as_of:'2026-02-15T00:00:00.000Z'})).toMatchObject({status:'PARTIAL',data:{hits:[{metadata:{version:1,lifecycle_status:'active'},body:'旧型方案 [S1]'}],evidence:[{ref:f.ref}],history:[{version:1}]}});
 expect(await f.read('旧型方案')).toMatchObject({status:'NO_MATCH'});
});

it('gives Update a real old Memory at as_of without excluding invalidated records or writing a proposal',async()=>{
 const f=await setup();const a=await f.add('old','cash_flow','历史现金流 [S1]','cmp','2024');
 vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
 await f.store.commitMemory({...header,operation_id:'invalidate',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:a.id,expected_version:1,change_reason:'synthetic',evidence_refs:[f.ref]}});
 const candidate:c.CandidateMemory={candidate_id:'candidate',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'新报告期现金流 [S1]',source_refs:[f.ref],report_periods:['2025'],related_memory_ids:[]};
 const before=f.db.prepare('SELECT * FROM memory_events').all(),path=join(f.root,String(f.db.prepare('SELECT file_path FROM memories').get()?.file_path)),bytes=await readFile(path);
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[a.id],as_of:'2026-04-01T00:00:00.000Z'});
 expect(c.retrievalResultSchema.safeParse(result).success).toBe(true);
 expect(result).toMatchObject({status:'OK',data:{hits:[{metadata:{memory_id:a.id,version:2,lifecycle_status:'invalidated'},match_reason:expect.arrayContaining(['exact_id'])}],history:[{version:1}]}});
 expect(f.db.prepare('SELECT * FROM memory_events').all()).toEqual(before);expect(await readFile(path)).toEqual(bytes);
});

it('returns ERROR when source authority is damaged instead of PARTIAL evidence',async()=>{
 const f=await setup();await f.add('old','cash_flow','现金流证据 [S1]');
 const row=f.db.prepare('SELECT file_path FROM contexts WHERE company_id=?').get('cmp');
 if(typeof row?.file_path!=='string')throw new Error('context path');
 await writeFile(join(f.root,row.file_path),'damaged');
 expect(await f.read('主题:现金流')).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});

it('uses historical lexical recall for a related cross-topic old Memory',async()=>{
 const f=await setup();const old=await f.add('old','main_business','光伏项目影响资金回收 [S1]');
 const candidate:c.CandidateMemory={candidate_id:'c',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'光伏项目',body:'光伏项目现金流 [S1]',source_refs:[f.ref],related_memory_ids:[]};
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'});
 expect(result).toMatchObject({status:'OK',data:{hits:[{metadata:{memory_id:old.id},match_reason:expect.arrayContaining(['historical_lexical'])}]}});
});

it('maps current one-route and two-route failures without declaring absence',async()=>{
 const f=await setup();await f.add('old','cash_flow','经营净流入保持稳定 [S1]');
 const keyword=await f.read('经营净流入');
 expect(keyword).toMatchObject({status:'PARTIAL',data:{hits:[{scores:{bm25:expect.any(Number)}}],diagnostics:{fallback_steps:expect.arrayContaining(['vector_unavailable'])}}});
 const noKeyword=await f.read('完全不同的检索词');
 expect(noKeyword).toMatchObject({status:'PARTIAL',data:{hits:[],diagnostics:{candidate_count:1}}});
 f.db.exec('DELETE FROM memory_fts');
 const both=await f.read('经营净流入');
 expect(both).toMatchObject({status:'ERROR',error:{code:'MODEL_UNAVAILABLE'}});
});

it('retains an old Memory despite a lexical miss instead of implying absence',async()=>{
 const f=await setup();await f.add('old','main_business','高端装备销售 [S1]');
 const newSource=await f.store.appendContext({...header,operation_id:'new_source',context_id:f.ref.type==='context_message'?f.ref.context_id:undefined,session_id:'s',source_type:'research_record',messages:[{message_id:'new_m',role:'user',body:'独立新资料',occurred_at:'2026-02-01T00:00:00.000Z',source_refs:[]}]});
 if(newSource.status!=='OK')throw new Error('new source');
 const ref:c.SourceRef={type:'context_message',context_id:newSource.data.context_id,message_id:'new_m'};
 const candidate:c.CandidateMemory={candidate_id:'new',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'完全不同的现金流 [S1]',source_refs:[ref],related_memory_ids:[]};
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'});
 expect(result).toMatchObject({status:'OK',data:{hits:[{match_reason:['complete_scope']}],diagnostics:{candidate_count:1}}});
 expect(c.proposeUpdateInputSchema.safeParse({...header,candidate,retrieval:result}).success).toBe(true);
});

it('preserves full profile and synthesis reads and checks trusted conditions',async()=>{
 const f=await setup();const a=await f.add('one','cash_flow','一项现金流记忆 [S1]');const b=await f.add('two','main_business','一项主营业务记忆 [S1]');
 for(const scope of ['profile','synthesis'] as const){
  const result=await f.read('',{read_scope:scope});
  expect(result.status).toBe('OK');if(result.status==='OK')expect(result.data.hits.map(hit=>hit.metadata.memory_id).sort()).toEqual([a.id,b.id].sort());
 }
 const filter=await f.service.buildRetrievalFilter({...header,mode:'read',query_text:'主题:现金流',as_of:null,read_scope:'focused',explicit_conditions:{topic_keys:['main_business']}});
 expect(filter).toMatchObject({status:'INVALID_INPUT'});
});

it('rejects a Read whose complete Memory scope changed between Storage gates',async()=>{
 const f=await setup();const a=await f.add('old','cash_flow','旧现金流 [S1]');
 vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
 const original=f.store.selectRetrievalCandidates.bind(f.store);let first=true;
 vi.spyOn(f.store,'selectRetrievalCandidates').mockImplementation(async input=>{
  const result=await original(input);
  if(first){first=false;await f.store.commitMemory({...header,operation_id:'concurrent_invalidate',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:a.id,expected_version:1,change_reason:'synthetic',evidence_refs:[f.ref]}});}
  return result;
 });
 expect(await f.read('主题:现金流')).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});

it('orders User, authorization and Candidate validation on Update',async()=>{
 const f=await setup();const invalid={...header,candidate:{candidate_id:'bad'},target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'};
 expect(await f.service.retrieveForUpdate({...invalid,subject:{type:'user',id:'u'}} as unknown as c.RetrieveForUpdateInput)).toMatchObject({status:'UNSUPPORTED_SUBJECT'});
 expect(await f.service.retrieveForUpdate({...invalid,auth:{...auth,capabilities:[]}} as unknown as c.RetrieveForUpdateInput)).toMatchObject({status:'FORBIDDEN'});
 expect(await f.service.retrieveForUpdate(invalid as unknown as c.RetrieveForUpdateInput)).toMatchObject({status:'INVALID_INPUT'});
});

it('does not compare an Update candidate whose evidence is unavailable at the cutoff',async()=>{
 const f=await setup();await f.add('old','cash_flow','旧现金流 [S1]');
 const candidate:c.CandidateMemory={candidate_id:'new',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'新现金流 [S1]',source_refs:[{type:'context_message',context_id:'missing_context',message_id:'missing_message'}],related_memory_ids:[]};
 expect(await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'})).toMatchObject({status:'ERROR',error:{code:'SOURCE_UNAVAILABLE'}});
});

it('does not report complete Update coverage if historical lexical matching cannot run',async()=>{
 const f=await setup();await f.add('old','cash_flow','旧版收入质量 [S1]');
 const candidate:c.CandidateMemory={candidate_id:'new',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'2024-02-01 收入质量',body:'新版现金流 [S1]',source_refs:[f.ref],related_memory_ids:[]};
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'});
 expect(result).toMatchObject({status:'PARTIAL',data:{hits:[{match_reason:expect.arrayContaining(['same_topic'])}]}});
 expect(c.proposeUpdateInputSchema.safeParse({...header,candidate,retrieval:result}).success).toBe(false);
});

it('returns a real Document Chunk through the formal Read evidence envelope',async()=>{
 const f=await setup();const content=new TextEncoder().encode('虚构披露资料：经营现金流改善。');
 const doc=await f.store.ingestDocument({...header,operation_id:'document',file:{filename:'report.md',content,sha256:createHash('sha256').update(content).digest('hex')},metadata:{document_type:'annual_report',published_at:'2026-01-01T00:00:00.000Z',report_period:'2024'}});
 if(doc.status!=='OK')throw new Error(JSON.stringify(doc));
 const ref:c.SourceRef={type:'document_chunk',document_id:doc.data.document_id,chunk_id:doc.data.chunk_ids[0]!};
 const proposal:c.UpdateProposal={action:'ADD',subtype:'new',target_memory_id:null,expected_version:null,change_reason:'synthetic',evidence_refs:[ref],proposed_memory:{memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'经营现金流改善 [S1]',source_refs:[ref],related_memory_ids:[]}};
 const added=await f.store.commitMemory({...header,operation_id:'document_memory',retrieval_status:'NO_MATCH',proposal});
 expect(added.status==='OK'||added.status==='PARTIAL').toBe(true);
 const result=await f.read('主题:现金流');
 expect(result).toMatchObject({status:'OK',data:{evidence:[{ref,company_id:'cmp',text:expect.stringContaining('经营现金流改善')}]}});
});

it('enforces current active default even for a hand-built valid Read filter',async()=>{
 const f=await setup();const a=await f.add('old','cash_flow','旧现金流 [S1]');
 vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
 await f.store.commitMemory({...header,operation_id:'invalidate',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:a.id,expected_version:1,change_reason:'synthetic',evidence_refs:[f.ref]}});
 const filter:c.RetrievalFilter={mode:'read',company_id:'cmp',query_text:'',hard_filters:{company_id:'cmp'},conditional_filters:{},soft_filters:{},condition_origins:[],as_of:null,read_scope:'focused'};
 expect(c.retrievalFilterSchema.safeParse(filter).success).toBe(true);
 expect(await f.service.retrieveForRead({...header,filter})).toMatchObject({status:'NO_MATCH'});
});

it('keeps active hard default when a hand-built filter has a soft invalidated preference',async()=>{
 const f=await setup();await f.add('live','cash_flow','有效现金流 [S1]');
 const filter:c.RetrievalFilter={mode:'read',company_id:'cmp',query_text:'',hard_filters:{company_id:'cmp'},conditional_filters:{},soft_filters:{lifecycle_status:['invalidated']},condition_origins:[{field:'lifecycle_status',origin:'model',explicit:false}],as_of:null,read_scope:'focused'};
 const result=await f.service.retrieveForRead({...header,filter});
 expect(result).toMatchObject({status:'OK',data:{hits:[{metadata:{lifecycle_status:'active'}}],diagnostics:{warnings:[expect.stringContaining('Soft lifecycle')]}}});
 expect(filter.soft_filters.lifecycle_status).toEqual(['invalidated']);
});

it('returns complete NO_MATCH before first publication and preserves later history',async()=>{
 const f=await setup();await f.add('later','cash_flow','后来的现金流 [S1]');
 const before=await f.read('报告期:2024',{as_of:'2026-01-15T00:00:00.000Z',read_scope:'history'});
 expect(before).toMatchObject({status:'NO_MATCH',data:{hits:[],diagnostics:{candidate_count:0,fallback_steps:['agent_source_fallback_available']}}});
 const after=await f.read('主题:现金流',{as_of:'2026-03-01T00:00:00.000Z',read_scope:'history'});
 expect(after).toMatchObject({status:'OK',data:{hits:[{body:'后来的现金流 [S1]'}],history:[{version:1}]}});
});

it('permits Update NO_MATCH only after a complete authority check finds no old Memory',async()=>{
 const f=await setup();
 const candidate:c.CandidateMemory={candidate_id:'new',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'首次记忆 [S1]',source_refs:[f.ref],related_memory_ids:[]};
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'});
 expect(result).toMatchObject({status:'NO_MATCH',data:{hits:[],diagnostics:{candidate_count:0}}});
 expect(c.proposeUpdateInputSchema.safeParse({...header,candidate,retrieval:result}).success).toBe(true);
});

it('does not return ADD-eligible NO_MATCH when an explicit Update target is absent at cutoff',async()=>{
 const f=await setup();
 const candidate:c.CandidateMemory={candidate_id:'new',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'新记忆 [S1]',source_refs:[f.ref],related_memory_ids:[]};
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:['missing_target'],as_of:'2026-03-01T00:00:00.000Z'});
 expect(result).toMatchObject({status:'PARTIAL',data:{hits:[],diagnostics:{candidate_count:0,warnings:[expect.stringContaining('missing_target')]}}});
 expect(c.proposeUpdateInputSchema.safeParse({...header,candidate,retrieval:result}).success).toBe(false);
});

it('rejects a transient ranked Memory absent from the initial authorized candidate set',async()=>{
 const f=await setup();await f.add('stable','cash_flow','稳定现金流 [S1]');
 vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
 const original=f.store.recallCurrentCandidates.bind(f.store);
 vi.spyOn(f.store,'recallCurrentCandidates').mockImplementation(async input=>{
  const transient=await f.add('transient','cash_flow','中间版本独有内容 [S1]');
  const recalled=await original(input);
  vi.setSystemTime(new Date('2026-04-01T00:00:00.000Z'));
  await f.store.commitMemory({...header,operation_id:'remove_transient',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:transient.id,expected_version:1,change_reason:'synthetic',evidence_refs:[f.ref]}});
  return recalled;
 });
 expect(await f.read('中间版本独有内容')).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});

it('keeps disputed old Memory eligible for Update comparison',async()=>{
 const f=await setup();const old=await f.add('old','cash_flow','原判断 [S1]');
 const extra=await f.store.appendContext({...header,operation_id:'conflict_source',session_id:'s2',source_type:'research_record',messages:[{message_id:'contrary',role:'user',body:'相反证据',occurred_at:'2026-02-01T00:00:00.000Z',source_refs:[]}]});
 if(extra.status!=='OK')throw new Error('extra');
 const contrary:c.SourceRef={type:'context_message',context_id:extra.data.context_id,message_id:'contrary'};
 vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
 const dispute=await f.store.commitMemory({...header,operation_id:'dispute',retrieval_status:'OK',proposal:{...old.proposal,action:'FLAG_DISPUTE',subtype:'conflict',target_memory_id:old.id,expected_version:1,evidence_refs:[contrary],proposed_memory:{...old.proposal.proposed_memory,source_refs:[f.ref,contrary],body:'原判断 [S1]；相反证据 [S2]'}}});
 expect(dispute).toMatchObject({data:{version:2}});
 const candidate:c.CandidateMemory={candidate_id:'new',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'后续判断 [S1]',source_refs:[contrary],related_memory_ids:[]};
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[old.id],as_of:'2026-04-01T00:00:00.000Z'});
 expect(result).toMatchObject({status:'OK',data:{hits:[{metadata:{memory_id:old.id,verification_status:'disputed'},body:expect.stringContaining('[S2]')}],history:[{version:1}],evidence:expect.arrayContaining([expect.objectContaining({ref:contrary})])}});
});

it('never discloses a real foreign-company Memory through exact ID lookup',async()=>{
 const f=await setup();const own=await f.add('own','cash_flow','本企业现金流 [S1]');
 const foreignHeader={...header,subject:{type:'company' as const,id:'other'}};
 const source=await f.store.appendContext({...foreignHeader,operation_id:'foreign_source',session_id:'foreign',source_type:'research_record',messages:[{message_id:'foreign_m',role:'user',body:'另一企业证据',occurred_at:'2026-02-01T00:00:00.000Z',source_refs:[]}]});
 if(source.status!=='OK')throw new Error('foreign source');
 const ref:c.SourceRef={type:'context_message',context_id:source.data.context_id,message_id:'foreign_m'};
 const proposal:c.UpdateProposal={action:'ADD',subtype:'new',target_memory_id:null,expected_version:null,change_reason:'synthetic',evidence_refs:[ref],proposed_memory:{memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'另一企业现金流 [S1]',source_refs:[ref],related_memory_ids:[]}};
 const foreign=await f.store.commitMemory({...foreignHeader,operation_id:'foreign_add',retrieval_status:'NO_MATCH',proposal});
 if((foreign.status!=='OK'&&foreign.status!=='PARTIAL')||foreign.data.outcome==='skipped')throw new Error('foreign add');
 const result=await f.read(`记忆ID:${own.id},${foreign.data.memory_id}`);
 expect(result).toMatchObject({status:'PARTIAL',data:{hits:[{metadata:{memory_id:own.id}}]}});
 expect(JSON.stringify(result)).not.toContain('另一企业现金流');
});

it('does not omit a zero-weight cross-topic old Memory when Update returns OK',async()=>{
 const f=await setup();const a=await f.add('background','cash_flow','常规经营现金流背景 [S1]');
 const otherRef=await f.sourceRef('other_topic');
 const b=await f.add('related','main_business','客户回款节奏改变，影响资金安全 [S1]','cmp',undefined,otherRef);
 const candidateRef=await f.sourceRef('candidate');
 const candidate:c.CandidateMemory={candidate_id:'candidate',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'客户回收周期变化 [S1]',source_refs:[candidateRef],related_memory_ids:[]};
 const result=await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'});
 expect(result.status).toBe('OK');
 if(result.status==='OK'){
  expect(result.data.hits.map(hit=>hit.metadata.memory_id).sort()).toEqual([a.id,b.id].sort());
  expect(result.data.hits.every(hit=>hit.scores===undefined)).toBe(true);
 }
 expect(c.proposeUpdateInputSchema.safeParse({...header,candidate,retrieval:result}).success).toBe(true);
});

it('routes finite full-list wording to all filtered current and historical snapshots',async()=>{
 const f=await setup();await f.add('one','cash_flow','经营净流入改善 [S1]');await f.add('two','cash_flow','经营净流入稳定 [S1]');await f.add('three','main_business','主营高端装备 [S1]');
 const options={explicit_conditions:{topic_keys:['cash_flow' as const]}};
 const current=await f.read('列出全部现金流',options);
 expect(current).toMatchObject({status:'OK',data:{hits:[{},{}]}});
 if(current.status==='OK')expect(current.data.hits.every(hit=>hit.scores===undefined)).toBe(true);
 const historical=await f.read('列出全部现金流',{...options,as_of:'2026-03-01T00:00:00.000Z'});
 expect(historical).toMatchObject({status:'OK',data:{hits:[{},{}]}});
 expect(await f.read('主题:现金流,主营业务')).toMatchObject({status:'OK',data:{hits:[{},{},{}]}});
 expect(await f.read('列出全部现金流')).toMatchObject({status:'INVALID_INPUT'});
 const focused=await f.read('经营净流入',options);
 expect(focused).toMatchObject({status:'PARTIAL',data:{hits:[{}]}});
});

it('rejects a single-topic full listing whose trusted structured scope contains another topic',async()=>{
 const f=await setup();await f.add('cash','cash_flow','经营现金流 [S1]');await f.add('business','main_business','高端装备业务 [S1]');
 const conflicting={explicit_conditions:{topic_keys:['cash_flow' as const,'main_business' as const]}};
 expect(await f.read('列出全部现金流',conflicting)).toMatchObject({status:'INVALID_INPUT'});
 expect(await f.read('列出全部现金流',{...conflicting,as_of:'2026-03-01T00:00:00.000Z'})).toMatchObject({status:'INVALID_INPUT'});
});

it('preserves FORBIDDEN for a Candidate citing another company source',async()=>{
 const f=await setup();const foreign=await f.sourceRef('foreign_candidate','other');
 const candidate:c.CandidateMemory={candidate_id:'candidate',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'候选正文 [S1]',source_refs:[foreign],related_memory_ids:[]};
 expect(await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'})).toMatchObject({status:'FORBIDDEN',error:{code:'FORBIDDEN'}});
});

it('preserves FORBIDDEN on current metadata and historical semantic source reads',async()=>{
 const f=await setup();await f.add('old','cash_flow','现金流改善 [S1]');
 const original=f.store.resolveSources.bind(f.store);
 vi.spyOn(f.store,'resolveSources').mockImplementation(async input=>input.source_refs.some(ref=>JSON.stringify(ref)===JSON.stringify(f.ref))?{request_id:input.request_id,status:'FORBIDDEN',error:{code:'FORBIDDEN',message:'Source outside selected company',retryable:false}}:original(input));
 expect(await f.read('主题:现金流')).toMatchObject({status:'FORBIDDEN',error:{code:'FORBIDDEN'}});
 vi.restoreAllMocks();
 vi.spyOn(f.store,'recallHistoricalCandidates').mockImplementation(async input=>({request_id:input.request_id,status:'FORBIDDEN',error:{code:'FORBIDDEN',message:'Source outside selected company',retryable:false}}));
 expect(await f.read('现金流改善',{as_of:'2026-03-01T00:00:00.000Z'})).toMatchObject({status:'FORBIDDEN',error:{code:'FORBIDDEN'}});
 const candidate:c.CandidateMemory={candidate_id:'candidate',company_id:'cmp',memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'候选正文 [S1]',source_refs:[f.ref],related_memory_ids:[]};
 expect(await f.service.retrieveForUpdate({...header,candidate,target_memory_ids:[],as_of:'2026-03-01T00:00:00.000Z'})).toMatchObject({status:'FORBIDDEN',error:{code:'FORBIDDEN'}});
});
