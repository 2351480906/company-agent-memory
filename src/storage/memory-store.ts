import { randomUUID } from 'node:crypto';
import { lstat, unlink } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import { serializeMemoryMarkdown, parseMemoryMarkdown } from './markdown.js';
import { canonical, materializeFile, materializeMemorySync, readVerified, sha256, sourceFile, sourceFileSchema } from './source-files.js';
import { memoryRelativePath, resolveDataPath } from './paths.js';

export class MemoryError extends Error {
  constructor(readonly status: 'ERROR'|'NO_MATCH'|'INVALID_INPUT'|'FORBIDDEN', readonly code: z.infer<typeof c.errorCodeSchema>, message: string) { super(message); }
}
const bad = (message: string) => new MemoryError('INVALID_INPUT','INVALID_INPUT',message);
const inconsistent = (message: string) => new MemoryError('ERROR','INCONSISTENT_STORAGE',message);
export function assertHistoricalPublicationHistory(db:DatabaseSync,company:string,asOf:string):void {
  const rows=db.prepare('SELECT e.changed_at,o.published,o.publication_scheme FROM memory_events e LEFT JOIN memory_operations o ON o.operation_id=e.operation_id WHERE e.company_id=? ORDER BY e.rowid').all(company);
  let previous='';
  for(const row of rows){
    const time=c.utcSchema.parse(row.changed_at);
    if(time<previous)throw inconsistent('Cross-Memory publication clock regression; historical selection withheld');
    previous=time;
    if(time<=asOf&&(row.published!==1||row.publication_scheme!=='final_section_v1'))throw inconsistent('Legacy publication time is unaudited; historical selection withheld');
  }
}
const approvalSchema = z.object({ verification_status:c.verificationSchema.optional(), risk_status:c.riskStatusSchema.optional(), tracking_status:c.trackingStatusSchema.optional(), status_as_of:c.businessTimeSchema.optional(), independent_risk_approved:z.boolean().optional() }).strict();
export type StateApproval = z.infer<typeof approvalSchema>;
export type StateApprover = (input: { proposal:c.UpdateProposal; previous:c.HistoricalSnapshot|null; evidence:z.infer<typeof c.sourceEvidenceSchema>[]; auth:c.AuthContext; reconfirmation_required: ('verification_status'|'risk_status'|'tracking_status')[] }) => StateApproval | Promise<StateApproval>;
type SourceReader = (company:string,ref:c.SourceRef,asOf:string|null)=>Promise<z.infer<typeof c.sourceResolutionSchema>>;

const intentSchema = z.object({
  metadata:c.memoryMetadataSchema, body:z.string(), previous:c.historicalSnapshotSchema.nullable(),
  proposal:c.updateProposalSchema, actor:c.actorSchema, retrieval_status:z.enum(['OK','NO_MATCH','PARTIAL','ERROR']),
  event_id:c.idSchema, approved:approvalSchema,
}).strict();

type StateDimension = 'verification_status'|'risk_status'|'tracking_status';
function businessValues(value:object, body:string, includeRelated=true) {
  const fields=new Map<string,unknown>(Object.entries(value));
  return Object.keys(c.memorySchemas.proposedMemorySchema.shape).filter(key=>includeRelated||key!=='related_memory_ids').map(key=>[key,key==='body'?body:fields.get(key)??null]);
}
function stateRequirements(p:c.UpdateProposal, previous:c.HistoricalSnapshot|null) {
  const suggestions='status_suggestions'in p?p.status_suggestions:undefined;
  const content=p.action==='SKIP'?null:p.action==='INVALIDATE'?previous?.metadata:p.proposed_memory;
  const requiresRiskAdmission=content?.memory_type==='risk'&&previous?.metadata.memory_type!=='risk';
  const substantive=previous&&'proposed_memory'in p&&(p.action==='FLAG_DISPUTE'||canonical(businessValues(p.proposed_memory,p.proposed_memory.body,false))!==canonical(businessValues(previous.metadata,previous.body,false)));
  const required:StateDimension[]=[];
  if(substantive&&previous){
    if(previous.metadata.verification_status==='verified'&&p.action!=='FLAG_DISPUTE')required.push('verification_status');
    if(previous.metadata.risk_status!=null)required.push('risk_status');
    if(previous.metadata.tracking_status!=null)required.push('tracking_status');
  }
  return {suggestions,requiresRiskAdmission,required};
}
function validateApproval(p:c.UpdateProposal,previous:c.HistoricalSnapshot|null,approved:StateApproval) {
  const {suggestions,requiresRiskAdmission,required}=stateRequirements(p,previous);
  if(requiresRiskAdmission&&!approved.independent_risk_approved)throw bad('Independent risk admission not approved');
  const {reason:_,evidence_refs:__,origin:___,...requested}=suggestions??{reason:'',evidence_refs:[],origin:'update'};
  const expected={...requested};
  for(const field of required)if(!(field in expected))Object.assign(expected,{[field]:previous!.metadata[field]});
  const {independent_risk_approved:____,...states}=approved;
  if(canonical(states)!==canonical(expected))throw bad('State confirmation must explicitly approve each changed or inherited conclusion');
}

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
      if(snapshot.version!==index+1 || (index>0 && snapshot.changed_at<z.string().parse(events[index-1]!.changed_at)))throw inconsistent('Noncontinuous publication chain');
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

  async readCurrentSnapshot(company:string,id:string,version:number):Promise<c.HistoricalSnapshot> {
    const history=await this.current(company,id);
    if(history.current.version!==version)throw inconsistent('Index request is not bound to the current Memory version');
    return structuredClone(history.current);
  }

  async get(input:c.GetMemoryInput):Promise<c.GetMemoryResult> {
    const history=this.chain(input.subject.id,input.memory_id);
    const selected=input.version!==undefined?history.snapshots.find(s=>s.version===input.version):input.as_of?history.snapshots.filter(s=>s.changed_at<=input.as_of!).at(-1):history.current;
    if(!selected)throw new MemoryError('NO_MATCH','NO_MATCH','No published Memory at requested version or time');
    if(input.as_of){
      const publication=this.db.prepare('SELECT o.publication_scheme,o.published FROM memory_events e JOIN memory_operations o ON o.operation_id=e.operation_id WHERE e.memory_id=? AND e.to_version=?').get(input.memory_id,selected.version);
      if(!publication||publication.published!==1||publication.publication_scheme!=='final_section_v1')throw inconsistent('Legacy publication time is unaudited; exact-version/current reads remain available');
    }
    if(selected.version===history.current.version)await this.current(input.subject.id,input.memory_id);
    return c.getMemoryResultSchema.parse({request_id:input.request_id,status:'OK',data:{snapshot:selected,is_current:selected.version===history.current.version}});
  }

  async listCompanyEvents(company:string,asOf:string|null):Promise<c.MemoryEvent[]> {
    if(asOf!==null)assertHistoricalPublicationHistory(this.db,company,asOf);
    const memories=this.db.prepare('SELECT memory_id FROM memories WHERE company_id=? ORDER BY memory_id').all(company);
    const events:c.MemoryEvent[]=[];
    for(const row of memories){
      const memoryId=c.idSchema.parse(row.memory_id);
      const history=this.chain(company,memoryId);
      const visible=history.snapshots.filter(snapshot=>asOf===null||snapshot.changed_at<=asOf);
      if(!visible.length)continue;
      if(visible.at(-1)!.version===history.current.version)await this.current(company,memoryId);
      const rows=this.db.prepare('SELECT * FROM memory_events WHERE company_id=? AND memory_id=? ORDER BY to_version').all(company,memoryId);
      for(const raw of rows){
        const eventRow=z.object({event_id:c.idSchema,operation_id:c.idSchema,company_id:c.idSchema,memory_id:c.idSchema,action:c.memoryEventSchema.shape.action,subtype:c.memoryEventSchema.shape.subtype,from_version:z.number().int().positive().nullable(),to_version:z.number().int().positive(),change_reason:z.string(),evidence_refs_json:z.string(),actor_type:c.actorSchema.shape.actor_type,principal_id:c.idSchema,changed_at:c.utcSchema}).parse(raw);
        if(asOf!==null&&eventRow.changed_at>asOf)continue;
        const snapshot=history.snapshots[eventRow.to_version-1];
        if(!snapshot)throw inconsistent('Event refers to a missing Memory snapshot');
        events.push(c.memoryEventSchema.parse({
          event_id:eventRow.event_id,operation_id:eventRow.operation_id,company_id:eventRow.company_id,memory_id:eventRow.memory_id,
          action:eventRow.action,subtype:eventRow.subtype,from_version:eventRow.from_version,to_version:eventRow.to_version,
          snapshot,change_reason:eventRow.change_reason,evidence_refs:JSON.parse(eventRow.evidence_refs_json),
          actor:{actor_type:eventRow.actor_type,principal_id:eventRow.principal_id},changed_at:eventRow.changed_at,
        }));
      }
    }
    return events.sort((left,right)=>left.changed_at.localeCompare(right.changed_at)||left.event_id.localeCompare(right.event_id));
  }

  async recover():Promise<void> {
    for(const operation of this.db.prepare('SELECT * FROM memory_operations WHERE published=0 ORDER BY rowid').all()) {
      if(operation.publication_scheme!=='final_section_v1'||operation.intent_json===null)throw inconsistent('Legacy unpublished operation requires explicit audit; old publication time cannot be reused');
      const company=c.idSchema.parse(operation.company_id);
      const intent=intentSchema.parse(JSON.parse(z.string().parse(operation.intent_json)));
      const receipt=c.commitMemoryResultSchema.parse(JSON.parse(z.string().parse(operation.receipt_json)));
      if(receipt.status!=='PARTIAL'||receipt.data.outcome==='skipped'||receipt.data.operation_id!==operation.operation_id||intent.proposal.action==='SKIP')throw inconsistent('Invalid pending intent receipt');
      const memoryId=intent.metadata.memory_id;
      if(company!==intent.metadata.company_id||operation.principal_id!==intent.actor.principal_id||receipt.data.memory_id!==memoryId||receipt.data.version!==intent.metadata.version)throw inconsistent('Intent company/actor/target mismatch');
      const digest=sha256(canonical({subject:{type:'company',id:company},actor:intent.actor,proposal:intent.proposal,retrieval_status:intent.retrieval_status}));
      if(digest!==operation.payload_hash)throw inconsistent('Intent does not match original request');
      if(intent.previous){
        const head=this.chain(company,memoryId).current;
        if(canonical(head)!==canonical(intent.previous)||intent.proposal.target_memory_id!==memoryId||intent.proposal.expected_version!==head.version||intent.metadata.version!==head.version+1)throw inconsistent('Pending base version changed');
      }else if(intent.proposal.action!=='ADD'||intent.metadata.version!==1||this.db.prepare('SELECT memory_id FROM memories WHERE memory_id=?').get(memoryId))throw inconsistent('Pending ADD target already exists');
      if((intent.previous?.content_hash??null)!==operation.base_hash)throw inconsistent('Intent base hash mismatch');
      const proposal=intent.proposal;
      if(proposal.action==='INVALIDATE'){
        if(!intent.previous||intent.body!==intent.previous.body)throw inconsistent('Invalidation intent changed body');
        for(const [key,value] of Object.entries(intent.previous.metadata))if(!['version','updated_at','lifecycle_status'].includes(key)&&canonical(intent.metadata[key as keyof c.MemoryMetadata])!==canonical(value))throw inconsistent('Invalidation changed unrelated metadata');
      }else{
        if(intent.body!==proposal.proposed_memory.body)throw inconsistent('Intent body differs from proposal');
        if(canonical(businessValues(proposal.proposed_memory,proposal.proposed_memory.body))!==canonical(businessValues(intent.metadata,intent.body)))throw inconsistent('Intent business metadata differs from proposal');
      }
      try{validateApproval(proposal,intent.previous,intent.approved);}catch{throw inconsistent('Intent is missing mandatory recorded approval');}
      const states={verification_status:proposal.action==='FLAG_DISPUTE'?'disputed':intent.approved.verification_status??intent.previous?.metadata.verification_status??'unverified',risk_status:intent.approved.risk_status??intent.previous?.metadata.risk_status??null,tracking_status:intent.approved.tracking_status??intent.previous?.metadata.tracking_status??null,status_as_of:intent.approved.status_as_of??intent.previous?.metadata.status_as_of??null,lifecycle_status:proposal.action==='INVALIDATE'?'invalidated':intent.previous?.metadata.lifecycle_status??'active'};
      for(const [field,value] of Object.entries(states))if(intent.metadata[field as keyof c.MemoryMetadata]!==value)throw inconsistent('Intent states differ from recorded confirmation');
      const refs=[...intent.proposal.evidence_refs,...intent.metadata.source_refs];
      let latestEvidenceAt='0000-01-01T00:00:00.000Z';
      for(const ref of refs){
        const source=await this.readSource(company,ref,null);
        if(source.status!=='FOUND')throw inconsistent('Pending evidence no longer available');
        if(source.evidence.available_at>latestEvidenceAt)latestEvidenceAt=source.evidence.available_at;
      }
      for(const related of intent.metadata.related_memory_ids){if(related===memoryId)throw inconsistent('Pending self association');await this.current(company,related);}
      const path=memoryRelativePath(company,memoryId);
      const lastFile=operation.file_json===null?null:sourceFileSchema.parse(JSON.parse(z.string().parse(operation.file_json)));
      const retainedHash=operation.retained_candidate_hash===null?null:c.hashSchema.parse(operation.retained_candidate_hash);
      if(lastFile&&lastFile.path!==path)throw inconsistent('Pending candidate path mismatch');
      const target=await resolveDataPath(this.root,path);
      let actualHash:string|null=null;
      try {
        await lstat(target);
        const allowed=[...(intent.previous?[intent.previous.content_hash]:[]),...(lastFile?[lastFile.hash]:[]),...(retainedHash?[retainedHash]:[])];
        for(const hash of allowed){try{await readVerified(this.root,path,hash);actualHash=hash;break;}catch{ /* known before or unpublished candidate */ }}
        if(actualHash===null)throw inconsistent('Refusing unknown target bytes');
      }catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='ENOENT'))throw error;}
      // Async preparation may take arbitrarily long; its timestamps are not public history.
      const stagingPath=`companies/${company}/memories/.pending/${intent.event_id}.md`;
      const staged=sourceFile(stagingPath,serializeMemoryMarkdown(intent.metadata,intent.body));
      await materializeFile(this.root,company,staged);
      await readVerified(this.root,stagingPath,staged.hash);
      await resolveDataPath(this.root,path);
      // No await from clock allocation through file+SQL publication. The trusted service
      // cannot interleave requests in this logical finalization section.
      const publishedAt=new Date().toISOString();
      if(publishedAt<c.utcSchema.parse(operation.prepared_at)||publishedAt<latestEvidenceAt||(intent.previous&&publishedAt<intent.previous.changed_at))throw inconsistent('Clock moved backwards; withhold publication until corrected');
      const metadata=c.memoryMetadataSchema.parse({...intent.metadata,created_at:intent.previous?.metadata.created_at??publishedAt,updated_at:publishedAt});
      const text=serializeMemoryMarkdown(metadata,intent.body),hash=sha256(text);
      const snapshot=c.historicalSnapshotSchema.parse({memory_id:memoryId,version:metadata.version,changed_at:publishedAt,metadata,body:intent.body,content_hash:hash});
      const p=intent.proposal;
      const event=c.memoryEventSchema.parse({event_id:intent.event_id,operation_id:operation.operation_id,company_id:company,memory_id:memoryId,action:p.action,subtype:p.subtype,from_version:intent.previous?.version??null,to_version:metadata.version,snapshot,change_reason:p.change_reason,evidence_refs:p.evidence_refs,actor:intent.actor,changed_at:publishedAt});
      const values={...projection(metadata),file_path:path,content_hash:hash};
      // Atomically retain the target just verified as well as the next candidate.
      // If the next rename fails, another recovery must still recognize that target.
      this.db.prepare('UPDATE memory_operations SET file_json=?,retained_candidate_hash=? WHERE operation_id=? AND published=0').run(JSON.stringify(sourceFile(path,text)),actualHash,operation.operation_id!);
      this.db.exec('BEGIN IMMEDIATE');
      try{
        const columns=Object.keys(values);
        if(!intent.previous)this.db.prepare(`INSERT INTO memories(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...Object.values(values));
        else {
          const updated=this.db.prepare(`UPDATE memories SET ${columns.map(col=>`${col}=?`).join(',')} WHERE memory_id=? AND version=?`).run(...Object.values(values),memoryId,intent.previous.version);
          if(updated.changes!==1)throw new MemoryError('ERROR','VERSION_CONFLICT','Version changed before finalization');
        }
        this.db.prepare('INSERT INTO memory_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(event.event_id,operation.operation_id!,company,memoryId,event.action,event.subtype,event.from_version,event.to_version,JSON.stringify(snapshot),event.change_reason,JSON.stringify(event.evidence_refs),event.actor.actor_type,event.actor.principal_id,publishedAt);
        materializeMemorySync(target,Buffer.from(text,'utf8'));
        this.db.prepare('UPDATE memory_operations SET published=1,file_json=NULL,intent_json=NULL,retained_candidate_hash=NULL WHERE operation_id=?').run(operation.operation_id!);
        this.db.exec('COMMIT');
      }catch(error){this.db.exec('ROLLBACK');throw error;}
      // Post-publication housekeeping is not part of the authoritative version.
      await unlink(await resolveDataPath(this.root,stagingPath)).catch(()=>undefined);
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
      if(receipt.status==='OK'&&receipt.data.outcome==='skipped'){
        if(p.action!=='SKIP'||prior.published!==1||prior.file_json!==null||this.db.prepare('SELECT event_id FROM memory_events WHERE operation_id=?').get(input.operation_id))throw inconsistent('SKIP receipt action/publication/event mismatch');
        return {...receipt,request_id:input.request_id,data:{...receipt.data,replayed:true}};
      }
      if(receipt.status!=='PARTIAL'||receipt.data.outcome==='skipped'||prior.published!==1)throw inconsistent('Operation is not published');
      const history=await this.current(company,receipt.data.memory_id);
      const originalVersion=receipt.data.version;
      const original=history.snapshots.find(s=>s.version===originalVersion);
      const event=this.db.prepare('SELECT * FROM memory_events WHERE memory_id=? AND to_version=? AND operation_id=?').get(receipt.data.memory_id,receipt.data.version,input.operation_id);
      if(!original||!event)throw inconsistent('Receipt is not bound to its event');
      if(event.action!==p.action||event.subtype!==p.subtype||p.action==='SKIP')throw inconsistent('Receipt action mismatch');
      if(p.action==='ADD' ? receipt.data.version!==1 : p.target_memory_id!==receipt.data.memory_id||receipt.data.version!==p.expected_version!+1)throw inconsistent('Receipt target/version mismatch');
      if(event.principal_id!==input.auth.principal_id||event.actor_type!==input.auth.actor_type||event.change_reason!==p.change_reason||canonical(JSON.parse(z.string().parse(event.evidence_refs_json)))!==canonical(p.evidence_refs))throw inconsistent('Receipt event actor/reason/evidence mismatch');
      if('proposed_memory'in p){
        if(original.body!==p.proposed_memory.body)throw inconsistent('Receipt body does not match proposal');
        if(canonical(businessValues(p.proposed_memory,p.proposed_memory.body))!==canonical(businessValues(original.metadata,original.body)))throw inconsistent('Receipt business metadata does not match proposal');
      }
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
      this.db.prepare('INSERT INTO memory_operations(company_id,principal_id,operation_id,payload_hash,receipt_json,file_json,base_hash,published) VALUES(?,?,?,?,?,NULL,NULL,1)').run(company,input.auth.principal_id,input.operation_id,payload,JSON.stringify(receipt));return receipt;
    }
    if(p.action!=='ADD'&&!previous)throw bad('Existing target required');
    const now=new Date(Math.max(Date.now(),previous?Date.parse(previous.changed_at)+1:0)).toISOString();
    const memoryId=previous?.memory_id??`mem_${randomUUID().replaceAll('-','')}`;
    const content=p.action==='INVALIDATE'?previous!.metadata:p.proposed_memory;
    if(p.action!=='INVALIDATE')for(const related of content.related_memory_ids){if(related===memoryId)throw bad('Self association');await this.current(company,related);}
    const {suggestions,requiresRiskAdmission,required}=stateRequirements(p,previous);
    if(p.action==='UPDATE'&&p.subtype==='status_change'&&!suggestions)throw bad('status_change requires a confirmed status suggestion');
    if(previous&&p.action!=='INVALIDATE'){
      const refs=p.proposed_memory.source_refs;
      if(previous.metadata.source_refs.some((ref,index)=>canonical(ref)!==canonical(refs[index])))throw bad('Prior source order must be retained; only append is supported');
      if(p.action==='FLAG_DISPUTE'){
        const included=new Set(refs.map(canonical));
        if(p.evidence_refs.some(ref=>!included.has(canonical(ref))))throw bad('Conflict proposal must retain both prior and new evidence');
      }
    }
    let approved:StateApproval={};
    if(suggestions||requiresRiskAdmission||required.length){
      if(!this.approve)throw bad('Trusted state/risk confirmation required');
      approved=approvalSchema.parse(await this.approve(structuredClone({proposal:p,previous,evidence,auth:input.auth,reconfirmation_required:required})));
    }
    validateApproval(p,previous,approved);
    const contentMetadata=Object.fromEntries(Object.entries(content).filter(([key])=>key!=='body'));
    const metadata=c.memoryMetadataSchema.parse({...contentMetadata,memory_id:memoryId,company_id:company,version:(previous?.version??0)+1,created_at:previous?.metadata.created_at??now,updated_at:now,lifecycle_status:p.action==='INVALIDATE'?'invalidated':previous?.metadata.lifecycle_status??'active',verification_status:p.action==='FLAG_DISPUTE'?'disputed':approved.verification_status??previous?.metadata.verification_status??'unverified',risk_status:approved.risk_status??previous?.metadata.risk_status??null,tracking_status:approved.tracking_status??previous?.metadata.tracking_status??null,status_as_of:approved.status_as_of??previous?.metadata.status_as_of??null});
    const body=p.action==='INVALIDATE'?previous!.body:p.proposed_memory.body;
    if(p.action==='UPDATE'&&p.subtype==='status_change'&&previous){
      const changed=(metadata.risk_status??null)!==(previous.metadata.risk_status??null)||(metadata.tracking_status??null)!==(previous.metadata.tracking_status??null);
      const observed=metadata.tracking_status!=null&&metadata.status_as_of!=null&&previous.metadata.status_as_of!=null&&c.businessTimeBounds(metadata.status_as_of).start>c.businessTimeBounds(previous.metadata.status_as_of).start;
      if(!changed&&!observed)throw bad('status_change requires risk/tracking change or a later tracking observation');
      if(metadata.status_as_of&&previous.metadata.status_as_of&&c.businessTimeBounds(metadata.status_as_of).start<c.businessTimeBounds(previous.metadata.status_as_of).start)throw bad('status_change cannot regress observation time; use a correction proposal');
    }
    const path=memoryRelativePath(company,memoryId);
    if(!previous){try{await lstat(await resolveDataPath(this.root,path));throw inconsistent('Refusing unowned target');}catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='ENOENT'))throw error;}}
    const receipt=c.commitMemoryResultSchema.parse({request_id:input.request_id,status:'PARTIAL',data:{operation_id:input.operation_id,memory_id:memoryId,version:metadata.version,outcome:'committed',publication:'published',recovery:'indexes_pending'},error:{code:'SOURCE_UNAVAILABLE',message:'Published; FTS/Embedding synchronization pending',retryable:false}});
    const intent=intentSchema.parse({metadata,body,previous,proposal:p,approved,actor:{principal_id:input.auth.principal_id,actor_type:input.auth.actor_type},retrieval_status:input.retrieval_status,event_id:`evt_${randomUUID().replaceAll('-','')}`});
    this.db.prepare("INSERT INTO memory_operations(company_id,principal_id,operation_id,payload_hash,receipt_json,file_json,base_hash,published,intent_json,prepared_at,publication_scheme) VALUES(?,?,?,?,?,NULL,?,0,?,?,'final_section_v1')").run(company,input.auth.principal_id,input.operation_id,payload,JSON.stringify(receipt),previous?.content_hash??null,JSON.stringify(intent),new Date().toISOString());
    await this.recover();return receipt;
  }
}
