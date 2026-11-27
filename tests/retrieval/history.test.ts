import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import * as c from '../../src/domain/contracts.js';
import {RetrievalFilterBuilder} from '../../src/retrieval/filter-builder.js';
import {SourceStorage} from '../../src/storage/source-store.js';
import {openStorageDatabase} from '../../src/storage/database.js';
import {temporaryDirectory} from '../storage/temp-dir.js';

const stores:SourceStorage[]=[];
afterEach(()=>{for(const store of stores.splice(0))store.close();vi.useRealTimers();vi.restoreAllMocks();});
const auth:c.AuthContext={principal_id:'p',actor_type:'human',authorized_company_ids:['cmp','other'],capabilities:['read','write','rebuild_indexes']};
const header={request_id:'history',subject:{type:'company' as const,id:'cmp'},auth};
const at=(date:string)=>vi.setSystemTime(new Date(date));
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
async function fixture(){
 vi.useFakeTimers({toFake:['Date']});at('2026-01-01T00:00:00.000Z');
 const root=await temporaryDirectory('r3-'),db=openStorageDatabase(join(root,'memory.db'));
 db.exec("INSERT INTO companies VALUES('cmp','虚构企业','[]','2026','2026'); INSERT INTO companies VALUES('other','另一企业','[]','2026','2026')");
 const store=await SourceStorage.open(root,db,{retrieval:{top_k:1,keyword_top_k:1}});stores.push(store);
 const content=new TextEncoder().encode('虚构原始报告证据');
 const document=await store.ingestDocument({...header,operation_id:'source-document',file:{filename:'synthetic.md',content,sha256:hash(content)},metadata:{document_type:'annual_report',published_at:null,report_period:'2024'}});
 if(document.status!=='OK')throw new Error(JSON.stringify(document));
 const docRef:c.SourceRef={type:'document_chunk',document_id:document.data.document_id,chunk_id:document.data.chunk_ids[0]!};
 const context=await store.appendContext({...header,operation_id:'source-context',session_id:'session',source_type:'research_record',messages:[{message_id:'m1',role:'user',body:'虚构人工观察证据',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});
 if(context.status!=='OK')throw new Error(JSON.stringify(context));
 const ctxRef:c.SourceRef={type:'context_message',context_id:context.data.context_id,message_id:'m1'};
 at('2026-02-01T00:00:00.000Z');
 const proposed:c.UpdateProposal={action:'ADD',subtype:'new',target_memory_id:null,expected_version:null,change_reason:'synthetic',evidence_refs:[docRef,ctxRef],proposed_memory:{memory_category:'financial_characteristics',memory_type:'company_fact',topic_key:'cash_flow',title:'现金流',body:'旧型方案得到确认 [S1] 人工观察 [S2]',source_refs:[docRef,ctxRef],report_periods:['2024'],related_memory_ids:[]}};
 const add=await store.commitMemory({...header,operation_id:'add',retrieval_status:'NO_MATCH',proposal:proposed});
 if((add.status!=='OK'&&add.status!=='PARTIAL')||add.data.outcome==='skipped')throw new Error(JSON.stringify(add));
 const id=add.data.memory_id;
 const v1=await store.getMemory({...header,memory_id:id});if(v1.status!=='OK')throw new Error('v1 missing');
 const update=async(operation_id:string,expected_version:number,body:string,periods:string[])=>store.commitMemory({...header,operation_id,retrieval_status:'OK',proposal:{...proposed,action:'UPDATE',subtype:'refine',target_memory_id:id,expected_version,proposed_memory:{...proposed.proposed_memory,body,report_periods:periods}}});
 const search=async(as_of:string,query_text:string,explicit_conditions:c.RetrievalFilter['conditional_filters']={})=>{
  const parsed=await new RetrievalFilterBuilder().buildRetrievalFilter({...header,mode:'read',read_scope:'history',as_of,query_text,explicit_conditions});
  if(parsed.status!=='OK')throw new Error(JSON.stringify(parsed));
  return store.recallHistoricalCandidates({...header,filter:parsed.data});
 };
 return {root,db,store,id,v1:v1.data.snapshot,docRef,ctxRef,proposed,update,search};
}

it('selects V1, V2 and V3 by publication time, then applies historical state and period filters',async()=>{
 const f=await fixture();
 at('2026-03-01T00:00:00.000Z');expect(await f.update('update',1,'新型方案占优 [S1] 人工观察 [S2]',['2024','2025'])).toMatchObject({data:{version:2}});
 at('2026-04-01T00:00:00.000Z');expect(await f.store.commitMemory({...header,operation_id:'invalidate',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:f.id,expected_version:2,change_reason:'synthetic',evidence_refs:[f.docRef,f.ctxRef]}})).toMatchObject({data:{version:3}});
 expect(await f.search('2026-01-31T23:59:59.999Z','旧型方案')).toMatchObject({status:'OK',data:{hits:[],diagnostics:{candidate_count:0}}});
 expect(await f.search('2026-02-15T00:00:00.000Z','旧型方案',{report_periods:['2024'],lifecycle_status:['active']})).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:1,body:f.v1.body}}]}});
 expect(await f.search('2026-03-15T00:00:00.000Z','新型方案',{report_periods:['2025'],lifecycle_status:['active']})).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:2}}]}});
 expect(await f.search('2026-03-15T00:00:00.000Z','旧型方案')).toMatchObject({status:'OK',data:{hits:[]}});
 expect(await f.search('2026-04-15T00:00:00.000Z','新型方案',{lifecycle_status:['invalidated']})).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:3,metadata:{lifecycle_status:'invalidated'}}}]}});
});

it('returns original Document and Context evidence in historical marker order without reading current indexes',async()=>{
 const f=await fixture();
 at('2026-03-01T00:00:00.000Z');await f.update('update',1,'新型方案占优 [S1] 人工观察 [S2]',['2024','2025']);
 const before=f.db.prepare('SELECT * FROM memory_events').all(),path=join(f.root,String(f.db.prepare('SELECT file_path FROM memories').get()?.file_path)),bytes=await readFile(path);
 f.db.exec('DELETE FROM memory_fts; DELETE FROM memory_embeddings');
 const result=await f.search('2026-02-15T00:00:00.000Z','旧型方案');
 expect(result).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:1,body:f.v1.body,metadata:{source_refs:[f.docRef,f.ctxRef]}},sources:[{marker:'[S1]',resolution:{status:'FOUND',evidence:{ref:f.docRef,text:'虚构原始报告证据'}}},{marker:'[S2]',resolution:{status:'FOUND',evidence:{ref:f.ctxRef,text:'虚构人工观察证据'}}}]}],diagnostics:{vector:{state:'unavailable'}}}});
 expect(f.db.prepare('SELECT * FROM memory_events').all()).toEqual(before);
 expect(await readFile(path)).toEqual(bytes);
});

it('chooses the higher version when two publications share one millisecond',async()=>{
 const f=await fixture();at('2026-03-01T00:00:00.000Z');
 expect(await f.update('v2',1,'中期方案 [S1] 人工观察 [S2]',['2024'])).toMatchObject({data:{version:2}});
 expect(await f.update('v3',2,'最终方案 [S1] 人工观察 [S2]',['2024'])).toMatchObject({data:{version:3}});
 expect(await f.search('2026-03-01T00:00:00.000Z','最终方案')).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:3}}]}});
 expect(await f.search('2026-02-28T23:59:59.999Z','旧型方案')).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:1}}]}});
});

it('keeps exact historical IDs but does not invent scores for a metadata-only query',async()=>{
 const f=await fixture();
 expect(await f.search('2026-02-15T00:00:00.000Z','记忆ID:'+f.id)).toMatchObject({status:'PARTIAL',data:{hits:[{exact:true,snapshot:{memory_id:f.id,version:1},scores:{rrf:0},sources:[{resolution:{status:'FOUND'}},{resolution:{status:'FOUND'}}]}],diagnostics:{lexical:{state:'unavailable'},vector:{state:'unavailable'}}}});
 expect(await f.search('2026-02-15T00:00:00.000Z','报告期:2024')).toMatchObject({status:'ERROR',error:{code:'SOURCE_UNAVAILABLE'}});
});

it('filters before Top-K, pins both exact IDs and never reports lexical counts as BM25',async()=>{
 const f=await fixture();const second=await f.store.commitMemory({...header,operation_id:'second-memory',retrieval_status:'NO_MATCH',proposal:{...f.proposed,proposed_memory:{...f.proposed.proposed_memory,topic_key:'financial_health',title:'财务健康',body:'旧型方案补充 [S1] 人工观察 [S2]'}}});
 if((second.status!=='OK'&&second.status!=='PARTIAL')||second.data.outcome==='skipped')throw new Error('second');
 const cutoff='2026-02-15T00:00:00.000Z';
 const ordinary=await f.search(cutoff,'旧型方案');expect(ordinary).toMatchObject({status:'OK',data:{diagnostics:{candidate_count:2},hits:[{scores:{term_frequency:expect.any(Number)}}]}});
 if(ordinary.status!=='OK')throw new Error('ordinary');expect(ordinary.data.hits).toHaveLength(1);expect(ordinary.data.hits[0]?.scores).not.toHaveProperty('bm25');expect(ordinary.data.hits[0]?.scores).not.toHaveProperty('cosine');
 const exact=await f.search(cutoff,'旧型方案',{memory_ids:[f.id,second.data.memory_id]});
 if(exact.status!=='OK')throw new Error('exact');expect(exact.data.hits).toHaveLength(2);
 expect(new Set(exact.data.hits.map(hit=>hit.snapshot.memory_id))).toEqual(new Set([f.id,second.data.memory_id]));expect(exact.data.hits.every(hit=>hit.exact)).toBe(true);
 const filtered=await f.search(cutoff,'旧型方案',{topic_keys:['financial_health']});expect(filtered).toMatchObject({status:'OK',data:{diagnostics:{candidate_count:1},hits:[{snapshot:{memory_id:second.data.memory_id}}]}});
});

it('excludes another company before historical ranking and leaves files, indexes and events unchanged',async()=>{
 const f=await fixture();const otherHeader={...header,subject:{type:'company' as const,id:'other'}};
 const context=await f.store.appendContext({...otherHeader,operation_id:'other-context',session_id:'s',source_type:'research_record',messages:[{message_id:'m',role:'user',body:'另一公司证据',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});if(context.status!=='OK')throw new Error('source');
 const ref:c.SourceRef={type:'context_message',context_id:context.data.context_id,message_id:'m'};
 expect(await f.store.commitMemory({...otherHeader,operation_id:'other-add',retrieval_status:'NO_MATCH',proposal:{...f.proposed,evidence_refs:[ref],proposed_memory:{...f.proposed.proposed_memory,body:'旧型方案其他企业 [S1]',source_refs:[ref]}}})).toMatchObject({data:{version:1}});
 const events=f.db.prepare('SELECT * FROM memory_events').all(),indexes=f.db.prepare('SELECT * FROM memory_fts').all(),path=join(f.root,String(f.db.prepare('SELECT file_path FROM memories WHERE memory_id=?').get(f.id)?.file_path)),bytes=await readFile(path);
 expect(await f.search('2026-02-15T00:00:00.000Z','旧型方案')).toMatchObject({status:'OK',data:{diagnostics:{candidate_count:1},hits:[{snapshot:{memory_id:f.id}}]}});
 expect(f.db.prepare('SELECT * FROM memory_events').all()).toEqual(events);expect(f.db.prepare('SELECT * FROM memory_fts').all()).toEqual(indexes);expect(await readFile(path)).toEqual(bytes);
});

it('does not call a configured query Provider for historical snapshots',async()=>{
 const f=await fixture();f.store.close();const db=openStorageDatabase(join(f.root,'memory.db'));
 const embed=vi.fn(async()=>{throw new Error('History must not call the current model');});
 const provider={descriptor:{model:'Qwen/Qwen3-Embedding-0.6B' as const,revision:'a'.repeat(40),runtime:'test-only',dimensions:2,document_recipe:'qwen3-document-plain-v1' as const,query_recipe:'qwen3-query-instruct-v1' as const},embed};
 const reopened=await SourceStorage.open(f.root,db,{embeddingProvider:provider});stores.push(reopened);
 const filter=await new RetrievalFilterBuilder().buildRetrievalFilter({...header,mode:'read',read_scope:'history',as_of:'2026-02-15T00:00:00.000Z',query_text:'旧型方案',explicit_conditions:{}});if(filter.status!=='OK')throw new Error('filter');
 expect(await reopened.recallHistoricalCandidates({...header,filter:filter.data})).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:1}}],diagnostics:{vector:{state:'unavailable'}}}});
 expect(embed).not.toHaveBeenCalled();
});

it('never includes an evidence reference added after the historical cutoff',async()=>{
 const f=await fixture();at('2026-03-01T00:00:00.000Z');
 expect(await f.store.appendContext({...header,operation_id:'later-message',session_id:'session',context_id:f.ctxRef.type==='context_message'?f.ctxRef.context_id:undefined,source_type:'research_record',messages:[{message_id:'m2',role:'user',body:'截止后才提供的虚构意见',occurred_at:'2026-03-01T00:00:00.000Z',source_refs:[]}]})).toMatchObject({status:'OK'});
 if(f.ctxRef.type!=='context_message')throw new Error('fixture');
 const later:c.SourceRef={type:'context_message',context_id:f.ctxRef.context_id,message_id:'m2'};
 expect(await f.store.commitMemory({...header,operation_id:'add-later-source',retrieval_status:'OK',proposal:{...f.proposed,action:'UPDATE',subtype:'refine',target_memory_id:f.id,expected_version:1,evidence_refs:[f.docRef,f.ctxRef,later],proposed_memory:{...f.proposed.proposed_memory,body:'新型方案 [S1] 人工观察 [S2] 后续意见 [S3]',source_refs:[f.docRef,f.ctxRef,later]}}})).toMatchObject({data:{version:2}});
 const old=await f.search('2026-02-15T00:00:00.000Z','旧型方案');expect(old).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:1},sources:[{marker:'[S1]'},{marker:'[S2]'}]}]}});
 if(old.status!=='OK')throw new Error('history');expect(JSON.stringify(old)).not.toContain('截止后才提供');
 const laterAtOld=await f.store.resolveSources({...header,source_refs:[later],as_of:'2026-02-15T00:00:00.000Z'});expect(laterAtOld).toMatchObject({status:'NO_MATCH'});
 const newer=await f.search('2026-03-15T00:00:00.000Z','新型方案');expect(newer).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:2},sources:[{marker:'[S1]'},{marker:'[S2]'},{marker:'[S3]',resolution:{status:'FOUND',evidence:{text:'截止后才提供的虚构意见'}}}]}]}});
});

it('reports a missing source as PARTIAL but a damaged original as ERROR',async()=>{
 const f=await fixture();f.db.prepare('DELETE FROM contexts WHERE context_id=?').run(f.ctxRef.type==='context_message'?f.ctxRef.context_id:'');
 expect(await f.search('2026-02-15T00:00:00.000Z','旧型方案')).toMatchObject({status:'PARTIAL',data:{hits:[{sources:[{resolution:{status:'FOUND'}},{marker:'[S2]',resolution:{status:'MISSING'}}]}],diagnostics:{source_unavailable_count:1}}});
 const path=join(f.root,String(f.db.prepare('SELECT original_path FROM documents').get()?.original_path));await writeFile(path,'damaged original');
 expect(await f.search('2026-02-15T00:00:00.000Z','旧型方案')).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});

it('marks evidence unavailable at the cutoff instead of exposing its later content',async()=>{
 const f=await fixture();if(f.ctxRef.type!=='context_message')throw new Error('fixture');
 // Simulate a source availability correction after publication. The Memory snapshot stays immutable.
 f.db.prepare("UPDATE contexts SET created_at='2026-03-01T00:00:00.000Z' WHERE context_id=?").run(f.ctxRef.context_id);
 const result=await f.search('2026-02-15T00:00:00.000Z','旧型方案');
 expect(result).toMatchObject({status:'PARTIAL',data:{hits:[{snapshot:{version:1},sources:[{marker:'[S1]',resolution:{status:'FOUND'}},{marker:'[S2]',resolution:{status:'UNAVAILABLE_AS_OF'}}]}],diagnostics:{source_unavailable_count:1}}});
 if(result.status!=='PARTIAL')throw new Error('partial');expect(JSON.stringify(result.data.hits[0]?.sources[1])).not.toContain('虚构人工观察证据');
});

it('rejects a source reattached to another company and a broken historical chain',async()=>{
 const f=await fixture();f.db.prepare("UPDATE contexts SET company_id='other' WHERE context_id=?").run(f.ctxRef.type==='context_message'?f.ctxRef.context_id:'');
 expect(await f.search('2026-02-15T00:00:00.000Z','旧型方案')).toMatchObject({status:'FORBIDDEN'});
 f.db.exec('DELETE FROM memory_events');
 expect(await f.search('2026-02-15T00:00:00.000Z','旧型方案')).toMatchObject({status:'ERROR',error:{code:'MISSING_SNAPSHOT'}});
});

it('rejects cross-Memory publication-clock regression for historical search',async()=>{
 const f=await fixture();at('2026-01-15T00:00:00.000Z');
 expect(await f.store.commitMemory({...header,operation_id:'earlier-second',retrieval_status:'NO_MATCH',proposal:{...f.proposed,proposed_memory:{...f.proposed.proposed_memory,body:'另一历史事项 [S1] [S2]'}}})).toMatchObject({data:{version:1}});
 expect(await f.search('2026-02-15T00:00:00.000Z','旧型方案')).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});

it('refuses unaudited legacy publication times and enforces the trusted read permission',async()=>{
 const f=await fixture();const as_of='2026-02-15T00:00:00.000Z';
 const parsed=await new RetrievalFilterBuilder().buildRetrievalFilter({...header,mode:'read',read_scope:'history',as_of,query_text:'旧型方案',explicit_conditions:{}});if(parsed.status!=='OK')throw new Error('filter');
 expect(await f.store.recallHistoricalCandidates({...header,auth:{...auth,capabilities:['write']},filter:parsed.data})).toMatchObject({status:'FORBIDDEN'});
 f.db.exec("UPDATE memory_operations SET publication_scheme='legacy_v004' WHERE operation_id='add'");
 expect(await f.search(as_of,'旧型方案')).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});

it('keeps historical selection and evidence coherent while a Writer waits on the same gate',async()=>{
 const f=await fixture();const original=(Reflect.get(f.store,'source') as (company:string,ref:c.SourceRef,asOf:string|null)=>Promise<unknown>).bind(f.store);
 let entered!:()=>void,release!:()=>void;const reached=new Promise<void>(r=>entered=r),waiting=new Promise<void>(r=>release=r);
 vi.spyOn(f.store as unknown as {source:typeof original},'source').mockImplementation(async(company,ref,asOf)=>{entered();await waiting;return original(company,ref,asOf);});
 const search=f.search('2026-02-15T00:00:00.000Z','旧型方案');await reached;
 at('2026-03-01T00:00:00.000Z');let published=false;const write=f.update('queued',1,'新型方案 [S1] 人工观察 [S2]',['2024','2025']).then(value=>{published=true;return value;});
 await Promise.resolve();expect(published).toBe(false);release();
 expect(await search).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:1}}]}});
 expect(await write).toMatchObject({data:{version:2}});
 expect(await f.search('2026-03-15T00:00:00.000Z','新型方案')).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:2}}]}});
});
