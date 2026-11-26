import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import { serializeMemoryMarkdown, parseMemoryMarkdown } from './markdown.js';
import { canonical, materializeFile, readVerified, sha256, sourceFile, sourceFileSchema } from './source-files.js';
import { memoryRelativePath, resolveDataPath } from './paths.js';

export class MemoryError extends Error {
  constructor(readonly status: 'ERROR'|'NO_MATCH'|'INVALID_INPUT'|'FORBIDDEN', readonly code: z.infer<typeof c.errorCodeSchema>, message: string) { super(message); }
}
const bad = (message: string) => new MemoryError('INVALID_INPUT','INVALID_INPUT',message);
const inconsistent = (message: string) => new MemoryError('ERROR','INCONSISTENT_STORAGE',message);
const approvalSchema = z.object({ verification_status:c.verificationSchema.optional(), risk_status:c.riskStatusSchema.optional(), tracking_status:c.trackingStatusSchema.optional(), status_as_of:c.businessTimeSchema.optional(), independent_risk_approved:z.boolean().optional() }).strict();
export type StateApproval = z.infer<typeof approvalSchema>;
export type StateApprover = (input: { proposal:c.UpdateProposal; previous:c.HistoricalSnapshot|null; evidence:z.infer<typeof c.sourceEvidenceSchema>[]; auth:c.AuthContext }) => StateApproval | Promise<StateApproval>;
type SourceReader = (company:string,ref:c.SourceRef,asOf:string|null)=>Promise<z.infer<typeof c.sourceResolutionSchema>>;

function projection(m:c.MemoryMetadata) {
  return { company_id:m.company_id,memory_id:m.memory_id,memory_category:m.memory_category,memory_type:m.memory_type,topic_key:m.topic_key,title:m.title,subject_key:m.subject_key??null,lifecycle_status:m.lifecycle_status,verification_status:m.verification_status,risk_status:m.risk_status??null,tracking_status:m.tracking_status??null,status_as_of:m.status_as_of??null,event_time:m.event_time??null,report_periods_json:m.report_periods?JSON.stringify(m.report_periods):null,effective_from:m.effective_from??null,effective_to:m.effective_to??null,work_time:m.work_time??null,source_refs_json:JSON.stringify(m.source_refs),related_memory_ids_json:JSON.stringify(m.related_memory_ids),version:m.version,created_at:m.created_at,updated_at:m.updated_at };
}

/** Internal implementation; caller provides the shared authorized, serialized request gate. */
export class MemoryPersistence {
  constructor(private root:string,private db:DatabaseSync,private readSource:SourceReader,private approve?:StateApprover) {}

  private chain(company:string,memoryId:string) {
    const row=this.db.prepare('SELECT * FROM memories WHERE memory_id=?').get(memoryId);
    if(!row)throw new MemoryError('NO_MATCH','NO_MATCH','Memory not found');
    if(row.company_id!==company)throw new MemoryError('FORBIDDEN','FORBIDDEN','Memory outside selected company');
    const events=this.db.prepare('SELECT * FROM memory_events WHERE memory_id=? ORDER BY to_version').all(memoryId);
    if(events.length!==row.version)throw new MemoryError('ERROR','MISSING_SNAPSHOT','Incomplete Memory history');
    const snapshots=events.map((event,index)=>{
      const snapshot=c.historicalSnapshotSchema.parse(JSON.parse(z.string().parse(event.snapshot_json)));
      if(snapshot.memory_id!==memoryId||snapshot.metadata.company_id!==company)throw inconsistent('Snapshot is outside selected Memory/company');
      c.memoryEventSchema.parse({event_id:event.event_id,operation_id:event.operation_id,company_id:event.company_id,memory_id:event.memory_id,action:event.action,subtype:event.subtype,from_version:event.from_version,to_version:event.to_version,snapshot,change_reason:event.change_reason,evidence_refs:JSON.parse(z.string().parse(event.evidence_refs_json)),actor:{actor_type:event.actor_type,principal_id:event.principal_id},changed_at:event.changed_at});
      if(snapshot.version!==index+1 || (index>0 && snapshot.changed_at<=z.string().parse(events[index-1]!.changed_at)))throw inconsistent('Noncontinuous publication chain');
      if(sha256(serializeMemoryMarkdown(snapshot.metadata,snapshot.body))!==snapshot.content_hash)throw inconsistent('Snapshot bytes/hash mismatch');
      return snapshot;
    });
    const current=snapshots.at(-1);
    if(!current)throw new MemoryError('ERROR','MISSING_SNAPSHOT','Missing current snapshot');
    for(const [key,value] of Object.entries(projection(current.metadata)))if(row[key]!==value)throw inconsistent('Memory projection differs from snapshot');
    if(row.file_path!==memoryRelativePath(company,memoryId)||row.content_hash!==current.content_hash)throw inconsistent('Memory path/hash projection mismatch');
    return {row,snapshots,current};
  }

  private async current(company:string,id:string) {
    const history=this.chain(company,id);
    const bytes=await readVerified(this.root,z.string().parse(history.row.file_path),history.current.content_hash);
    const parsed=parseMemoryMarkdown(bytes.toString('utf8'));
    if(canonical(parsed.metadata)!==canonical(history.current.metadata)||parsed.body!==history.current.body)throw inconsistent('Current file differs from snapshot');
    return history;
  }

  async get(input:c.GetMemoryInput):Promise<c.GetMemoryResult> {
    const history=this.chain(input.subject.id,input.memory_id);
    const selected=input.version!==undefined?history.snapshots.find(s=>s.version===input.version):input.as_of?history.snapshots.filter(s=>s.changed_at<=input.as_of!).at(-1):history.current;
    if(!selected)throw new MemoryError('NO_MATCH','NO_MATCH','No published Memory at requested version or time');
    if(selected.version===history.current.version)await this.current(input.subject.id,input.memory_id);
    return c.getMemoryResultSchema.parse({request_id:input.request_id,status:'OK',data:{snapshot:selected,is_current:selected.version===history.current.version}});
  }

  async recover():Promise<void> {
    for(const operation of this.db.prepare('SELECT * FROM memory_operations WHERE published=0 ORDER BY rowid').all()) {
      const company=c.idSchema.parse(operation.company_id);
      const file=sourceFileSchema.parse(JSON.parse(z.string().parse(operation.file_json)));
      const receipt=c.commitMemoryResultSchema.parse(JSON.parse(z.string().parse(operation.receipt_json)));
      if(receipt.status!=='PARTIAL'||receipt.data.outcome==='skipped')throw inconsistent('Invalid pending publication');
      if(receipt.data.operation_id!==operation.operation_id)throw inconsistent('Pending receipt operation mismatch');
      const history=this.chain(company,receipt.data.memory_id);
      if(history.current.version!==receipt.data.version||file.path!==history.row.file_path||file.hash!==history.current.content_hash)throw inconsistent('Pending operation identity mismatch');
      if(Buffer.from(file.base64,'base64').toString('utf8')!==serializeMemoryMarkdown(history.current.metadata,history.current.body))throw inconsistent('Recovery payload differs from snapshot');
      const target=await resolveDataPath(this.root,file.path);
      try {
        await lstat(target);
        const allowed=operation.base_hash===null?[file.hash]:[c.hashSchema.parse(operation.base_hash),file.hash];
        let matched=false;
        for(const hash of allowed){try{await readVerified(this.root,file.path,hash);matched=true;break;}catch{ /* try known before/after */ }}
        if(!matched)throw inconsistent('Recovery target is not known before/after bytes');
      }catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='ENOENT'))throw error;}
      await materializeFile(this.root,company,file);
      await this.current(company,receipt.data.memory_id);
      this.db.prepare('UPDATE memory_operations SET published=1,file_json=NULL WHERE operation_id=?').run(operation.operation_id!);
    }
  }

  async commit(input:c.CommitMemoryInput):Promise<c.CommitMemoryResult> {
    const company=input.subject.id, p=input.proposal;
    const payload=sha256(canonical({subject:input.subject,actor:{principal_id:input.auth.principal_id,actor_type:input.auth.actor_type},proposal:p,retrieval_status:input.retrieval_status}));
    const prior=this.db.prepare('SELECT * FROM memory_operations WHERE operation_id=?').get(input.operation_id);
    if(prior){
      if(prior.company_id!==company||prior.principal_id!==input.auth.principal_id||prior.payload_hash!==payload)throw new MemoryError('ERROR','IDEMPOTENCY_CONFLICT','Operation belongs to another request');
      const receipt=c.commitMemoryResultSchema.parse(JSON.parse(z.string().parse(prior.receipt_json)));
      if((receipt.status!=='OK'&&receipt.status!=='PARTIAL')||receipt.data.operation_id!==input.operation_id)throw inconsistent('Receipt operation mismatch');
      if(receipt.status==='OK'&&receipt.data.outcome==='skipped')return {...receipt,request_id:input.request_id,data:{...receipt.data,replayed:true}};
      if(receipt.status!=='PARTIAL'||receipt.data.outcome==='skipped'||prior.published!==1)throw inconsistent('Operation is not published');
      const history=await this.current(company,receipt.data.memory_id);
      const originalVersion=receipt.data.version;
      const original=history.snapshots.find(s=>s.version===originalVersion);
      const event=this.db.prepare('SELECT event_id,action,subtype FROM memory_events WHERE memory_id=? AND to_version=? AND operation_id=?').get(receipt.data.memory_id,receipt.data.version,input.operation_id);
      if(!original||!event)throw inconsistent('Receipt is not bound to its event');
      if(event.action!==p.action||event.subtype!==p.subtype||p.action==='SKIP')throw inconsistent('Receipt action mismatch');
      if(p.action==='ADD' ? receipt.data.version!==1 : p.target_memory_id!==receipt.data.memory_id||receipt.data.version!==p.expected_version!+1)throw inconsistent('Receipt target/version mismatch');
      if('proposed_memory'in p&&(original.body!==p.proposed_memory.body||canonical(original.metadata.source_refs)!==canonical(p.proposed_memory.source_refs)))throw inconsistent('Receipt content does not match proposal');
      for(const ref of [...p.evidence_refs,...original.metadata.source_refs])if((await this.readSource(company,ref,null)).status!=='FOUND')throw inconsistent('Replayed Memory evidence unavailable');
      return {...receipt,request_id:input.request_id,data:{...receipt.data,outcome:'replayed'}};
    }
    if(this.db.prepare('SELECT operation_id FROM source_operations WHERE company_id=? AND principal_id=? AND operation_id=?').get(company,input.auth.principal_id,input.operation_id))throw new MemoryError('ERROR','IDEMPOTENCY_CONFLICT','Operation already used for a source');
    let previous:c.HistoricalSnapshot|null=null;
    if(p.target_memory_id!==null){
      previous=(await this.current(company,p.target_memory_id)).current;
      if(previous.version!==p.expected_version)throw new MemoryError('ERROR','VERSION_CONFLICT','Re-retrieve and compare current version');
    }
    const evidence:z.infer<typeof c.sourceEvidenceSchema>[]=[];
    const refs=[...p.evidence_refs,...('proposed_memory'in p?p.proposed_memory.source_refs:p.action==='INVALIDATE'?previous!.metadata.source_refs:[])];
    for(const ref of refs){const source=await this.readSource(company,ref,null);if(source.status!=='FOUND')throw bad('Evidence source unavailable');evidence.push(source.evidence);}
    if(p.action==='SKIP'){
      const receipt=c.commitMemoryResultSchema.parse({request_id:input.request_id,status:'OK',data:{operation_id:input.operation_id,outcome:'skipped',replayed:false,publication:'not_applicable'}});
      this.db.prepare('INSERT INTO memory_operations VALUES(?,?,?,?,?,NULL,NULL,1)').run(company,input.auth.principal_id,input.operation_id,payload,JSON.stringify(receipt));return receipt;
    }
    if(p.action!=='ADD'&&!previous)throw bad('Existing target required');
    const now=new Date(Math.max(Date.now(),previous?Date.parse(previous.changed_at)+1:0)).toISOString();
    const memoryId=previous?.memory_id??`mem_${randomUUID().replaceAll('-','')}`;
    const content=p.action==='INVALIDATE'?previous!.metadata:p.proposed_memory;
    if(p.action!=='INVALIDATE')for(const related of content.related_memory_ids){if(related===memoryId)throw bad('Self association');await this.current(company,related);}
    const suggestions='status_suggestions'in p?p.status_suggestions:undefined;
    if(p.action==='UPDATE'&&p.subtype==='status_change'&&!suggestions)throw bad('status_change requires a confirmed status suggestion');
    const requiresRiskAdmission=content.memory_type==='risk'&&previous?.metadata.memory_type!=='risk';
    let approved:StateApproval={};
    if(suggestions||requiresRiskAdmission){
      if(!this.approve)throw bad('Trusted state/risk confirmation required');
      approved=approvalSchema.parse(await this.approve(structuredClone({proposal:p,previous,evidence,auth:input.auth})));
      if(requiresRiskAdmission&&!approved.independent_risk_approved)throw bad('Independent risk admission not approved');
      const {reason:_,evidence_refs:__,origin:___,...requested}=suggestions??{reason:'',evidence_refs:[],origin:'update'};
      const {independent_risk_approved:____,...states}=approved;
      if(canonical(states)!==canonical(requested))throw bad('State confirmation must explicitly approve requested states');
    }
    const contentMetadata=Object.fromEntries(Object.entries(content).filter(([key])=>key!=='body'));
    const metadata=c.memoryMetadataSchema.parse({...contentMetadata,memory_id:memoryId,company_id:company,version:(previous?.version??0)+1,created_at:previous?.metadata.created_at??now,updated_at:now,lifecycle_status:p.action==='INVALIDATE'?'invalidated':previous?.metadata.lifecycle_status??'active',verification_status:p.action==='FLAG_DISPUTE'?'disputed':approved.verification_status??previous?.metadata.verification_status??'unverified',risk_status:approved.risk_status??previous?.metadata.risk_status??null,tracking_status:approved.tracking_status??previous?.metadata.tracking_status??null,status_as_of:approved.status_as_of??previous?.metadata.status_as_of??null});
    const body=p.action==='INVALIDATE'?previous!.body:p.proposed_memory.body;
    if(previous&&body===previous.body){
      for(const match of body.matchAll(/\[S(\d+)\]/g)){const index=Number(match[1])-1;if(canonical(previous.metadata.source_refs[index])!==canonical(metadata.source_refs[index]))throw bad('Unchanged body cannot remap source markers');}
    }
    const text=serializeMemoryMarkdown(metadata,body), hash=sha256(text),path=memoryRelativePath(company,memoryId);
    if(!previous){try{await lstat(await resolveDataPath(this.root,path));throw inconsistent('Refusing unowned target');}catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='ENOENT'))throw error;}}
    const snapshot=c.historicalSnapshotSchema.parse({memory_id:memoryId,version:metadata.version,changed_at:now,metadata,body,content_hash:hash});
    const event=c.memoryEventSchema.parse({event_id:`evt_${randomUUID().replaceAll('-','')}`,operation_id:input.operation_id,company_id:company,memory_id:memoryId,action:p.action,subtype:p.subtype,from_version:previous?.version??null,to_version:metadata.version,snapshot,change_reason:p.change_reason,evidence_refs:p.evidence_refs,actor:{principal_id:input.auth.principal_id,actor_type:input.auth.actor_type},changed_at:now});
    const receipt=c.commitMemoryResultSchema.parse({request_id:input.request_id,status:'PARTIAL',data:{operation_id:input.operation_id,memory_id:memoryId,version:metadata.version,outcome:'committed',publication:'published',recovery:'indexes_pending'},error:{code:'SOURCE_UNAVAILABLE',message:'Published; FTS/Embedding synchronization pending',retryable:false}});
    const values={...projection(metadata),file_path:path,content_hash:hash};
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const columns=Object.keys(values);
      if(!previous)this.db.prepare(`INSERT INTO memories(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...Object.values(values));
      else {
        const updated=this.db.prepare(`UPDATE memories SET ${columns.map(col=>`${col}=?`).join(',')} WHERE memory_id=? AND version=?`).run(...Object.values(values),memoryId,previous.version);
        if(updated.changes!==1)throw new MemoryError('ERROR','VERSION_CONFLICT','Memory version changed before publication');
      }
      this.db.prepare('INSERT INTO memory_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(event.event_id,input.operation_id,company,memoryId,event.action,event.subtype,event.from_version,event.to_version,JSON.stringify(snapshot),event.change_reason,JSON.stringify(event.evidence_refs),event.actor.actor_type,event.actor.principal_id,now);
      this.db.prepare('INSERT INTO memory_operations VALUES(?,?,?,?,?,?,?,0)').run(company,input.auth.principal_id,input.operation_id,payload,JSON.stringify(receipt),JSON.stringify(sourceFile(path,text)),previous?.content_hash??null);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    await this.recover();return receipt;
  }
}
