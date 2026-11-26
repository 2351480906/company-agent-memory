import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceStorage } from '../../src/storage/source-store.js';
import * as files from '../../src/storage/source-files.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { commitMemoryResultSchema, getMemoryResultSchema } from '../../src/domain/contracts.js';
import { auth } from '../fixtures/contracts.js';
import { temporaryDirectory } from './temp-dir.js';
import type { StateApprover } from '../../src/storage/memory-store.js';
const stores: SourceStorage[]=[];
afterEach(()=>{for(const store of stores.splice(0))store.close();vi.restoreAllMocks();});
const header={request_id:'req',subject:{type:'company' as const,id:'cmp_001'},auth};
async function setup(approveStates?:StateApprover){
 const root=await temporaryDirectory('memory-writer-'); const db=openStorageDatabase(join(root,'memory.db'));
 db.exec("INSERT INTO companies VALUES('cmp_001','synthetic','[]','2026','2026'); INSERT INTO companies VALUES('cmp_002','other','[]','2026','2026')");
 const store=await SourceStorage.open(root,db,approveStates?{approveStates}:{});stores.push(store);
 const src=await store.appendContext({...header,operation_id:'op_src',session_id:'s',source_type:'research_record',messages:[{message_id:'msg',role:'user',body:'synthetic robotics company',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});
 if(src.status!=='OK')throw new Error('Expected source');
 const ref={type:'context_message' as const,context_id:src.data.context_id,message_id:'msg'};
 const proposal={action:'ADD' as const,subtype:'new' as const,target_memory_id:null,expected_version:null,change_reason:'synthetic',evidence_refs:[ref],proposed_memory:{memory_category:'company_profile' as const,memory_type:'company_fact' as const,topic_key:'main_business',title:'Business',body:'Synthetic robotics company.[S1]',source_refs:[ref],related_memory_ids:[]}};
 const input={...header,operation_id:'op_add',retrieval_status:'NO_MATCH' as const,proposal};return {root,db,store,input,ref};
}
describe('formal Memory publication and history',()=>{
 it('publishes real ADD and replays without new events',async()=>{
  const {store,db,input}=await setup();const first=await store.commitMemory(input);
  expect(commitMemoryResultSchema.safeParse(first).success).toBe(true);
  expect(first).toMatchObject({status:'PARTIAL',data:{version:1,publication:'published',recovery:'indexes_pending'}});
  if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('Expected ADD');
  const read=await store.getMemory({...header,memory_id:first.data.memory_id});expect(getMemoryResultSchema.safeParse(read).success).toBe(true);
  expect(read).toMatchObject({status:'OK',data:{snapshot:{metadata:{verification_status:'unverified'},body:input.proposal.proposed_memory.body}}});
  expect(await store.commitMemory(input)).toMatchObject({status:'PARTIAL',data:{outcome:'replayed',version:1}});
  expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(1);
 });
 it('maintains versions, precise history, stale-version conflicts and old replay',async()=>{
  const {store,db,input}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const memory_id=first.data.memory_id;const old=await store.getMemory({...header,memory_id});if(old.status!=='OK')throw new Error('read');
  const update={...input,operation_id:'op_update',retrieval_status:'OK' as const,proposal:{...input.proposal,action:'UPDATE' as const,subtype:'refine' as const,target_memory_id:memory_id,expected_version:1,proposed_memory:{...input.proposal.proposed_memory,body:'Synthetic robots and software.[S1]'}}};
  expect(await store.commitMemory(update)).toMatchObject({status:'PARTIAL',data:{version:2}});
  expect(await store.getMemory({...header,memory_id,version:1})).toMatchObject({status:'OK',data:{is_current:false,snapshot:{version:1,body:input.proposal.proposed_memory.body}}});
  expect(await store.getMemory({...header,memory_id,as_of:old.data.snapshot.changed_at})).toMatchObject({status:'OK',data:{snapshot:{version:1}}});
  expect(await store.commitMemory({...update,operation_id:'stale'})).toMatchObject({status:'ERROR',error:{code:'VERSION_CONFLICT'}});
  expect(await store.commitMemory(input)).toMatchObject({status:'PARTIAL',data:{version:1,outcome:'replayed'}});
  expect(db.prepare('SELECT version FROM memories').get()?.version).toBe(2);
 });
 it('records SKIP without a Memory or Event',async()=>{
  const {store,db,input}=await setup();const skip={...input,proposal:{action:'SKIP' as const,subtype:'low_value' as const,target_memory_id:null,expected_version:null,change_reason:'low value',evidence_refs:[]}};
  expect(await store.commitMemory(skip)).toMatchObject({status:'OK',data:{outcome:'skipped',replayed:false}});
  expect(await store.commitMemory(skip)).toMatchObject({status:'OK',data:{outcome:'skipped',replayed:true}});
  expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(0);
 });
 it('rejects unauthorized subjects, unavailable evidence, incomplete retrieval and unapproved status',async()=>{
  const {store,input,ref}=await setup();
  expect(await Reflect.apply(store.commitMemory,store,[{...input,subject:{type:'user',id:'usr'}}])).toMatchObject({status:'UNSUPPORTED_SUBJECT'});
  expect(await store.commitMemory({...input,auth:{...auth,capabilities:['read']}})).toMatchObject({status:'FORBIDDEN'});
  expect(await store.commitMemory({...input,retrieval_status:'PARTIAL'})).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.commitMemory({...input,proposal:{...input.proposal,evidence_refs:[{type:'context_message',context_id:'missing',message_id:'missing'}]}})).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.commitMemory({...input,proposal:{...input.proposal,status_suggestions:{origin:'update',verification_status:'verified',reason:'model',evidence_refs:[ref]}}})).toMatchObject({status:'INVALID_INPUT'});
 });
 it('recovers a committed event after failed file materialization',async()=>{
  const {store,db,input,root}=await setup();const fault=vi.spyOn(files,'materializeFile').mockRejectedValueOnce(new Error('failure'));
  expect(await store.commitMemory(input)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
  expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(1);
  fault.mockRestore();store.close();const reopened=await SourceStorage.open(root,openStorageDatabase(join(root,'memory.db')));stores.push(reopened);
  expect(await reopened.commitMemory(input)).toMatchObject({status:'PARTIAL',data:{outcome:'replayed',version:1}});
 });
 it('reports damaged current files and missing snapshots',async()=>{
  const {store,db,input,root}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const file=db.prepare('SELECT file_path FROM memories').get()?.file_path as string;await writeFile(join(root,file),'damaged');
  expect(await store.getMemory({...header,memory_id:first.data.memory_id})).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
  db.exec('DELETE FROM memory_events');expect(await store.getMemory({...header,memory_id:first.data.memory_id,version:1})).toMatchObject({status:'ERROR',error:{code:'MISSING_SNAPSHOT'}});
 });
 it('records dispute and invalidation as separate formal version events',async()=>{
  const {store,db,input}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const memory_id=first.data.memory_id;
  expect(await store.commitMemory({...input,operation_id:'dispute',retrieval_status:'OK',proposal:{...input.proposal,action:'FLAG_DISPUTE',subtype:'conflict',target_memory_id:memory_id,expected_version:1}})).toMatchObject({status:'PARTIAL',data:{version:2}});
  expect(await store.getMemory({...header,memory_id})).toMatchObject({status:'OK',data:{snapshot:{metadata:{verification_status:'disputed',lifecycle_status:'active'}}}});
  expect(await store.commitMemory({...input,operation_id:'invalidate',retrieval_status:'OK',proposal:{action:'INVALIDATE',subtype:'invalid',target_memory_id:memory_id,expected_version:2,change_reason:'synthetic',evidence_refs:input.proposal.evidence_refs}})).toMatchObject({status:'PARTIAL',data:{version:3}});
  expect(await store.getMemory({...header,memory_id})).toMatchObject({status:'OK',data:{snapshot:{metadata:{verification_status:'disputed',lifecycle_status:'invalidated'}}}});
  expect(db.prepare('SELECT action,subtype FROM memory_events ORDER BY to_version').all().map(row=>[row.action,row.subtype])).toEqual([['ADD','new'],['FLAG_DISPUTE','conflict'],['INVALIDATE','invalid']]);
 });
 it('uses only the injected trusted approver and provides real evidence',async()=>{
  const approve:StateApprover=vi.fn(({proposal,evidence})=>{
   expect(evidence[0]?.text).toBe('synthetic robotics company');
   if(!('status_suggestions' in proposal))throw new Error('No suggestion');
   return {verification_status:proposal.status_suggestions?.verification_status};
  });
  const {store,input,ref}=await setup(approve);
  const confirmed={...input,proposal:{...input.proposal,status_suggestions:{origin:'update' as const,verification_status:'verified' as const,reason:'trusted policy test',evidence_refs:[ref]}}};
  const first=await store.commitMemory(confirmed);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  expect(await store.getMemory({...header,memory_id:first.data.memory_id})).toMatchObject({status:'OK',data:{snapshot:{metadata:{verification_status:'verified'}}}});
  expect(approve).toHaveBeenCalledTimes(1);await store.commitMemory(confirmed);expect(approve).toHaveBeenCalledTimes(1);
 });
 it('rejects cross-company sources and associations and preserves no-match semantics',async()=>{
  const {store,input,ref}=await setup();
  expect(await store.getMemory({...header,memory_id:'missing'})).toMatchObject({status:'NO_MATCH'});
  expect(await store.commitMemory({...input,proposal:{...input.proposal,proposed_memory:{...input.proposal.proposed_memory,related_memory_ids:['missing']}}})).toMatchObject({status:'NO_MATCH'});
  const other={...input,subject:{type:'company' as const,id:'cmp_002'},auth:{...auth,authorized_company_ids:['cmp_002']}};
  expect(await store.commitMemory(other)).toMatchObject({status:'FORBIDDEN'});
  const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  expect(await store.getMemory({...header,subject:other.subject,auth:other.auth,memory_id:first.data.memory_id})).toMatchObject({status:'FORBIDDEN'});
  expect(await store.getMemory({...header,memory_id:first.data.memory_id,as_of:'2020-01-01T00:00:00.000Z'})).toMatchObject({status:'NO_MATCH'});
  expect(await store.commitMemory({...input,operation_id:'risk',proposal:{...input.proposal,proposed_memory:{...input.proposal.proposed_memory,memory_category:'tracking_issue',memory_type:'risk',topic_key:'regulatory_attention'}}})).toMatchObject({status:'INVALID_INPUT'});
 });
 it('serializes competing version proposals so exactly one succeeds',async()=>{
  const {store,input,db}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const update={...input,retrieval_status:'OK' as const,proposal:{...input.proposal,action:'UPDATE' as const,subtype:'refine' as const,target_memory_id:first.data.memory_id,expected_version:1}};
  const results=await Promise.all(['u1','u2'].map(operation_id=>store.commitMemory({...update,operation_id})));
  expect(results.map(result=>result.status)).toEqual(['PARTIAL','ERROR']);
  expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(2);
 });
 it('does not bypass independent-risk admission by reclassifying an existing Memory',async()=>{
  const {store,input}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  expect(await store.commitMemory({...input,operation_id:'reclassify',retrieval_status:'OK',proposal:{...input.proposal,action:'UPDATE',subtype:'correct',target_memory_id:first.data.memory_id,expected_version:1,proposed_memory:{...input.proposal.proposed_memory,memory_category:'tracking_issue',memory_type:'risk',topic_key:'regulatory_attention'}}})).toMatchObject({status:'INVALID_INPUT'});
 });
 it('recovers an interrupted UPDATE and retains both before and after snapshots',async()=>{
  const {store,db,input}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const memory_id=first.data.memory_id;
  const update={...input,operation_id:'update_failure',retrieval_status:'OK' as const,proposal:{...input.proposal,action:'UPDATE' as const,subtype:'refine' as const,target_memory_id:memory_id,expected_version:1,proposed_memory:{...input.proposal.proposed_memory,body:'Synthetic update.[S1]'}}};
  const fault=vi.spyOn(files,'materializeFile').mockRejectedValueOnce(new Error('UPDATE failure'));
  expect(await store.commitMemory(update)).toMatchObject({status:'ERROR'});fault.mockRestore();
  expect(await store.getMemory({...header,memory_id})).toMatchObject({status:'OK',data:{snapshot:{version:2,body:'Synthetic update.[S1]'}}});
  expect(await store.getMemory({...header,memory_id,version:1})).toMatchObject({status:'OK',data:{snapshot:{body:input.proposal.proposed_memory.body}}});
  expect(await store.commitMemory(update)).toMatchObject({status:'PARTIAL',data:{version:2,outcome:'replayed'}});
  expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(2);
 });
 it('admits an independent risk only with explicit trusted approval',async()=>{
  const {store,input,ref}=await setup(()=>({independent_risk_approved:true,risk_status:'under_review',tracking_status:'waiting',status_as_of:'2026-01-01'}));
  const first=await store.commitMemory({...input,proposal:{...input.proposal,proposed_memory:{...input.proposal.proposed_memory,memory_category:'tracking_issue',memory_type:'risk',topic_key:'regulatory_attention'},status_suggestions:{origin:'update',risk_status:'under_review',tracking_status:'waiting',status_as_of:'2026-01-01',reason:'synthetic trusted review',evidence_refs:[ref]}}});
  if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('Expected approved risk');
  expect(await store.getMemory({...header,memory_id:first.data.memory_id})).toMatchObject({status:'OK',data:{snapshot:{metadata:{risk_status:'under_review',tracking_status:'waiting',verification_status:'unverified',lifecycle_status:'active'}}}});
 });
 it('does not replay a successful Memory receipt after its evidence file is destroyed',async()=>{
  const {store,db,input,root}=await setup();
  expect(await store.commitMemory(input)).toMatchObject({status:'PARTIAL'});
  const path=db.prepare('SELECT file_path FROM contexts').get()?.file_path as string;
  await writeFile(join(root,path),'destroyed source');
  expect(await store.commitMemory(input)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
  expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(1);
 });
});
