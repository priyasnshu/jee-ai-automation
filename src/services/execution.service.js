import { dbGet, dbAll, dbRun, dbTransaction } from '../database/index.js';
import { internalId } from '../utils/ids.js';
import { json, safeJsonParse } from '../utils/json.js';

export const STEP_STATUS = Object.freeze(['queued','running','completed','failed','skipped','cancelled']);

async function emitEvent(executionId,eventType,payload={},tx=null) {
  const run = tx ? tx.run.bind(tx) : dbRun;
  await run('INSERT INTO execution_events (execution_id,event_type,payload_json) VALUES (?,?,?)',[executionId,eventType,json(payload)]);
}

export async function createExecution({userId,instruction,branch=null,confidence=null,topic=null,chapter=null,requestedCount=null,publishToTelegram=false,createGoogleDoc=false,priority='normal'}) {
  const id=internalId('exec');
  await dbTransaction(async tx => {
    await tx.run(`INSERT INTO executions (id,user_id,branch,confidence,instruction,topic,chapter,status,priority,requested_count,publish_to_telegram,create_google_doc)
      VALUES (?,?,?,?,?,?,?,'queued',?,?,?,?)`,[id,userId,branch,confidence,instruction,topic,chapter,priority,requestedCount,publishToTelegram?1:0,createGoogleDoc?1:0]);
    await emitEvent(id,'execution.created',{status:'queued'},tx);
  });
  return getExecution(id,userId);
}

export async function getExecution(id,userId) {
  const row=await dbGet('SELECT * FROM executions WHERE id=? AND user_id=?',[id,userId]);
  if(!row)return null;
  row.router_output=safeJsonParse(row.router_output_json);
  row.steps=await dbAll('SELECT * FROM execution_steps WHERE execution_id=? ORDER BY step_order ASC',[id]);
  for(const step of row.steps)step.metadata=safeJsonParse(step.metadata_json);
  return row;
}
export async function listExecutions(userId,limit=30) {
  return dbAll('SELECT * FROM executions WHERE user_id=? ORDER BY created_at DESC LIMIT ?',[userId,Math.min(Math.max(Number(limit)||30,1),100)]);
}
export async function setExecutionRouterOutput(executionId,output) {
  await dbTransaction(async tx => {
    await tx.run(`UPDATE executions SET branch=?,confidence=?,topic=?,chapter=?,requested_count=?,publish_to_telegram=?,create_google_doc=?,priority=?,router_output_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      [output.branch,output.confidence,output.topic??null,output.chapter??null,output.requested_count??null,output.publish_to_telegram?1:0,output.create_google_doc?1:0,output.priority,json(output),executionId]);
    await emitEvent(executionId,'router.completed',output,tx);
  });
}
export async function updateExecutionStatus(executionId,status,extra={}) {
  const fields=['status=?','updated_at=CURRENT_TIMESTAMP'],values=[status];
  if(typeof extra.progress==='number'){fields.push('progress=?');values.push(Math.round(extra.progress));}
  if(extra.errorCode!==undefined){fields.push('error_code=?');values.push(extra.errorCode);}
  if(extra.errorMessage!==undefined){fields.push('error_message=?');values.push(extra.errorMessage);}
  if(extra.resumeAt!==undefined){fields.push('resume_at=?');values.push(extra.resumeAt);}
  if(status==='running'){fields.push('started_at=COALESCE(started_at,CURRENT_TIMESTAMP)','resume_at=NULL');}
  if(['completed','failed','cancelled'].includes(status))fields.push('completed_at=CURRENT_TIMESTAMP');
  await dbTransaction(async tx => {
    await tx.run(`UPDATE executions SET ${fields.join(',')} WHERE id=?`,[...values,executionId]);
    await emitEvent(executionId,`execution.${status}`,{status,...extra},tx);
  });
}
export async function createStep(executionId,stepOrder,service,action) {
  const id=internalId('step');
  await dbTransaction(async tx => {
    await tx.run(`INSERT INTO execution_steps (id,execution_id,step_order,service,action,status) VALUES (?,?,?,?,?,'queued')`,[id,executionId,stepOrder,service,action]);
    await emitEvent(executionId,'step.created',{stepId:id,stepOrder,service,action,status:'queued'},tx);
  });
  return id;
}
export async function updateStep(stepId,status,metadata={},errorMessage=null) {
  const existing=await dbGet('SELECT * FROM execution_steps WHERE id=?',[stepId]);
  if(!existing)return;
  const startedAt=status==='running'?'COALESCE(started_at,CURRENT_TIMESTAMP)':'started_at';
  const completed=['completed','failed','skipped','cancelled'].includes(status);
  const completedAt=completed?'CURRENT_TIMESTAMP':'completed_at';
  const durationSql=completed?'?':'duration_ms';
  const started=existing.started_at ? Date.parse(existing.started_at) : Date.now();
  const durationValue=Math.max(0,Date.now()-(Number.isFinite(started)?started:Date.now()));
  const values=completed?[status,json(metadata),errorMessage,durationValue,stepId]:[status,json(metadata),errorMessage,stepId];
  await dbTransaction(async tx => {
    await tx.run(`UPDATE execution_steps SET status=?,metadata_json=?,error_message=?,started_at=${startedAt},completed_at=${completedAt},duration_ms=${durationSql} WHERE id=?`,values);
    await emitEvent(existing.execution_id,'step.updated',{stepId,status,metadata,errorMessage},tx);
  });
}
export async function updateExecutionProgress(executionId,progress) {
  const normalized=Math.max(0,Math.min(100,Math.round(progress)));
  await dbTransaction(async tx => {
    await tx.run('UPDATE executions SET progress=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',[normalized,executionId]);
    await emitEvent(executionId,'execution.progress',{progress:normalized},tx);
  });
}
export async function logExecution(executionId,service,action,level,message,metadata={}) {
  await emitEvent(executionId,'log',{service,action,level,message,metadata});
}
export async function listEvents(executionId,afterId=0) {
  const rows=await dbAll('SELECT id,event_type,payload_json,created_at FROM execution_events WHERE execution_id=? AND id>? ORDER BY id ASC LIMIT 200',[executionId,afterId]);
  return rows.map(r=>({id:r.id,event_type:r.event_type,payload:safeJsonParse(r.payload_json,{}),created_at:r.created_at}));
}
