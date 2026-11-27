import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceStorage } from '../../src/storage/source-store.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { temporaryDirectory } from '../storage/temp-dir.js';
import * as c from '../../src/domain/contracts.js';

const stores:SourceStorage[]=[];
afterEach(()=>{stores.splice(0).forEach(s=>s.close());vi.useRealTimers();});
const auth:c.AuthContext={principal_id:'tester',actor_type:'human',authorized_company_ids:['cmp'],capabilities:['read','write']};
const header={request_id:'req',subject:{type:'company' as const,id:'cmp'},auth};
function filter(conditions:c.RetrievalFilter['conditional_filters']={},as_of:string|null=null):c.RetrievalFilter {
 return c.retrievalFilterSchema.parse({mode:'read',company_id:'cmp',query_text:'',hard_filters:{company_id:'cmp'},conditional_filters:conditions,soft_filters:{},condition_origins:Object.keys(conditions).map(field=>({field,origin:'business',explicit:true})),as_of,read_scope:'focused'});
}
async function setup(){
 const root=await temporaryDirectory('retrieval-r1-');const db=openStorageDatabase(join(root,'memory.db'));
 db.exec("INSERT INTO companies VALUES('cmp','synthetic','[]','2026','2026'); INSERT INTO companies VALUES('other','other','[]','2026','2026')");
 const store=await SourceStorage.open(root,db);stores.push(store);
 const context=await store.appendContext({...header,operation_id:'context',session_id:'session',source_type:'research_record',messages:[{message_id:'msg',role:'user',body:'synthetic evidence',source_refs:[],occurred_at:'2026-01-01T00:00:00.000Z'}]});
 if(context.status!=='OK')throw new Error('context');
 const ref={type:'context_message' as const,context_id:context.data.context_id,message_id:'msg'};
 const add=async(operation_id:string,content:Partial<c.CandidateMemory>={})=>{
  const result=await store.commitMemory({...header,operation_id,retrieval_status:'NO_MATCH',proposal:{action:'ADD',subtype:'new',target_memory_id:null,expected_version:null,change_reason:'synthetic',evidence_refs:[ref],proposed_memory:{memory_category:'company_profile',memory_type:'company_fact',topic_key:'main_business',title:'synthetic',body:'Synthetic [S1]',source_refs:[ref],related_memory_ids:[],...content}}});
  if(result.status!=='PARTIAL'||result.data.outcome==='skipped')throw new Error('ADD');return result.data.memory_id;
 };
 return {root,db,store,add,ref};
}
it('selects real historical versions before lifecycle filters without changing history',async()=>{
 const {store,db,add,ref}=await setup();vi.useFakeTimers();vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));const id=await add('one');
 vi.setSystemTime(new Date('2027-01-03T00:00:00Z'));
 await store.commitMemory({...header,operation_id:'invalidate',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:id,expected_version:1,change_reason:'withdraw',evidence_refs:[ref]}});
 const before=db.prepare('SELECT * FROM memory_events').all();
 expect(await store.selectRetrievalCandidates({...header,filter:filter({lifecycle_status:['active']},'2027-01-04T00:00:00.000Z')})).toMatchObject({status:'OK',data:{snapshots:[]}});
 const old=await store.selectRetrievalCandidates({...header,filter:filter({lifecycle_status:['active']},'2027-01-02T00:00:00.000Z')});
 expect(old).toMatchObject({status:'OK',data:{snapshots:[{memory_id:id,version:1}]}});
 expect(await store.selectRetrievalCandidates({...header,filter:filter({lifecycle_status:['active']})})).toMatchObject({status:'OK',data:{snapshots:[]}});
 expect(db.prepare('SELECT * FROM memory_events').all()).toEqual(before);
});
it('enforces company/auth/User gates and parameterized conditions, without applying soft preferences',async()=>{
 const {store,add}=await setup();await add('one');
 expect(await store.selectRetrievalCandidates({...header,auth:{...auth,capabilities:[]},filter:filter()})).toMatchObject({status:'FORBIDDEN'});
 expect(await Reflect.apply(store.selectRetrievalCandidates,store,[{...header,subject:{type:'user',id:'u'},filter:{}}])).toMatchObject({status:'UNSUPPORTED_SUBJECT'});
 expect(await store.selectRetrievalCandidates({...header,filter:{...filter(),company_id:'other',hard_filters:{company_id:'other'}}})).toMatchObject({status:'INVALID_INPUT'});
 const soft={...filter(),soft_filters:{topic_keys:['ownership']},condition_origins:[{field:'topic_keys' as const,origin:'rule' as const,explicit:false}]};
 expect(await store.selectRetrievalCandidates({...header,filter:soft})).toMatchObject({status:'OK',data:{snapshots:[{version:1}]}});
 expect(await store.selectRetrievalCandidates({...header,filter:{...filter(),conditional_filters:{subject_keys:["x' OR 1=1 --"]},condition_origins:[{field:"subject_keys",origin:"user",explicit:true}]}})).toMatchObject({status:'INVALID_INPUT'});
});
it('filters report sets and event precision intervals with real SQLite',async()=>{
 const {store,add}=await setup();
 const finance=await add('finance',{memory_category:'financial_characteristics',topic_key:'profitability',report_periods:['2024','2025Q1']});
 const event=await add('event',{memory_category:'major_event',memory_type:'event',topic_key:'major_contract_project',event_time:'2025-02'});
 expect(await store.selectRetrievalCandidates({...header,filter:filter({report_periods:['2025Q1']})})).toMatchObject({status:'OK',data:{snapshots:[{memory_id:finance}]}});
 expect(await store.selectRetrievalCandidates({...header,filter:filter({event_from:'2025-02-15',event_to:'2025-02-16'})})).toMatchObject({status:'OK',data:{snapshots:[{memory_id:event}]}});
 expect(await store.selectRetrievalCandidates({...header,filter:filter({event_from:'2025-03'})})).toMatchObject({status:'OK',data:{snapshots:[]}});
});
it('does not turn damaged authority into an empty candidate set',async()=>{
 const {root,db,store,add}=await setup();await add('one');const row=db.prepare('SELECT file_path FROM memories').get()!;
 await writeFile(join(root,String(row.file_path)),'damaged');
 expect(await store.selectRetrievalCandidates({...header,filter:filter({topic_keys:['ownership']})})).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
});
it('rejects cross-Memory clock regression for historical selection without changing Writer',async()=>{
 const {store,add}=await setup();vi.useFakeTimers();vi.setSystemTime(new Date('2027-02-03T00:00:00Z'));await add('later');
 vi.setSystemTime(new Date('2027-02-01T00:00:00Z'));await add('backwards');
 expect(await store.selectRetrievalCandidates({...header,filter:filter({},'2027-02-02T00:00:00.000Z')})).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
 expect(await store.selectRetrievalCandidates({...header,filter:filter()})).toMatchObject({status:'OK',data:{snapshots:expect.any(Array)}});
});

it('uses whitelist parameterized SQL and checks the existing B-tree plan',async()=>{
 const {compileMetadataSelection}=await import('../../src/retrieval/metadata-sql.js');
 const {db,store,add}=await setup();const id=await add('one',{subject_key:'group1'});
 const conditions:c.RetrievalFilter['conditional_filters']={memory_ids:[id],memory_categories:['company_profile'],memory_types:['company_fact'],topic_keys:['main_business','ownership'],subject_keys:['group1'],lifecycle_status:['active'],verification_status:['unverified']};
 const selection=compileMetadataSelection({...filter(conditions),query_text:"' OR 1=1 --"});
 expect(selection.sql).not.toContain(id);expect(selection.sql).not.toContain('group1');expect(selection.sql).not.toContain('OR 1=1');
 expect(selection.params).toContain('group1');
 expect(await store.selectRetrievalCandidates({...header,filter:filter(conditions)})).toMatchObject({status:'OK',data:{snapshots:[{memory_id:id}]}});
 const plan=compileMetadataSelection(filter({lifecycle_status:['active'],memory_categories:['company_profile'],topic_keys:['main_business']}));
 expect(JSON.stringify(db.prepare('EXPLAIN QUERY PLAN '+plan.sql).all(...plan.params))).toMatch(/SEARCH memories USING INDEX .*company_id=/);
 expect(await store.selectRetrievalCandidates({...header,filter:filter({verification_status:['verified']})})).toMatchObject({status:'OK',data:{snapshots:[]}});
});

it('shares the Storage serial barrier with concurrent publication and preserves SQL snapshots',async()=>{
 const {store,db,add,ref}=await setup();const id=await add('one');
 const file=db.prepare('SELECT file_path FROM memories WHERE memory_id=?').get(id)!;
 const {readFile}=await import('node:fs/promises');
 // Queue selection before and after Writer on the same service; no lock is bypassed.
 const before=store.selectRetrievalCandidates({...header,filter:filter()});
 const change=store.commitMemory({...header,operation_id:'withdraw',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:id,expected_version:1,change_reason:'withdraw',evidence_refs:[ref]}});
 const after=store.selectRetrievalCandidates({...header,filter:filter({lifecycle_status:['invalidated']})});
 expect(await before).toMatchObject({status:'OK',data:{snapshots:[{version:1}]}});
 expect(await change).toMatchObject({status:'PARTIAL',data:{version:2}});
 expect(await after).toMatchObject({status:'OK',data:{snapshots:[{version:2}]}});
 const original=await readFile(join(store.root,String(file.file_path)));
 const history=db.prepare('SELECT snapshot_json FROM memory_events ORDER BY to_version').all();
 await store.selectRetrievalCandidates({...header,filter:filter()});
 expect(await readFile(join(store.root,String(file.file_path)))).toEqual(original);
 expect(db.prepare('SELECT snapshot_json FROM memory_events ORDER BY to_version').all()).toEqual(history);
});

it('skips genuinely not-yet-created memories at as_of without hiding earlier matches',async()=>{
 const {store,add}=await setup();vi.useFakeTimers();vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));const earlier=await add('earlier');
 vi.setSystemTime(new Date('2027-03-03T00:00:00Z'));await add('future');
 expect(await store.selectRetrievalCandidates({...header,filter:filter({},'2027-03-02T00:00:00.000Z')})).toMatchObject({status:'OK',data:{snapshots:[{memory_id:earlier}]}});
 expect(await store.selectRetrievalCandidates({...header,filter:filter({},'2027-02-28T00:00:00.000Z')})).toMatchObject({status:'OK',data:{snapshots:[]}});
});

it('preserves maximum-year, cross-year and leap-day half-open intervals in real SQLite',async()=>{
 const {store,add}=await setup();
 const event=(op:string,time:string)=>add(op,{memory_category:'major_event',memory_type:'event',topic_key:'major_contract_project',event_time:time});
 const maximum=await Promise.all(['9999','9999-12','9999-12-31'].map((time,i)=>event('max'+i,time)));
 const leap=await event('leap','2024-02');await event('prior','2023-12-31');const next=await event('next','2024-01-01');
 const result=await store.selectRetrievalCandidates({...header,filter:filter({event_from:'9999-12-31',event_to:'9999-12-31'})});
 if(result.status!=='OK')throw new Error('selection');
 expect(result.data.snapshots.map(s=>s.memory_id).sort()).toEqual(maximum.sort());
 const historic=await store.selectRetrievalCandidates({...header,filter:filter({event_from:'9999',event_to:'9999'},'2030-01-01T00:00:00.000Z')});
 if(historic.status!=='OK')throw new Error('historical selection');
 expect(historic.data.snapshots.map(s=>s.memory_id).sort()).toEqual(maximum.sort());
 expect(await store.selectRetrievalCandidates({...header,filter:filter({event_from:'2024-02-29',event_to:'2024-02-29'})})).toMatchObject({status:'OK',data:{snapshots:[{memory_id:leap}]}});
 expect(await store.selectRetrievalCandidates({...header,filter:filter({event_from:'2024-01-01',event_to:'2024-01-01'})})).toMatchObject({status:'OK',data:{snapshots:[{memory_id:next}]}});
 expect(await store.selectRetrievalCandidates({...header,filter:filter({event_from:'2024-03-01',event_to:'2024-03-01'})})).toMatchObject({status:'OK',data:{snapshots:[]}});
});

it('applies explicit natural-language report periods to real Memory candidates',async()=>{
 const {RetrievalFilterBuilder}=await import('../../src/retrieval/filter-builder.js');
 const {store,add}=await setup();
 const old=await add('cash2024',{memory_category:'financial_characteristics',topic_key:'cash_flow',report_periods:['2024']});
 const recent=await add('cash2025',{memory_category:'financial_characteristics',topic_key:'cash_flow',report_periods:['2025']});
 const builder=new RetrievalFilterBuilder();
 for(const [query_text,id] of [['2024年度现金流',old],['2025年度现金流',recent]] as const){
  const built=await builder.buildRetrievalFilter({...header,query_text,mode:'read',explicit_conditions:{},as_of:null,read_scope:'focused'});
  if(built.status!=='OK')throw new Error('filter');
  expect(await store.selectRetrievalCandidates({...header,filter:built.data})).toMatchObject({status:'OK',data:{snapshots:[{memory_id:id}]}});
 }
});
