import { join } from 'node:path';
import { writeFile, readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceStorage } from '../../src/storage/source-store.js';
import * as files from '../../src/storage/source-files.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import type * as c from '../../src/domain/contracts.js';
import { commitMemoryResultSchema, getMemoryResultSchema, trackingStatusSchema, riskStatusSchema } from '../../src/domain/contracts.js';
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
  expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(0);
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
 it('cannot inherit verified onto changed content merely by omitting suggestions',async()=>{
  const {store,input,ref}=await setup(({proposal})=>('status_suggestions'in proposal?{verification_status:'verified'}:{}));
  const first=await store.commitMemory({...input,proposal:{...input.proposal,status_suggestions:{origin:'update',verification_status:'verified',reason:'trusted',evidence_refs:[ref]}}});
  if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const update={...input,operation_id:'changed',retrieval_status:'OK' as const,proposal:{...input.proposal,action:'UPDATE' as const,subtype:'correct' as const,target_memory_id:first.data.memory_id,expected_version:1,proposed_memory:{...input.proposal.proposed_memory,body:'An entirely new claim.[S1]'}}};
  expect(await store.commitMemory(update)).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.getMemory({...header,memory_id:first.data.memory_id})).toMatchObject({status:'OK',data:{snapshot:{version:1,metadata:{verification_status:'verified'}}}});
 });
 it('retains verified without substantive changes but requires explicit reconfirmation when facts change',async()=>{
  let reconfirm=false;
  const {store,input,ref}=await setup(({proposal})=>('status_suggestions'in proposal||reconfirm?{verification_status:'verified'}:{}));
  const first=await store.commitMemory({...input,proposal:{...input.proposal,status_suggestions:{origin:'update',verification_status:'verified',reason:'trusted',evidence_refs:[ref]}}});
  if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const proposal={...input.proposal,action:'UPDATE' as const,subtype:'refine' as const,target_memory_id:first.data.memory_id,expected_version:1};
  expect(await store.commitMemory({...input,operation_id:'same',proposal})).toMatchObject({status:'PARTIAL',data:{version:2}});
  reconfirm=true;
  expect(await store.commitMemory({...input,operation_id:'reconfirmed',proposal:{...proposal,expected_version:2,proposed_memory:{...proposal.proposed_memory,body:'New confirmed fact.[S1]'}}})).toMatchObject({status:'PARTIAL',data:{version:3}});
 });
 it('cannot keep resolved risk on new material without reconfirmation',async()=>{
  const {store,input,ref}=await setup(({proposal})=>('status_suggestions'in proposal?{independent_risk_approved:true,risk_status:'resolved'}:{}));
  const risk={...input.proposal.proposed_memory,memory_category:'tracking_issue' as const,memory_type:'risk' as const,topic_key:'regulatory_attention'};
  const first=await store.commitMemory({...input,proposal:{...input.proposal,proposed_memory:risk,status_suggestions:{origin:'update',risk_status:'resolved',reason:'trusted',evidence_refs:[ref]}}});
  if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('risk');
  expect(await store.commitMemory({...input,operation_id:'new_risk',proposal:{...input.proposal,action:'UPDATE',subtype:'evolve',target_memory_id:first.data.memory_id,expected_version:1,proposed_memory:{...risk,body:'New risk material.[S1]'}}})).toMatchObject({status:'INVALID_INPUT'});
 });
 it('rejects source swaps even when only part of the body changes, but supports append',async()=>{
  const {store,input,ref}=await setup();
  const extra=await store.appendContext({...header,operation_id:'extra',session_id:'s2',source_type:'research_record',messages:[{message_id:'m2',role:'user',body:'Other evidence',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});
  if(extra.status!=='OK')throw new Error('source');
  const second={type:'context_message' as const,context_id:extra.data.context_id,message_id:'m2'};
  const content={...input.proposal.proposed_memory,body:'Fact A[S1]\nFact B[S2]',source_refs:[ref,second]};
  const first=await store.commitMemory({...input,proposal:{...input.proposal,proposed_memory:content}});
  if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const proposal={...input.proposal,action:'UPDATE' as const,subtype:'refine' as const,target_memory_id:first.data.memory_id,expected_version:1,proposed_memory:{...content,body:'Fact A[S1]\nFact B updated[S2]',source_refs:[second,ref]}};
  expect(await store.commitMemory({...input,operation_id:'swap',proposal})).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.commitMemory({...input,operation_id:'rewritten_but_unsupported',proposal:{...proposal,proposed_memory:{...proposal.proposed_memory,body:'Fact A[S2]\nFact B[S1]'}}})).toMatchObject({status:'INVALID_INPUT'});
  const third=await store.appendContext({...header,operation_id:'third_source',session_id:'s3',source_type:'research_record',messages:[{message_id:'m3',role:'user',body:'Appended evidence',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});
  if(third.status!=='OK')throw new Error('source');
  const appended={type:'context_message' as const,context_id:third.data.context_id,message_id:'m3'};
  expect(await store.commitMemory({...input,operation_id:'append',proposal:{...proposal,proposed_memory:{...content,source_refs:[...content.source_refs,appended],body:content.body+'\nMore explanation[S3]'}}})).toMatchObject({status:'PARTIAL'});
  expect(await store.getMemory({...header,memory_id:first.data.memory_id,version:1})).toMatchObject({status:'OK',data:{snapshot:{metadata:{source_refs:[ref,second]},body:content.body}}});
 });
 it('requires both prior and conflicting evidence in FLAG_DISPUTE',async()=>{
  const {store,input,ref}=await setup();
  const extra=await store.appendContext({...header,operation_id:'extra',session_id:'s2',source_type:'research_record',messages:[{message_id:'m2',role:'user',body:'Conflicting evidence',occurred_at:'2026-01-01T00:00:00.000Z',source_refs:[]}]});
  if(extra.status!=='OK')throw new Error('source');
  const second={type:'context_message' as const,context_id:extra.data.context_id,message_id:'m2'};
  const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const proposal={...input.proposal,action:'FLAG_DISPUTE' as const,subtype:'conflict' as const,target_memory_id:first.data.memory_id,expected_version:1,evidence_refs:[second],proposed_memory:{...input.proposal.proposed_memory,source_refs:[ref]}};
  expect(await store.commitMemory({...input,operation_id:'lose_new',proposal})).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.commitMemory({...input,operation_id:'lose_old',proposal:{...proposal,proposed_memory:{...proposal.proposed_memory,source_refs:[second]}}})).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.commitMemory({...input,operation_id:'both',proposal:{...proposal,proposed_memory:{...proposal.proposed_memory,source_refs:[ref,second],body:'Both versions retained: A[S1] and contrary B[S2]'}}})).toMatchObject({status:'PARTIAL'});
 });
 it('does not expose delayed approval at an earlier historical cutoff',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
  try{
   const {store,input,ref}=await setup(()=>{vi.setSystemTime(new Date('2027-01-03T00:00:00.000Z'));return {verification_status:'verified'};});
   const result=await store.commitMemory({...input,proposal:{...input.proposal,status_suggestions:{origin:'update',verification_status:'verified',reason:'delayed approval',evidence_refs:[ref]}}});
   if(result.status!=='PARTIAL'||result.data.outcome==='skipped')throw new Error('ADD');
   expect(await store.getMemory({...header,memory_id:result.data.memory_id,as_of:'2027-01-02T00:00:00.000Z'})).toMatchObject({status:'NO_MATCH'});
  }finally{vi.useRealTimers();}
 });
 it('binds SKIP receipt to actual SKIP, published state, and absence of an event',async()=>{
  const {store,input,db}=await setup();await store.commitMemory(input);
  const fake={request_id:'req',status:'OK',data:{operation_id:input.operation_id,outcome:'skipped',publication:'not_applicable',replayed:false}};
  db.prepare('UPDATE memory_operations SET receipt_json=? WHERE operation_id=?').run(JSON.stringify(fake),input.operation_id);
  expect(await store.commitMemory(input)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
 });
 it.each(['ADD','UPDATE'] as const)('does not backdate %s across failed preparation and restart recovery',async action=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
  try{
   const {store,db,input,root}=await setup();
   let operation:c.CommitMemoryInput=input;
   let memoryId:string|undefined;
   if(action==='UPDATE'){
    const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');memoryId=first.data.memory_id;
    operation={...input,operation_id:'late_update',proposal:{...input.proposal,action:'UPDATE',subtype:'refine',target_memory_id:memoryId,expected_version:1,proposed_memory:{...input.proposal.proposed_memory,body:'Updated content.[S1]'}}};
   }
   vi.setSystemTime(new Date('2027-01-02T00:00:00.000Z'));
   const fault=vi.spyOn(files,'materializeFile').mockRejectedValueOnce(new Error('async preparation failed'));
   expect(await store.commitMemory(operation)).toMatchObject({status:'ERROR'});fault.mockRestore();
   expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(action==='ADD'?0:1);
   store.close();vi.setSystemTime(new Date('2027-01-04T00:00:00.000Z'));
   const reopened=await SourceStorage.open(root,openStorageDatabase(join(root,'memory.db')));stores.push(reopened);
   const receipt=await reopened.commitMemory(operation);if(receipt.status!=='PARTIAL'||receipt.data.outcome==='skipped')throw new Error('publication');memoryId=receipt.data.memory_id;
   expect(await reopened.getMemory({...header,memory_id:memoryId,as_of:'2027-01-03T00:00:00.000Z'})).toMatchObject(action==='ADD'?{status:'NO_MATCH'}:{status:'OK',data:{snapshot:{version:1}}});
   const latest=await reopened.getMemory({...header,memory_id:memoryId});if(latest.status!=='OK')throw new Error('read');
   expect(latest.data.snapshot.changed_at).toBe('2027-01-04T00:00:00.000Z');
   const original=canonicalSnapshot(latest.data.snapshot);reopened.close();
   vi.setSystemTime(new Date('2027-01-06T00:00:00.000Z'));
   const again=await SourceStorage.open(root,openStorageDatabase(join(root,'memory.db')));stores.push(again);
   await again.commitMemory(operation);
   const same=await again.getMemory({...header,memory_id:memoryId});if(same.status!=='OK')throw new Error('read');
   expect(canonicalSnapshot(same.data.snapshot)).toBe(original);
  }finally{vi.useRealTimers();}
 });
 it('re-times only an unpublished candidate after final rename but before SQL commit fails',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-02-01T00:00:00.000Z'));
  try{
   const {store,db,input,root}=await setup();
   const actual=files.materializeMemorySync;
   const fault=vi.spyOn(files,'materializeMemorySync').mockImplementationOnce((target,bytes)=>{actual(target,bytes);throw new Error('crash after rename');});
   expect(await store.commitMemory(input)).toMatchObject({status:'ERROR'});fault.mockRestore();
   expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(0);
   expect(db.prepare('SELECT count(*) AS n FROM memories').get()?.n).toBe(0);
   store.close();vi.setSystemTime(new Date('2027-02-04T00:00:00.000Z'));
   const next=await SourceStorage.open(root,openStorageDatabase(join(root,'memory.db')));stores.push(next);
   const result=await next.commitMemory(input);if(result.status!=='PARTIAL'||result.data.outcome==='skipped')throw new Error('publication');
   expect(await next.getMemory({...header,memory_id:result.data.memory_id,as_of:'2027-02-03T00:00:00.000Z'})).toMatchObject({status:'NO_MATCH'});
   expect(await next.getMemory({...header,memory_id:result.data.memory_id})).toMatchObject({status:'OK',data:{snapshot:{changed_at:'2027-02-04T00:00:00.000Z'}}});
  }finally{vi.useRealTimers();}
 });
 it('allocates publication time after delayed asynchronous preparation',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-03-01T00:00:00.000Z'));
  try{
   const {store,input}=await setup();const actual=files.materializeFile;
   const delay=vi.spyOn(files,'materializeFile').mockImplementationOnce(async(...args)=>{await actual(...args);vi.setSystemTime(new Date('2027-03-03T00:00:00.000Z'));});
   const result=await store.commitMemory(input);delay.mockRestore();if(result.status!=='PARTIAL'||result.data.outcome==='skipped')throw new Error('publication');
   expect(await store.getMemory({...header,memory_id:result.data.memory_id,as_of:'2027-03-02T00:00:00.000Z'})).toMatchObject({status:'NO_MATCH'});
  }finally{vi.useRealTimers();}
 });
 it('requires a real risk/tracking change or a later observation for status_change',async()=>{
  const approve:StateApprover=({proposal})=>{
   const suggestions='status_suggestions'in proposal?proposal.status_suggestions:undefined;
   const {origin,reason,evidence_refs,...states}=suggestions!;
   return {verification_status:states.verification_status,tracking_status:states.tracking_status==null?undefined:trackingStatusSchema.parse(states.tracking_status),risk_status:states.risk_status==null?undefined:riskStatusSchema.parse(states.risk_status),status_as_of:states.status_as_of??undefined,independent_risk_approved:true};
  };
  const {store,input,ref}=await setup(approve);
  const content={...input.proposal.proposed_memory,memory_category:'tracking_issue' as const,memory_type:'risk' as const,topic_key:'regulatory_attention'};
  const observation={origin:'update' as const,reason:'trusted',evidence_refs:[ref],tracking_status:'waiting' as const,status_as_of:'2026-01-01',risk_status:'under_review' as const};
  const first=await store.commitMemory({...input,proposal:{...input.proposal,proposed_memory:content,status_suggestions:observation}});if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('risk');
  const proposal={...input.proposal,action:'UPDATE' as const,subtype:'status_change' as const,target_memory_id:first.data.memory_id,expected_version:1,proposed_memory:content};
  expect(await store.commitMemory({...input,operation_id:'same_states',proposal:{...proposal,status_suggestions:observation}})).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.commitMemory({...input,operation_id:'verification_only',proposal:{...proposal,status_suggestions:{origin:'update',reason:'trusted',evidence_refs:[ref],verification_status:'pending'}}})).toMatchObject({status:'INVALID_INPUT'});
  expect(await store.commitMemory({...input,operation_id:'new_observation',proposal:{...proposal,status_suggestions:{...observation,status_as_of:'2026-02-01'}}})).toMatchObject({status:'PARTIAL'});
 });
 it('preserves published legacy snapshots but refuses unprovable legacy as_of timing',async()=>{
  const {store,input,db}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const before=db.prepare('SELECT snapshot_json FROM memory_events').get()?.snapshot_json;
  db.exec("UPDATE memory_operations SET publication_scheme='legacy_v004'");
  expect(await store.getMemory({...header,memory_id:first.data.memory_id,as_of:'2099-01-01T00:00:00.000Z'})).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
  expect(await store.getMemory({...header,memory_id:first.data.memory_id,version:1})).toMatchObject({status:'OK'});
  expect(db.prepare('SELECT snapshot_json FROM memory_events').get()?.snapshot_json).toBe(before);
 });
 it('fails closed for old unpublished operations rather than reusing their old times',async()=>{
  const {store,input,db}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const before=db.prepare('SELECT snapshot_json FROM memory_events').get()?.snapshot_json;
  db.exec("UPDATE memory_operations SET published=0,publication_scheme='legacy_v004'");
  expect(await store.getMemory({...header,memory_id:first.data.memory_id})).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
  expect(db.prepare('SELECT snapshot_json FROM memory_events').get()?.snapshot_json).toBe(before);
 });
 it('binds replay to actor and evidence as well as the snapshot body',async()=>{
  const {store,input,db}=await setup();await store.commitMemory(input);
  db.exec("UPDATE memory_events SET principal_id='different_actor'");
  expect(await store.commitMemory(input)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
 });
 it('rejects a pending intent containing business fields omitted from the actual proposal',async()=>{
  const {store,input,db}=await setup();const fault=vi.spyOn(files,'materializeFile').mockRejectedValueOnce(new Error('prepare'));
  await store.commitMemory(input);fault.mockRestore();
  const row=db.prepare('SELECT intent_json FROM memory_operations').get();
  const intent=JSON.parse(row?.intent_json as string);intent.metadata.subject_key='injected_subject';
  db.prepare('UPDATE memory_operations SET intent_json=?').run(JSON.stringify(intent));
  expect(await store.commitMemory(input)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
 });
 it('does not recover a verified content update when the recorded reconfirmation is removed',async()=>{
  const {store,input,db,ref}=await setup(()=>({verification_status:'verified'}));
  const first=await store.commitMemory({...input,proposal:{...input.proposal,status_suggestions:{origin:'update',verification_status:'verified',reason:'trusted',evidence_refs:[ref]}}});
  if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
  const update={...input,operation_id:'pending_reconfirm',proposal:{...input.proposal,action:'UPDATE' as const,subtype:'refine' as const,target_memory_id:first.data.memory_id,expected_version:1,proposed_memory:{...input.proposal.proposed_memory,body:'Changed confirmed facts.[S1]'}}};
  const fault=vi.spyOn(files,'materializeFile').mockRejectedValueOnce(new Error('prepare'));await store.commitMemory(update);fault.mockRestore();
  const row=db.prepare('SELECT intent_json FROM memory_operations WHERE published=0').get();const intent=JSON.parse(row?.intent_json as string);intent.approved={};
  db.prepare('UPDATE memory_operations SET intent_json=? WHERE published=0').run(JSON.stringify(intent));
  expect(await store.commitMemory(update)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
 });
 it('does not recover a new risk when its recorded admission approval is removed',async()=>{
  const {store,input,db}=await setup(()=>({independent_risk_approved:true}));
  const risk={...input,proposal:{...input.proposal,proposed_memory:{...input.proposal.proposed_memory,memory_category:'tracking_issue' as const,memory_type:'risk' as const,topic_key:'regulatory_attention'}}};
  const fault=vi.spyOn(files,'materializeFile').mockRejectedValueOnce(new Error('prepare'));await store.commitMemory(risk);fault.mockRestore();
  const row=db.prepare('SELECT intent_json FROM memory_operations').get();const intent=JSON.parse(row?.intent_json as string);intent.approved={};
  db.prepare('UPDATE memory_operations SET intent_json=?').run(JSON.stringify(intent));
  expect(await store.commitMemory(risk)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
 });
 it('withholds publication on clock rollback without synthesizing a future timestamp',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-05-03T00:00:00.000Z'));
  try{
   const {store,input,db}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
   vi.setSystemTime(new Date('2027-05-01T00:00:00.000Z'));
   const update={...input,operation_id:'clock_update',proposal:{...input.proposal,action:'UPDATE' as const,subtype:'refine' as const,target_memory_id:first.data.memory_id,expected_version:1}};
   expect(await store.commitMemory(update)).toMatchObject({status:'ERROR',error:{code:'INCONSISTENT_STORAGE'}});
   expect(db.prepare('SELECT version FROM memories').get()?.version).toBe(1);
   vi.setSystemTime(new Date('2027-05-04T00:00:00.000Z'));
   expect(await store.commitMemory(update)).toMatchObject({status:'PARTIAL',data:{version:2}});
   expect(await store.getMemory({...header,memory_id:first.data.memory_id})).toMatchObject({status:'OK',data:{snapshot:{changed_at:'2027-05-04T00:00:00.000Z'}}});
  }finally{vi.useRealTimers();}
 });
 it('allows tied millisecond publication times and orders them by the version chain',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-06-01T00:00:00.000Z'));
  try{
   const {store,input}=await setup();const first=await store.commitMemory(input);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('ADD');
   expect(await store.commitMemory({...input,operation_id:'same_ms',proposal:{...input.proposal,action:'UPDATE',subtype:'refine',target_memory_id:first.data.memory_id,expected_version:1}})).toMatchObject({status:'PARTIAL'});
   expect(await store.getMemory({...header,memory_id:first.data.memory_id,as_of:'2027-06-01T00:00:00.000Z'})).toMatchObject({status:'OK',data:{snapshot:{version:2,changed_at:'2027-06-01T00:00:00.000Z'}}});
  }finally{vi.useRealTimers();}
 });
 it.each(['ADD','UPDATE'] as const)('recovers %s after rename succeeds then the next candidate fails before rename',async action=>{
  vi.useFakeTimers({toFake:['Date']});
  try{
   const pending=await failTwoCandidateAttempts(action);
   vi.setSystemTime(new Date('2027-07-04T00:00:00.000Z'));
   const db=openStorageDatabase(join(pending.root,'memory.db'));
   const recovered=await SourceStorage.open(pending.root,db);stores.push(recovered);
   const receipt=await recovered.commitMemory(pending.operation);
   if(receipt.status!=='PARTIAL'||receipt.data.outcome==='skipped')throw new Error('Expected recovery');
   expect(receipt.data).toMatchObject({outcome:'replayed',memory_id:pending.memoryId,version:pending.version});
   expect(pending.approve).toHaveBeenCalledTimes(pending.approvalCount);
   expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(pending.version);
   expect(db.prepare('SELECT event_id FROM memory_events WHERE operation_id=?').get(pending.operation.operation_id)?.event_id).toBe(pending.eventId);
   expect(db.prepare('SELECT retained_candidate_hash FROM memory_operations WHERE operation_id=?').get(pending.operation.operation_id)?.retained_candidate_hash).toBeNull();
   if(action==='UPDATE')expect(db.prepare('SELECT snapshot_json FROM memory_events WHERE to_version=1').get()?.snapshot_json).toBe(pending.oldSnapshot);
   expect(await recovered.getMemory({...header,memory_id:pending.memoryId,as_of:'2027-07-03T12:00:00.000Z'})).toMatchObject(action==='ADD'?{status:'NO_MATCH'}:{status:'OK',data:{snapshot:{version:1}}});
   const current=await recovered.getMemory({...header,memory_id:pending.memoryId});if(current.status!=='OK')throw new Error('Expected current');
   expect(current.data.snapshot.changed_at).toBe('2027-07-04T00:00:00.000Z');
   const snapshot=canonicalSnapshot(current.data.snapshot);recovered.close();
   vi.setSystemTime(new Date('2027-07-05T00:00:00.000Z'));
   const againDb=openStorageDatabase(join(pending.root,'memory.db'));
   const again=await SourceStorage.open(pending.root,againDb);stores.push(again);
   expect(await again.commitMemory(pending.operation)).toMatchObject({status:'PARTIAL',data:{outcome:'replayed',version:pending.version}});
   const unchanged=await again.getMemory({...header,memory_id:pending.memoryId});if(unchanged.status!=='OK')throw new Error('Expected current');
   expect(canonicalSnapshot(unchanged.data.snapshot)).toBe(snapshot);
   expect(againDb.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(pending.version);
  }finally{vi.useRealTimers();}
 });
 it.each(['ADD','UPDATE'] as const)('still rejects unknown target bytes after repeated %s publication failures',async action=>{
  vi.useFakeTimers({toFake:['Date']});
  try{
   const pending=await failTwoCandidateAttempts(action);
   await writeFile(pending.target,'unknown bytes, not a legal candidate');
   vi.setSystemTime(new Date('2027-07-04T00:00:00.000Z'));
   await expect(SourceStorage.open(pending.root,openStorageDatabase(join(pending.root,'memory.db')))).rejects.toThrow(/unknown target/);
   expect((await readFile(pending.target)).toString()).toBe('unknown bytes, not a legal candidate');
   expect(pending.approve).toHaveBeenCalledTimes(pending.approvalCount);
  }finally{vi.useRealTimers();}
 });
});

function canonicalSnapshot(value:unknown){return JSON.stringify(value);}

async function failTwoCandidateAttempts(action:'ADD'|'UPDATE'){
 vi.setSystemTime(new Date('2027-07-01T00:00:00.000Z'));
 const approve=vi.fn<StateApprover>(()=>({verification_status:'verified'}));
 const {store,db,input,root,ref}=await setup(approve);
 let operation:c.CommitMemoryInput={...input,proposal:{...input.proposal,status_suggestions:{origin:'update',verification_status:'verified',reason:'trusted',evidence_refs:[ref]}}};
 let oldSnapshot:unknown=null;
 if(action==='UPDATE'){
  const first=await store.commitMemory(operation);if(first.status!=='PARTIAL'||first.data.outcome==='skipped')throw new Error('Expected ADD');
  oldSnapshot=db.prepare('SELECT snapshot_json FROM memory_events').get()?.snapshot_json;
  operation={...input,operation_id:'repeated_update',proposal:{...input.proposal,action:'UPDATE',subtype:'refine',target_memory_id:first.data.memory_id,expected_version:1,proposed_memory:{...input.proposal.proposed_memory,body:'Updated verified content.[S1]'}}};
 }
 vi.setSystemTime(new Date('2027-07-02T00:00:00.000Z'));
 const actual=files.materializeMemorySync;
 const firstFailure=vi.spyOn(files,'materializeMemorySync').mockImplementationOnce((target,bytes)=>{actual(target,bytes);throw new Error('after rename A');});
 expect(await store.commitMemory(operation)).toMatchObject({status:'ERROR'});firstFailure.mockRestore();
 const row=db.prepare('SELECT file_json,intent_json FROM memory_operations WHERE published=0').get()!;
 const a=JSON.parse(row.file_json as string) as {path:string;hash:string};
 const intent=JSON.parse(row.intent_json as string) as {event_id:string;metadata:{memory_id:string;version:number}};
 const target=join(root,a.path);expect(files.sha256(await readFile(target))).toBe(a.hash);
 const approvalCount=approve.mock.calls.length;store.close();
 vi.setSystemTime(new Date('2027-07-03T00:00:00.000Z'));
 const secondFailure=vi.spyOn(files,'materializeMemorySync').mockImplementationOnce(()=>{throw new Error('before rename B');});
 await expect(SourceStorage.open(root,openStorageDatabase(join(root,'memory.db')))).rejects.toThrow('before rename B');secondFailure.mockRestore();
 const inspection=openStorageDatabase(join(root,'memory.db'));
 try{
  const latest=inspection.prepare('SELECT file_json,retained_candidate_hash FROM memory_operations WHERE published=0').get()!;
  const b=JSON.parse(latest.file_json as string) as {hash:string};
  expect(b.hash).not.toBe(a.hash);
  expect(files.sha256(await readFile(target))).toBe(a.hash);
  expect(latest.retained_candidate_hash).toBe(a.hash);
  expect(inspection.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(action==='ADD'?0:1);
 }finally{inspection.close();}
 return {root,target,operation,eventId:intent.event_id,memoryId:intent.metadata.memory_id,version:intent.metadata.version,oldSnapshot,approve,approvalCount};
}
