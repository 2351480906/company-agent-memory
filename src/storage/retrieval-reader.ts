import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import { compileMetadataSelection, type SelectionInput, type SelectionResult } from '../retrieval/metadata-sql.js';
import { MemoryError, type MemoryPersistence } from './memory-store.js';

/** Caller must hold SourceStorage's authorized serial gate and complete recovery. */
export async function selectRetrievalMetadata(db:DatabaseSync,memories:MemoryPersistence,input:SelectionInput):Promise<SelectionResult> {
 const company=input.subject.id, asOf=input.filter.as_of;
 if(asOf){
  const rows=db.prepare('SELECT changed_at FROM memory_events WHERE company_id=? ORDER BY rowid').all(company);
  let previous='';
  for(const row of rows){const time=c.utcSchema.parse(row.changed_at);if(time<previous)throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Cross-Memory publication clock regression; historical selection withheld');previous=time;}
 }
 const verified=new Map<string,c.HistoricalSnapshot>();
 // Validate the company authority before SQL predicates can hide corrupted projections.
 for(const row of db.prepare('SELECT memory_id FROM memories WHERE company_id=? ORDER BY memory_id').all(company)){
  const memory_id=c.idSchema.parse(row.memory_id);
  const current=await memories.get({request_id:input.request_id,subject:input.subject,auth:input.auth,memory_id});
  if(current.status!=='OK')throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Current Memory validation failed');
  let snapshot=current.data.snapshot;
  if(asOf){
   let selected:c.GetMemoryResult;
   try { selected=await memories.get({request_id:input.request_id,subject:input.subject,auth:input.auth,memory_id,as_of:asOf}); }
   catch(error){
    if(error instanceof MemoryError && error.status==='NO_MATCH' && error.code==='NO_MATCH')continue;
    throw error;
   }
   if(selected.status==='NO_MATCH')continue;
   if(selected.status!=='OK')throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Historical Memory validation failed');
   snapshot=selected.data.snapshot;
  }
  verified.set(memory_id,snapshot);
 }
 const compiled=compileMetadataSelection(input.filter);
 const rows=db.prepare(compiled.sql).all(...compiled.params);
 const snapshots=rows.map(row=>{
  const id=c.idSchema.parse(row.memory_id),version=z.number().int().positive().parse(row.version);
  const snapshot=verified.get(id);
  if(!snapshot||snapshot.version!==version)throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Selected identity differs from verified authority');
  return snapshot;
 });
 return {request_id:input.request_id,status:'OK',data:{snapshots}};
}
