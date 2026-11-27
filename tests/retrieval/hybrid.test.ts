import {IndexManager} from '../../src/storage/indexes.js';
import {RetrievalFilterBuilder} from '../../src/retrieval/filter-builder.js';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {afterEach,expect,it,vi} from 'vitest';
import * as c from '../../src/domain/contracts.js';
import {SourceStorage} from '../../src/storage/source-store.js';
import {openStorageDatabase} from '../../src/storage/database.js';
import {temporaryDirectory} from '../storage/temp-dir.js';
import {encodeEmbedding} from '../../src/storage/embeddings.js';
import type {EmbeddingDescriptor,EmbeddingProvider} from '../../src/providers/embedding.js';
const stores:SourceStorage[]=[];afterEach(()=>{stores.splice(0).forEach(s=>s.close());vi.restoreAllMocks();});
const descriptor:EmbeddingDescriptor={model:'Qwen/Qwen3-Embedding-0.6B',revision:'a'.repeat(40),runtime:'test-only',dimensions:2,document_recipe:'qwen3-document-plain-v1',query_recipe:'qwen3-query-instruct-v1'};
class Controlled implements EmbeddingProvider {
 readonly descriptor=descriptor;fail=false;calls:string[][]=[];
 async embed(texts:readonly string[]):Promise<number[][]>{this.calls.push([...texts]);if(this.fail)throw new Error('test offline');return texts.map(t=>t.startsWith('<Instruct>')?[1,0]:t.includes('vertical')?[0,1]:[1,0]);}
}
const auth:c.AuthContext={principal_id:'p',actor_type:'human',authorized_company_ids:['cmp','other'],capabilities:['read','write','rebuild_indexes']};
const header={request_id:'r',subject:{type:'company' as const,id:'cmp'},auth};
function filter(conditions:c.RetrievalFilter['conditional_filters']={},query_text='机器人'):c.RetrievalFilter{return c.retrievalFilterSchema.parse({mode:'read',company_id:'cmp',query_text,hard_filters:{company_id:'cmp'},conditional_filters:conditions,soft_filters:{},condition_origins:Object.keys(conditions).map(field=>({field,origin:'business',explicit:true})),as_of:null,read_scope:'focused'});}
async function setup(){const root=await temporaryDirectory('r2-');const db=openStorageDatabase(join(root,'memory.db'));db.exec("INSERT INTO companies VALUES('cmp','示例机器人','[]','2026','2026'); INSERT INTO companies VALUES('other','other','[]','2026','2026')");const provider=new Controlled();
 const store=await SourceStorage.open(root,db,{embeddingProvider:provider,retrieval:{keyword_top_k:1,vector_top_k:1,top_k:1}});stores.push(store);
 const refs=new Map<string,c.SourceRef>();
 for(const company of ['cmp','other']){const res=await store.appendContext({...header,subject:{type:'company',id:company},operation_id:company+'ctx',session_id:'s',source_type:'research_record',messages:[{message_id:'m',role:'user',body:'synthetic evidence',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});if(res.status!=='OK')throw new Error('source');refs.set(company,{type:'context_message',context_id:res.data.context_id,message_id:'m'});}
 const add=async(op:string,body='机器人 horizontal [S1]',topic:c.TopicKey='main_business',company='cmp',period?:string)=>{const ref=refs.get(company)!;const financial=topic==='cash_flow';const proposal:c.UpdateProposal={action:'ADD',subtype:'new',target_memory_id:null,expected_version:null,change_reason:'synthetic',evidence_refs:[ref],proposed_memory:{memory_category:financial?'financial_characteristics':'company_profile',memory_type:'company_fact',topic_key:topic,title:financial?'现金流':'机器人',body,source_refs:[ref],related_memory_ids:[],...(period?{report_periods:[period]}:{})}};const res=await store.commitMemory({...header,subject:{type:'company',id:company},operation_id:op,retrieval_status:'NO_MATCH',proposal});if(res.status!=='OK'||res.data.outcome==='skipped')throw new Error(JSON.stringify(res));return {id:res.data.memory_id,proposal};};
 return {root,db,provider,store,add};}
async function parsedFilter(query_text:string):Promise<c.RetrievalFilter>{const result=await new RetrievalFilterBuilder().buildRetrievalFilter({...header,query_text,mode:'read',explicit_conditions:{},as_of:null,read_scope:'focused'});if(result.status!=='OK')throw new Error(JSON.stringify(result));return result.data;}
it('recalls only the filtered cash-flow period using FTS when the Provider is unavailable',async()=>{
 const {store,provider,add,db,root}=await setup();const old=await add('period-2024','资金净流入改善 [S1]','cash_flow','cmp','2024');await add('period-2025','资金净流入下降 [S1]','cash_flow','cmp','2025');
 const selected=await parsedFilter('主题:现金流 报告期:2024');const original=structuredClone(selected);const events=db.prepare('SELECT * FROM memory_events ORDER BY rowid').all();const path=String(db.prepare('SELECT file_path FROM memories WHERE memory_id=?').get(old.id)?.file_path);const bytes=await readFile(join(root,path));provider.fail=true;
 const result=await store.recallCurrentCandidates({...header,filter:selected});
 expect(result).toMatchObject({status:'PARTIAL',data:{diagnostics:{candidate_count:1,keyword:{state:'complete'},vector:{code:'MODEL_UNAVAILABLE'}},hits:[{snapshot:{memory_id:old.id},scores:{bm25:expect.any(Number)}}]}});
 expect(selected).toEqual(original);expect(selected.query_text).toBe('主题:现金流 报告期:2024');expect(db.prepare('SELECT * FROM memory_events ORDER BY rowid').all()).toEqual(events);expect(await readFile(join(root,path))).toEqual(bytes);
});
it('retains free prose beside controlled conditions for both recall routes without re-embedding Memories',async()=>{
 const {store,provider,add}=await setup();const good=await add('mixed-2024','经营活动净流入改善 [S1]','cash_flow','cmp','2024');await add('mixed-2025','经营活动净流入改善 [S1]','cash_flow','cmp','2025');
 const before=provider.calls.length;const selected=await parsedFilter('经营活动 主题:现金流 报告期:2024');const result=await store.recallCurrentCandidates({...header,filter:selected});
 expect(result).toMatchObject({status:'OK',data:{diagnostics:{candidate_count:1},hits:[{snapshot:{memory_id:good.id},scores:{bm25:expect.any(Number)}}]}});
 expect(provider.calls.slice(before)).toEqual([['<Instruct>: Given a company research query, retrieve relevant company memory passages that answer the query\n<Query>: 经营活动']]);
});
it('does not invent a ranking for period-only queries but retains a trusted exact ID',async()=>{
 const {store,provider,add}=await setup();const good=await add('only-2024','经营活动净流入改善 [S1]','cash_flow','cmp','2024');const before=provider.calls.length;
 const period=await parsedFilter('报告期:2024');expect(await store.recallCurrentCandidates({...header,filter:period})).toMatchObject({status:'ERROR',error:{code:'SOURCE_UNAVAILABLE'}});
 const exact=await parsedFilter(`报告期:2024 记忆ID:${good.id}`);expect(await store.recallCurrentCandidates({...header,filter:exact})).toMatchObject({status:'PARTIAL',data:{hits:[{snapshot:{memory_id:good.id},exact:true,scores:{rrf:0}}],diagnostics:{keyword:{state:'unavailable'},vector:{state:'unavailable'}}}});
 expect(provider.calls).toHaveLength(before);
});
it('preserves ordinary natural-query encoding and rejects a controlled clause absent from the filter',async()=>{
 const {store,provider,add}=await setup();const good=await add('ordinary');const before=provider.calls.length;
 const ordinary=await parsedFilter('机器人');expect(await store.recallCurrentCandidates({...header,filter:ordinary})).toMatchObject({status:'OK',data:{hits:[{snapshot:{memory_id:good.id}}]}});
 expect(provider.calls.slice(before)).toEqual([['<Instruct>: Given a company research query, retrieve relevant company memory passages that answer the query\n<Query>: 机器人']]);
 const inconsistent=filter({},'主题:现金流');expect(await store.recallCurrentCandidates({...header,filter:inconsistent})).toMatchObject({status:'INVALID_INPUT',error:{code:'INVALID_INPUT'}});
});
it('does not AND multiple exclusive topic labels into a fabricated pure-metadata rank',async()=>{
 const {store,provider,add}=await setup();await add('multi','机器人 horizontal [S1]','main_business');const before=provider.calls.length;
 const selected=await parsedFilter('主题:主营业务,现金流');expect(await store.recallCurrentCandidates({...header,filter:selected})).toMatchObject({status:'ERROR',error:{code:'SOURCE_UNAVAILABLE'}});
 expect(provider.calls).toHaveLength(before);
});
it('filters before either Top-K, isolates companies and only embeds the query',async()=>{
 const {store,add,provider}=await setup();await add('wrong','机器人 horizontal [S1]','ownership');await add('other','机器人 horizontal [S1]','main_business','other');const good=await add('right','机器人 vertical [S1]');const before=provider.calls.length;
 const result=await store.recallCurrentCandidates({...header,filter:filter({topic_keys:['main_business']})});
 expect(result).toMatchObject({status:'OK',data:{hits:[{snapshot:{memory_id:good.id},scores:{cosine:0}}],diagnostics:{candidate_count:1}}});
 expect(provider.calls.slice(before)).toEqual([[expect.stringContaining('<Query>: 机器人')]]);
});
it('preserves all trusted exact IDs beyond Top-K and leaves authority unchanged',async()=>{
 const {store,add,db,root}=await setup();const a=await add('a');const b=await add('b','机器人 vertical [S1]');const events=db.prepare('SELECT * FROM memory_events ORDER BY rowid').all();const path=String(db.prepare('SELECT file_path FROM memories WHERE memory_id=?').get(a.id)?.file_path);const bytes=await readFile(join(root,path));
 const res=await store.recallCurrentCandidates({...header,filter:filter({memory_ids:[a.id,b.id]})});expect(res).toMatchObject({status:'OK',data:{hits:expect.arrayContaining([{snapshot:expect.objectContaining({memory_id:a.id}),scores:expect.any(Object),exact:true},{snapshot:expect.objectContaining({memory_id:b.id}),scores:expect.any(Object),exact:true}])}});
 if(res.status!=='OK')throw new Error('recall');expect(res.data.hits).toHaveLength(2);expect(db.prepare('SELECT * FROM memory_events ORDER BY rowid').all()).toEqual(events);expect(await readFile(join(root,path))).toEqual(bytes);
});
it('reports Provider unavailable as partial FTS, never complete no match',async()=>{
 const {store,add,provider}=await setup();await add('a');provider.fail=true;
 expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'PARTIAL',data:{diagnostics:{vector:{state:'unavailable',code:'MODEL_UNAVAILABLE'},keyword:{state:'complete'}}}});
 expect(await store.recallCurrentCandidates({...header,filter:filter({},'不存在词xyz')})).toMatchObject({status:'PARTIAL',data:{hits:[]}});
});
it('rejects a legal substituted unit vector and distinguishes integrity from missing or binding mismatch',async()=>{
 const {store,db,add}=await setup();await add('a');db.prepare('UPDATE memory_embeddings SET embedding_vector=?').run(encodeEmbedding([0,1]));
 expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'PARTIAL',data:{diagnostics:{vector:{state:'unavailable',reason:expect.stringContaining('integrity_failure')}}}});
 db.exec('DELETE FROM memory_embeddings');expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'PARTIAL',data:{diagnostics:{vector:{reason:expect.stringContaining('missing')}}}});
});
it('keeps real vector results on FTS failure and errors when both routes fail',async()=>{
 const {store,add,db,provider}=await setup();await add('a');db.exec('DROP TABLE memory_fts');
 expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'PARTIAL',data:{hits:[{scores:{cosine:1}}],diagnostics:{keyword:{state:'unavailable'}}}});
 provider.fail=true;expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'ERROR'});
});
it('rejects historical borrowing and respects read authorization',async()=>{
 const {store,add}=await setup();await add('a');expect(await store.recallCurrentCandidates({...header,filter:{...filter(),as_of:'2030-01-01T00:00:00.000Z'}})).toMatchObject({status:'ERROR',error:{code:'SOURCE_UNAVAILABLE'}});
 expect(await store.recallCurrentCandidates({...header,auth:{...auth,capabilities:[]},filter:filter()})).toMatchObject({status:'FORBIDDEN'});
});

it.each([{revision:'b'.repeat(40)},{dimensions:3},{runtime:'different'}])('refuses model binding mismatch %j',async patch=>{
 const {store,root,add}=await setup();await add('a');store.close();
 const alternate:EmbeddingProvider={descriptor:{...descriptor,...patch},embed:async texts=>texts.map(()=>[1,...Array((patch.dimensions??2)-1).fill(0)])};
 const reopened=await SourceStorage.open(root,openStorageDatabase(join(root,'memory.db')),{embeddingProvider:alternate});stores.push(reopened);
 expect(await reopened.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'PARTIAL',data:{diagnostics:{vector:{state:'unavailable',reason:'binding_mismatch'}}}});
});
it('refuses retained V1 indexes after V2 publication, including historical recall',async()=>{
 const {store,add,db}=await setup();const a=await add('a');if(a.proposal.action!=='ADD')throw new Error('fixture');
 const old=await store.getMemory({...header,memory_id:a.id});if(old.status!=='OK')throw new Error('snapshot');
 const indexes=Reflect.get(store,'indexes') as IndexManager;
 const failure=vi.spyOn(indexes,'syncMemory').mockResolvedValue({checked:2,rebuilt:0,available:0,warnings:['test failure'],error:{code:'INCONSISTENT_STORAGE',message:'test'}});
 expect(await store.commitMemory({...header,operation_id:'update',retrieval_status:'OK',proposal:{...a.proposal,action:'UPDATE',subtype:'refine',target_memory_id:a.id,expected_version:1,proposed_memory:{...a.proposal.proposed_memory,body:'changed vertical [S1]'}}})).toMatchObject({status:'PARTIAL',data:{version:2}});failure.mockRestore();
 expect(db.prepare('SELECT memory_version FROM memory_embeddings').get()?.memory_version).toBe(1);
 expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'ERROR'});
 expect(await store.recallCurrentCandidates({...header,filter:{...filter(),as_of:old.data.snapshot.changed_at}})).toMatchObject({status:'ERROR',error:{code:'SOURCE_UNAVAILABLE'}});
});
it('holds the same serial gate while awaiting query embedding and a Writer queues',async()=>{
 const {store,provider,add}=await setup();const a=await add('a');if(a.proposal.action!=='ADD')throw new Error('fixture');
 const original=provider.embed.bind(provider);let enter!:()=>void,release!:()=>void;
 const entered=new Promise<void>(r=>enter=r),waiting=new Promise<void>(r=>release=r);
 vi.spyOn(provider,'embed').mockImplementation(async texts=>{if(texts[0]?.startsWith('<Instruct>')){enter();await waiting;}return original(texts);});
 const search=store.recallCurrentCandidates({...header,filter:filter()});await entered;
 let published=false;const write=store.commitMemory({...header,operation_id:'update',retrieval_status:'OK',proposal:{...a.proposal,action:'UPDATE',subtype:'refine',target_memory_id:a.id,expected_version:1,proposed_memory:{...a.proposal.proposed_memory,body:'changed vertical [S1]'}}}).then(r=>{published=true;return r;});
 await Promise.resolve();expect(published).toBe(false);release();
 expect(await search).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:1}}]}});
 expect(await write).toMatchObject({status:'OK',data:{version:2}});
 expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'OK',data:{hits:[{snapshot:{version:2}}]}});
});
it('reports empty candidates only after complete authority verification and preserves errors',async()=>{
 const {store,add,root,db}=await setup();await add('a');
 expect(await store.recallCurrentCandidates({...header,filter:filter({topic_keys:['ownership']})})).toMatchObject({status:'OK',data:{hits:[],diagnostics:{candidate_count:0}}});
 const {writeFile}=await import('node:fs/promises');await writeFile(join(root,String(db.prepare('SELECT file_path FROM memories').get()?.file_path)),'damaged');
 expect(await store.recallCurrentCandidates({...header,filter:filter({topic_keys:['ownership']})})).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});

it('normalizes a real query response before known-vector inner products',async()=>{
 const {store,provider,add}=await setup();const a=await add('a');const b=await add('b','机器人 vertical [S1]');
 vi.spyOn(provider,'embed').mockResolvedValue([[3,4]]);
 const result=await store.recallCurrentCandidates({...header,filter:filter({memory_ids:[a.id,b.id]})});
 if(result.status!=='OK')throw new Error('recall');
 expect(result.data.hits.find(h=>h.snapshot.memory_id===a.id)?.scores.cosine).toBeCloseTo(0.6);
 expect(result.data.hits.find(h=>h.snapshot.memory_id===b.id)?.scores.cosine).toBeCloseTo(0.8);
});
it('keeps valid vector hits but reports partial coverage when another candidate index is missing',async()=>{
 const {store,db,add}=await setup();const a=await add('a');const b=await add('b');
 db.prepare('DELETE FROM memory_embeddings WHERE memory_id=?').run(b.id);
 const result=await store.recallCurrentCandidates({...header,filter:filter({},'unmatchedxyz')});
 expect(result).toMatchObject({status:'PARTIAL',data:{diagnostics:{candidate_count:2,vector:{state:'partial',missing:[b.id]}}}});
 if(result.status!=='PARTIAL')throw new Error('partial');
 expect(result.data.hits.some(h=>h.snapshot.memory_id===a.id)).toBe(true);
});

it('does not interpret authority disappearing during model IO as NO_MATCH',async()=>{
 const {store,db,provider,add}=await setup();await add('a');
 vi.spyOn(provider,'embed').mockImplementation(async()=>{
  db.exec('DELETE FROM memory_embeddings; DELETE FROM memory_events; DELETE FROM memories');return [[1,0]];
 });
 expect(await store.recallCurrentCandidates({...header,filter:filter()})).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});
