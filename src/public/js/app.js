import * as api from './api.js';

/**
 * Persist and apply the requested appearance mode.
 * "system" removes the explicit override so the CSS media query follows OS settings.
 */
export function applyTheme(mode) {
  const nextMode = ['system', 'light', 'dark'].includes(mode) ? mode : 'system';
  try {
    localStorage.setItem('jee_studio_theme', nextMode);
  } catch {
    // The current page can still change theme when storage is unavailable.
  }
  if (nextMode === 'system') {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = nextMode;
  }
  return nextMode;
}

const state = { user: null, authRequired: true, files: [], pdfFiles: [], executions: [], config: null, health: null, selectedExecution: null, stream: null, pdfExecution: null, pdfAudit: null, diagramReviews: {}, pdfFilter: 'all', pdfSearch: '', lightboxTrigger: null };
const featureMeta = [
  { id:'pdf', title:'PDF Studio', icon:'▤', description:'PDF ingestion → multi-pass extraction → diagram review → final audit.', phase:'Phase 3', enabled:true, branch:'pdf_questions' }
];
const viewTitles = { dashboard:['Dashboard','Your Phase 3 control room for verified JEE workflows.'], new:['New Automation','Describe, route, queue, and monitor a job.'], executions:['Executions','Persistent background execution history.'], pdf:['PDF Studio','Phase 3 — extraction, verification, diagram review, and final audit.'], health:['System Health','Live status of the services powering your workspace.'] };
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

function toast(message, kind='') { const el=$('#notice'); el.textContent=message; el.className=`notice ${kind}`; clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.className='notice hidden',4200); }
function formatDate(value){ if(!value)return '—'; const d=new Date(value.includes('Z')?value:`${value}Z`); return Number.isNaN(d.getTime())?value:d.toLocaleString(); }
function formatBytes(bytes){ const value=Number(bytes)||0; if(value<1024)return `${value} B`; if(value<1024*1024)return `${(value/1024).toFixed(1)} KB`; return `${(value/1024/1024).toFixed(2)} MB`; }
function aiSetupMissing(){
  const health=state.health;if(!health||health.status==='error')return false;
  const providers=[health.gemini,health.openai].filter(Boolean);
  return providers.some(provider=>provider.configured===false||provider.status==='not_configured');
}
function renderAiSetupCallouts(){const missing=aiSetupMissing();$$('[data-ai-setup-callout]').forEach(el=>el.classList.toggle('hidden',!missing));$('#homeSetupBanner')?.classList.toggle('hidden',!missing);}
function statusClass(ok){ return ok ? 'ok' : 'warn'; }

function setAuthVisible(authenticated, authRequired = state.authRequired) {
  $('#app').classList.toggle('hidden', !authenticated);
  $('#loginView').classList.toggle('hidden', authenticated);
  $('#logoutBtn').classList.toggle('hidden', !authenticated || !authRequired);
}

function closeMobileSidebar(){ $('#sidebar').classList.remove('open'); $('#sidebarBackdrop').classList.remove('visible'); $('#mobileMenu').setAttribute('aria-expanded','false'); }
function openMobileSidebar(){ $('#sidebar').classList.add('open'); $('#sidebarBackdrop').classList.add('visible'); $('#mobileMenu').setAttribute('aria-expanded','true'); }
function closeExecutionDrawer(){ $('#executionDrawer').classList.add('hidden'); if(state.stream){state.stream.close();state.stream=null;} }
function openDiagramLightbox(src,title,trigger){ state.lightboxTrigger=trigger||document.activeElement; $('#diagramLightboxImage').src=src; $('#diagramLightboxTitle').textContent=title||'Scientific diagram'; $('#diagramLightbox').classList.remove('hidden'); document.body.classList.add('modal-open'); $('#closeDiagramLightbox').focus(); }
function closeDiagramLightbox(){ const modal=$('#diagramLightbox'); if(modal.classList.contains('hidden'))return; modal.classList.add('hidden'); $('#diagramLightboxImage').removeAttribute('src'); document.body.classList.remove('modal-open'); if(state.lightboxTrigger?.focus)state.lightboxTrigger.focus(); state.lightboxTrigger=null; }

const viewToHash = { dashboard:'#home', pdf:'#create', executions:'#runs', health:'#settings' };
const hashToView = { '#home':'dashboard', '#create':'pdf', '#runs':'executions', '#settings':'health' };
function syncThemeControls() {
  let mode='system';
  try { mode=localStorage.getItem('jee_studio_theme')||'system'; } catch {}
  $$('[data-theme-mode]').forEach(button=>{
    const active=button.dataset.themeMode===mode;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  });
}
function routeFromHash() {
  const hash=decodeURIComponent(location.hash||'').toLowerCase();
  const runMatch=hash.match(/^#runs\/([^/]+)$/);
  return { view:runMatch?'executions':hashToView[hash]||'dashboard', executionId:runMatch?runMatch[1]:null };
}
function showView(name, { updateHash=true, resetScroll=true, executionId=null } = {}) {
  if (!state.user) return;
  const routeHash=viewToHash[name];
  if(updateHash && routeHash && location.hash!==routeHash) location.hash=routeHash;
  $$('.view').forEach(view=>view.classList.add('hidden'));
  const targets={dashboard:$('#dashboardView'),new:$('#newView'),pdf:$('#pdfView'),executions:$('#executionsView'),health:$('#healthView')};
  const target=targets[name]||$('#placeholderView');
  target.classList.remove('hidden');
  const [title,subtitle]=viewTitles[name]||viewTitles.dashboard;
  $('#pageTitle').textContent=({dashboard:'Home',pdf:'Create',executions:'Runs',health:'Settings'})[name]||title;
  $('#pageSubtitle').textContent=subtitle;$('#pageSubtitle').classList.toggle('hidden',name==='dashboard');
  const activeView=name==='new'?'pdf':name;
  $$('[data-view]').forEach(button=>{
    const active=button.dataset.view===activeView;
    button.classList.toggle('active',active);
    if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
  if(name==='dashboard')renderDashboard();
  if(name==='executions')renderExecutions();
  if(name==='pdf')renderPdfExecutions();
  if(name==='health'){renderStatus();$('#healthSummary').textContent=`Last checked ${new Date().toLocaleTimeString()} · ${formatStatusLabel(state.health?.status)}`;}
  if(!targets[name]){
    const meta=featureMeta.find(item=>item.id===name);
    $('#placeholderTitle').textContent=meta?.title||title||'Feature';
    $('#placeholderText').textContent=`${meta?.phase||'A future phase'} is required before this workspace can run. It is intentionally disabled rather than simulated.`;
  }
  closeMobileSidebar();
  $('#mobileMenu').setAttribute('aria-expanded','false');
  $('#avatarMenu').classList.add('hidden');
  $('#avatarBtn').setAttribute('aria-expanded','false');
  renderAiSetupCallouts();
  if(resetScroll)window.scrollTo({top:0,behavior:'instant'});
  if(executionId)showExecution(executionId,{updateHash:false});
}
function handleHashChange() {
  if(!state.user)return;
  const route=routeFromHash();
  showView(route.view,{updateHash:false,resetScroll:true,executionId:route.executionId});
}

async function refreshHealth(){ try{ state.health=await api.health(); renderStatus(); renderAiSetupCallouts(); } catch(e){ state.health={status:'error',database:{ok:false},redis:{ok:false},gemini:{configured:false},telegram:{ok:false},google:{ok:false},worker:{ok:false}}; renderStatus(); renderAiSetupCallouts(); } }
async function refreshExecutions(){ try{ const data=await api.executions(); state.executions=Array.isArray(data.executions)?data.executions:[]; renderExecutions(); if(!$('#dashboardView').classList.contains('hidden'))renderDashboard(); }catch(e){ console.error(e); } }

function formatStatusLabel(value){
  const raw=String(value || 'unknown').trim().toLowerCase();
  const labels={not_configured:'Not configured',connected:'Connected',running:'Running',ok:'Healthy',healthy:'Healthy',configured:'Configured',unknown:'Unknown',error:'Error'};
  return labels[raw] || raw.replaceAll('_',' ').replace(/\b[a-z]/g,char=>char.toUpperCase());
}

function renderStatus(){
  const h=state.health||{};const items=[['Database',h.database],['Redis',h.redis],['Gemini',h.gemini],['Telegram',h.telegram],['Google',h.google],['Worker',h.worker]];
  const html=items.map(([name,s])=>'<div class="status-card"><h4>'+escapeHtml(name)+'</h4><div class="status"><span class="dot '+(s?.ok||s?.configured?'ok':'warn')+'"></span>'+escapeHtml(formatStatusLabel(s?.status||(s?.configured?'configured':'unknown')))+'</div></div>').join('');
  $('#statusGrid').innerHTML=html;$('#healthGrid').innerHTML=html;
  const ready=items.filter(([,service])=>Boolean(service?.ok||service?.configured)).length;const allReady=ready===items.length;
  $('#homeStatusStrip').innerHTML='<span class="home-status-dot '+(allReady?'ok':'warn')+'" aria-hidden="true"></span><span class="home-status-copy">'+ready+' of 6 services ready</span><a href="#settings">View <span aria-hidden="true">→</span></a>';
}
function relativeTime(value){if(!value)return 'Recently';const date=new Date(String(value).includes('Z')?value:value+'Z');if(Number.isNaN(date.getTime()))return 'Recently';const seconds=Math.max(0,Math.floor((Date.now()-date.getTime())/1000));if(seconds<60)return 'Just now';if(seconds<3600)return Math.floor(seconds/60)+'m ago';if(seconds<86400)return Math.floor(seconds/3600)+'h ago';if(seconds<604800)return Math.floor(seconds/86400)+'d ago';return date.toLocaleDateString(undefined,{month:'short',day:'numeric'});}
function friendlyRunStatus(status){const value=String(status||'').toLowerCase();if(['completed','complete','success','succeeded'].includes(value))return ['Ready','success'];if(['queued','running','processing','pending'].includes(value))return ['Running','info'];if(['waiting_review','needs_review','review_required'].includes(value))return ['Needs review','warning'];return ['Failed','danger'];}
function renderDashboard(){
  const hour=new Date().getHours();$('#homeGreeting').textContent=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  renderStatus();renderAiSetupCallouts();const all=state.executions||[];
  const success=all.filter(x=>x.status==='completed').length,failed=all.filter(x=>x.status==='failed').length,active=all.filter(x=>['queued','running','processing'].includes(String(x.status||'').toLowerCase())).length;
  const hasRuns=all.length>0;$('#metrics').classList.toggle('hidden',!hasRuns);
  $('#metrics').innerHTML=hasRuns?[['Runs',all.length],['Ready',success],['Failed',failed],['Active',active]].map(([label,value])=>'<div class="metric-card"><div class="value">'+value+'</div><div class="label">'+label+'</div></div>').join(''):'';
  const rows=all.slice(0,5);
  $('#recentExecutions').innerHTML=rows.length?rows.map(ex=>{
    const status=friendlyRunStatus(ex.status),subject=ex.subject||ex.topic||ex.chapter||String(ex.branch||'').replaceAll('_',' '),count=ex.question_count??ex.total_questions??ex.summary?.total??ex.summary?.question_count;
    const meta=[subject,count!==undefined&&count!==null?count+' questions':null,relativeTime(ex.created_at)].filter(Boolean);
    return '<button class="home-run-row" type="button" data-execution-id="'+escapeHtml(ex.id)+'"><span class="home-run-main"><strong>'+escapeHtml(ex.topic||ex.chapter||ex.instruction||'Question set')+'</strong><span class="home-run-meta">'+meta.map(item=>'<span>'+escapeHtml(item)+'</span>').join('<i aria-hidden="true">·</i>')+'</span></span><span class="status-pill '+status[1]+'">'+status[0]+'</span><span class="home-run-arrow" aria-hidden="true">→</span></button>';
  }).join(''):'<div class="home-empty-state"><span class="home-empty-icon" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M14 7h14l8 8v25H14a4 4 0 0 1-4-4V11a4 4 0 0 1 4-4Z"/><path d="M28 7v9h8M17 25h16M17 31h11"/></svg></span><p>Your recent question sets will appear here once you run your first PDF.</p><button class="ghost-button" type="button" data-view="pdf">Create question set <span aria-hidden="true">→</span></button></div>';
}
function renderExecutions(){ renderPdfExecutions(); $('#allExecutions').innerHTML=(state.executions||[]).length?(state.executions||[]).map(executionRow).join(''):`<div class="panel empty-panel" style="margin:0;max-width:none"><p>No executions yet.</p></div>`; }
function executionRow(ex){ return `<button class="execution-item" data-execution-id="${ex.id}"><div><div class="execution-title">${escapeHtml(ex.instruction)}</div><div class="execution-meta">${ex.branch||'routing pending'} · ${formatDate(ex.created_at)}</div></div><div><span class="status-pill">${ex.status}</span></div></button>`; }
function escapeHtml(v){ return String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'); }

function collectPayload(){ return { instruction:$('#instruction').value.trim(), branch:$('#branch').value, topic:$('#topic').value.trim(), chapter:$('#chapter').value.trim(), requestedCount:$('#requestedCount').value?Number($('#requestedCount').value):null, publishToTelegram:$('#publishTelegram').checked, createGoogleDoc:$('#createGoogleDoc').checked, fileIds:state.files.map(f=>f.id) }; }
function renderFiles(){ $('#fileList').innerHTML=state.files.map(f=>`<div class="file-chip"><span>${escapeHtml(f.originalName)}</span><span class="file-meta">${escapeHtml(f.kind)} · ${formatBytes(f.sizeBytes)}</span></div>`).join(''); }
function renderRouter(output, low=false){
  const confidence=Math.max(0,Math.min(100,Math.round(Number(output?.confidence||0)*100)));
  const branch=String(output?.branch||'unknown').replaceAll('_',' ');
  const summary=output?.summary||output?.reasoning||output?.message||'The router selected a processing path based on the instruction and supplied files.';
  $('#routerPreview').textContent=JSON.stringify(output,null,2); $('#confidenceFill').style.width=`${confidence}%`;
  $('#routeDecision').classList.remove('empty-route');
  $('#routeDecision').innerHTML=`<span class="route-branch">${escapeHtml(branch.toUpperCase())}</span><strong>${low?'Manual confirmation recommended':'Route selected'}</strong><div class="route-summary">${escapeHtml(summary)}</div><div class="muted">Confidence · ${confidence}%</div>`;
  $('#routeMessage').textContent=low?'Confidence is below the routing threshold. Choose a branch manually before running.':`Ready to queue · ${confidence}% confidence`;
}


function pdfExecutionRow(ex) { return `<button class="execution-item" data-pdf-execution-id="${escapeHtml(ex.id)}"><div><div class="execution-title">${escapeHtml(ex.topic || ex.chapter || ex.instruction)}</div><div class="execution-meta">${ex.status} · ${formatDate(ex.created_at)}</div></div><span class="status-pill">${escapeHtml(ex.status)}</span></button>`; }
function renderPdfExecutions(){
  const rows=(state.executions||[]).filter(ex=>ex.branch==='pdf_questions');
  $('#pdfExecutionList').innerHTML=rows.length?rows.map(pdfExecutionRow).join(''):`<div class="empty-panel"><p>No PDF executions yet. Your safeguards are ready for the first batch.</p></div>`;
  $('#pdfPipelineSafeguards')?.classList.toggle('hidden',Boolean(rows.length));
}
function renderPdfFiles(){
  $('#pdfFileCounter').textContent=`${state.pdfFiles.length} / 30 PDFs`;
  $('#pdfFileList').innerHTML=state.pdfFiles.map(f=>`<div class="file-chip"><span>${escapeHtml(f.originalName)}</span><span class="file-meta">${formatBytes(f.sizeBytes)}</span><button type="button" class="remove-file" data-pdf-remove="${escapeHtml(f.id)}" aria-label="Remove ${escapeHtml(f.originalName)}">×</button></div>`).join('');
}
function pdfPayload(){ return { instruction:$('#pdfInstruction').value.trim(), branch:'pdf_questions', topic:$('#pdfTopic').value.trim(), chapter:$('#pdfChapter').value.trim(), requestedCount:$('#pdfRequestedCount').value?Number($('#pdfRequestedCount').value):null, publishToTelegram:false, createGoogleDoc:false, fileIds:state.pdfFiles.map(f=>f.id) }; }
async function handlePdfFiles(fileList){
  const incoming=Array.from(fileList||[]); if(!incoming.length)return;
  const capacity=30-state.pdfFiles.length;
  if(capacity<=0){toast('This batch already contains 30 PDFs. Remove a file before adding another.','error');return;}
  const pdfs=incoming.filter(file=>file.type==='application/pdf'||file.name.toLowerCase().endsWith('.pdf'));
  if(pdfs.length!==incoming.length)toast('Non-PDF files were skipped.','error');
  const selected=pdfs.slice(0,capacity);
  if(pdfs.length>capacity)toast(`Only the first ${capacity} PDFs fit in this batch.`,'error');
  if(!selected.length)return;
  try{const data=await api.uploadFiles(selected);const saved=(data.files||[]).filter(f=>f.kind==='pdf');state.pdfFiles.push(...saved);renderPdfFiles();toast(`${saved.length} PDF file(s) added to the batch.`,'success');}
  catch(e){toast(e.message,'error');}
  $('#pdfFilesInput').value='';
}
async function handlePdfRun(e){
  e.preventDefault();const payload=pdfPayload();
  if(!payload.instruction){toast('Enter the PDF processing instruction.','error');return;}
  if(!payload.fileIds.length){toast('Upload at least one PDF.','error');return;}
  try{const data=await api.runAutomation(payload);toast(`PDF execution queued: ${data.executionId}`,'success');state.pdfFiles=[];renderPdfFiles();await refreshExecutions();await showPdfExecution(data.executionId);}
  catch(err){toast(err.message,'error');}
}
async function showPdfExecution(id){
  try{
    const data=await api.pdfExecution(id);state.pdfExecution=data;state.pdfAudit=null;state.diagramReviews={};
    const [auditResult]=await Promise.allSettled([api.pdfAudit(id)]);
    if(auditResult.status==='fulfilled')state.pdfAudit=auditResult.value;
    const diagramIds=[...new Set((data.questions||[]).map(q=>q.diagram?.id).filter(Boolean))];
    const reviews=await Promise.allSettled(diagramIds.map(async diagramId=>[diagramId,await api.diagramReviews(diagramId)]));
    for(const result of reviews)if(result.status==='fulfilled')state.diagramReviews[result.value[0]]=result.value[1];
    renderPdfPreview(data);
  }catch(e){toast(e.message,'error');}
}
function renderAuditPanel(){
  const root=$('#pdfAuditPanel');
  if(!state.pdfAudit){
    root.innerHTML=`<div class="audit-head"><h3>5-Layer Final PDF Audit</h3><span class="status-pill warning">Pending</span></div><p class="muted">The final audit becomes available after PDF compilation and audit processing complete.</p><a id="compiledPdfBtn" class="primary-button audit-download hidden" href="#" target="_blank" rel="noopener">↓ Download compiled PDF</a>`;
    return;
  }
  const {audit={},compiledPdf={}}=state.pdfAudit;
  const layers=[['Structural integrity',audit.structural_ok],['Content reconciliation',audit.content_reconciled],['Visual validation',audit.visual_ok],['Diagram validation',audit.diagrams_ok],['Completion gate',audit.completion_gate_passed]];
  const rawScore=Number(audit.overall_score),score=Number.isFinite(rawScore)?Math.round(rawScore<=1?rawScore*100:rawScore):null;
  const scoreText=score===null?'—':`${score}%`;
  root.innerHTML=`<div class="audit-head"><h3>5-Layer Final PDF Audit</h3><span class="status-pill ${audit.completion_gate_passed?'success':'warning'}">${audit.completion_gate_passed?'Audit passed':'Review required'}</span></div>
    <div class="audit-overview"><div><div class="eyebrow">FINAL VALIDATION</div><p>Compiled ${escapeHtml(compiledPdf.page_count??'—')} pages · ${escapeHtml(compiledPdf.question_count??'—')} questions · ${escapeHtml(compiledPdf.diagram_count??'—')} diagrams</p></div><div class="audit-score">${escapeHtml(scoreText)}</div></div>
    <div class="audit-layers">${layers.map(([name,passed])=>`<div class="audit-layer ${passed?'pass':'fail'}"><strong>${escapeHtml(name)}</strong><span>${passed?'✓ Passed':'! Needs attention'}</span></div>`).join('')}</div>
    ${(audit.issues||[]).length?`<div class="audit-issues"><strong>Audit findings:</strong> ${escapeHtml((audit.issues||[]).map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' · '))}</div>`:''}
    <a id="compiledPdfBtn" class="primary-button audit-download" href="${api.compiledPdfUrl(state.pdfExecution.execution.id)}" target="_blank" rel="noopener">↓ Download compiled PDF</a>`;
}
function currentPdfQuestions(){
  const questions=state.pdfExecution?.questions||[],search=state.pdfSearch.trim().toLowerCase();
  return questions.filter(q=>{
    const status=String(q.status||'').toLowerCase();
    if(state.pdfFilter==='diagrams'&&!q.diagram)return false;
    if(['verified','needs_review','rejected'].includes(state.pdfFilter)&&status!==state.pdfFilter)return false;
    const haystack=[q.question_text||'',q.question_number||'',q.source_filename||'',q.id||''].join(' ').toLowerCase();
    return !search||haystack.includes(search);
  });
}
function renderPdfPreview(data){
  $('#pdfPreviewPanel').classList.remove('hidden');const s=data.summary||{};
  $('#pdfPreviewTitle').textContent=`PDF Studio · ${data.execution.id}`;
  $('#pdfPreviewSummary').textContent=`${s.total||0} questions · ${s.verified||0} verified · ${s.needs_review||0} needs review · ${s.rejected||0} rejected · ${s.duplicates||0} duplicate candidates · ${s.diagrams||0} diagrams`;
  $('#pdfFinalizeBtn').disabled=Boolean(s.needs_review||s.rejected);renderAuditPanel();renderPdfQuestionList();
}
function renderMathPreview(el){
  if(window.renderMathInElement&&el)window.renderMathInElement(el,{delimiters:[{left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},{left:'\\(',right:'\\)',display:false},{left:'$',right:'$',display:false}],throwOnError:false,strict:'ignore'});
}
function renderPdfQuestionList(){
  const questions=currentPdfQuestions();
  $('#pdfQuestionsList').innerHTML=questions.map(renderPdfQuestion).join('')||'<div class="panel empty-panel"><p>No questions match this filter.</p></div>';
  document.querySelectorAll('.math-preview').forEach(renderMathPreview);
}
function renderRubric(rubric){
  if(!rubric||typeof rubric!=='object')return '<p class="muted">No rubric breakdown was returned.</p>';
  const rows=Object.entries(rubric).slice(0,5);if(!rows.length)return '<p class="muted">No rubric breakdown was returned.</p>';
  return `<div class="rubric-list">${rows.map(([key,value])=>`<div class="rubric-row criterion"><span>${escapeHtml(key.replaceAll('_',' '))}</span><strong>${escapeHtml(typeof value==='object'?JSON.stringify(value):value)}</strong></div>`).join('')}</div>`;
}
function renderDiagramReview(diagram){
  if(!diagram)return '';
  const result=state.diagramReviews[diagram.id],reviews=result?.reviews||[],latest=reviews[reviews.length-1];
  const raw=latest?.score,parsed=raw===null||raw===undefined||raw===''?NaN:Number(raw),score=Number.isFinite(parsed)?Math.max(0,Math.min(100,Math.round(parsed<=1?parsed*100:parsed))):null;
  const approved=score!==null&&score>=90;
  return `<div class="diagram-meta"><span class="status-pill info">7-tool diagram engine</span><span class="status-pill ${approved?'success':'warning'}">${score===null?'Vision review pending':approved?'Vision approved':'Review below threshold'}</span></div>
    <div class="diagram-score-wrap"><div class="diagram-score-line"><strong class="diagram-score">${score===null?'—':`${score}%`}</strong><span class="diagram-score-note">Vision Approval · 90% target</span></div><div class="score-track" role="meter" aria-label="Vision approval score" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${score??0}"><span style="width:${score??0}%"></span><i class="score-threshold" aria-hidden="true"></i></div></div>
    ${latest?`<details class="diagram-review"><summary>5-criterion rubric · ${reviews.length} review(s)</summary><p class="muted">${escapeHtml(latest.decision||'Review completed')} · ${escapeHtml(latest.reviewer_provider||'Vision reviewer')}</p>${renderRubric(latest.rubric)}${latest.critique?`<p class="muted">${escapeHtml(latest.critique)}</p>`:''}${(latest.hardFailures||[]).length?`<div class="review-issues">Hard checks: ${escapeHtml(latest.hardFailures.join(' · '))}</div>`:''}</details>`:'<p class="muted">Diagram review data is not available yet.</p>'}`;
}
function renderPdfQuestion(q){
  const issues=q.issues||[],opts=q.options||[],cls=q.status==='rejected'?'rejected':q.status==='needs_review'?'needs-review':'';
  const question=String(q.question_text||''),diagramId=q.diagram?.id;
  const diagram=diagramId?`<div class="diagram-column"><div class="inspector-label">Generated scientific diagram</div><button type="button" class="diagram-zoom-button" data-diagram-zoom="/api/pdf/diagrams/${encodeURIComponent(diagramId)}" data-diagram-title="${escapeHtml(q.question_number||q.id)}"><img class="diagram-preview" src="/api/pdf/diagrams/${encodeURIComponent(diagramId)}" alt="Generated educational diagram — click to zoom" loading="lazy" /></button>${renderDiagramReview(q.diagram)}</div>`:'<div class="diagram-column empty"><div><div class="inspector-label">Diagram preview</div><p>No generated diagram is attached to this question.</p></div></div>';
  return `<article class="question-card ${cls}" data-question-card="${escapeHtml(q.id)}">
    <div class="question-head"><div><div class="question-id">${escapeHtml(q.question_number||q.id)}</div><div class="question-source">${escapeHtml(q.source_filename||'source')} · pages ${escapeHtml(q.source_page_start)}–${escapeHtml(q.source_page_end)} · ${escapeHtml(String(q.status||'').replaceAll('_',' '))}</div></div><span class="status-pill ${escapeHtml(q.status)}">${escapeHtml(String(q.status||'').replaceAll('_',' '))}</span></div>
    <div class="question-inspector"><div class="inspector-column"><div class="inspector-label">Question & answer options</div><textarea class="question-textarea" data-question-text aria-label="Edit extracted question">${escapeHtml(question)}</textarea><div class="math-preview" aria-label="Live KaTeX mathematical preview">${escapeHtml(question)}</div><div class="option-grid">${opts.map((o,i)=>`<input class="option-input" data-option value="${escapeHtml(o)}" placeholder="Option ${String.fromCharCode(65+i)}" aria-label="Option ${String.fromCharCode(65+i)}" />`).join('')}</div>${issues.length?`<div class="review-issues"><strong>Issues:</strong> ${escapeHtml(issues.join(' · '))}</div>`:''}${q.duplicate_candidate?'<div class="review-issues"><strong>Duplicate candidate:</strong> review against another extracted question before finalizing.</div>':''}</div><div class="inspector-column">${diagram}</div></div>
    <div class="question-actions"><button class="ghost-button" data-q-action="save" data-question-id="${escapeHtml(q.id)}">Save edit</button><button class="ghost-button" data-q-action="approve" data-question-id="${escapeHtml(q.id)}">Approve</button><button class="ghost-button" data-q-action="reject" data-question-id="${escapeHtml(q.id)}">Reject</button><button class="ghost-button" data-q-action="regenerate" data-question-id="${escapeHtml(q.id)}">Regenerate</button></div>
  </article>`;
}
async function handlePdfQuestionAction(action,id,card){
  try{
    if(action==='save'){const text=card.querySelector('[data-question-text]').value.trim();const options=[...card.querySelectorAll('[data-option]')].map(x=>x.value.trim()).filter(Boolean);await api.updatePdfQuestion(id,{questionText:text,options});toast('Question edit saved as a new version.','success');}
    else if(action==='approve'){await api.approvePdfQuestion(id);toast('Question approved.','success');}
    else if(action==='reject'){await api.rejectPdfQuestion(id);toast('Question rejected.','success');}
    else if(action==='regenerate'){await api.regeneratePdfQuestion(id);toast('Regeneration queued. Refreshing shortly.','success');}
    if(state.pdfExecution)await showPdfExecution(state.pdfExecution.execution.id);
  }catch(e){toast(e.message,'error');}
}

async function handleFiles(files){ if(!files.length)return; try{ const data=await api.uploadFiles([...files]); state.files.push(...data.files); renderFiles(); toast(`${data.files.length} file(s) uploaded.`, 'success'); }catch(e){ toast(e.message,'error'); } }

async function handlePreview(){ const payload=collectPayload(); if(!payload.instruction){toast('Enter an instruction first.','error');return;} try{const data=await api.previewRouter(payload); renderRouter(data.output,data.lowConfidence); if(data.lowConfidence) toast('Router confidence is low; choose a branch manually before running.','error');}catch(e){toast(e.message,'error');}}

async function handleRun(event){ event.preventDefault(); const payload=collectPayload(); if(!payload.instruction){toast('Enter an instruction.','error');return;} try{const data=await api.runAutomation(payload); toast(`Execution queued: ${data.executionId}`,'success'); showExecution(data.executionId); refreshExecutions(); }catch(e){toast(e.message,'error');}}

async function showExecution(id,{updateHash=true}={}){ if(updateHash){const nextHash=`#runs/${encodeURIComponent(id)}`;if(location.hash!==nextHash)location.hash=nextHash;} const drawer=$('#executionDrawer'); drawer.classList.remove('hidden'); $('#drawerTitle').textContent=id; $('#drawerStatus').textContent='Loading…'; $('#drawerSteps').innerHTML=''; $('#drawerLogs').textContent=''; try{ const data=await api.execution(id); renderDrawer(data); subscribeExecution(id); }catch(e){toast(e.message,'error');}}
function renderDrawer(data){ state.selectedExecution=data; $('#drawerStatus').textContent=`${data.status} · ${data.branch||'routing pending'} · ${data.progress||0}%`; $('#drawerProgress').style.width=`${data.progress||0}%`; $('#drawerSteps').innerHTML=(data.steps||[]).map(s=>`<div class="step"><div class="state">${s.status==='completed'?'✓':s.status==='running'?'⏳':s.status==='failed'?'!':'○'}</div><div><div class="name">${escapeHtml(s.action)}</div><div class="meta">${s.service} · ${s.status}${s.error_message?` · ${escapeHtml(s.error_message)}`:''}</div></div><div class="meta">${s.duration_ms?`${s.duration_ms}ms`:''}</div></div>`).join(''); }
function subscribeExecution(id){ if(state.stream)state.stream.close(); const es=new EventSource(`/api/automations/executions/${encodeURIComponent(id)}/events`,{withCredentials:true}); state.stream=es; es.onmessage=()=>refreshDrawer(id); es.addEventListener('execution.progress',()=>refreshDrawer(id)); es.addEventListener('execution.completed',()=>refreshDrawer(id)); es.addEventListener('execution.waiting_review',()=>refreshDrawer(id)); es.addEventListener('execution.failed',()=>refreshDrawer(id)); es.onerror=()=>{}; }
async function refreshDrawer(id){ try{const data=await api.execution(id); renderDrawer(data); if(['completed','failed','cancelled'].includes(data.status)&&state.stream){state.stream.close();state.stream=null;} refreshExecutions(); }catch{} }

$('#togglePassword').addEventListener('click',()=>{
  const input=$('#loginPassword'),button=$('#togglePassword'),visible=input.type==='password';
  input.type=visible?'text':'password';
  button.setAttribute('aria-label',visible?'Hide password':'Show password');
  button.setAttribute('aria-pressed',String(visible));
  button.innerHTML=visible
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.1 0 9.5 7 9.5 7a16 16 0 0 1-3.1 3.8M6.2 6.2C3.9 7.8 2.5 12 2.5 12s3.4 7 9.5 7c1.2 0 2.3-.3 3.3-.7"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/></svg>';
});
$('#loginForm').addEventListener('submit',async e=>{e.preventDefault();try{const data=await api.login({email:$('#loginEmail').value.trim(),password:$('#loginPassword').value,rememberMe:$('#rememberMe').checked});state.user=data.user;state.authRequired=data.authRequired!==false;setAuthVisible(true,state.authRequired);$('#userBadge').textContent=data.user.email;$('#userAvatarInitial').textContent=(data.user.email||'P').trim().charAt(0).toUpperCase();syncThemeControls();showView('dashboard');await Promise.all([refreshHealth(),refreshExecutions()]);}catch(err){toast(err.message,'error');}});
$('#logoutBtn').addEventListener('click',async()=>{try{await api.logout();}finally{state.user=null;setAuthVisible(false);location.reload();}});
$('#mobileMenu').addEventListener('click',()=>$('#sidebar').classList.contains('open')?closeMobileSidebar():openMobileSidebar());
$('#avatarBtn').addEventListener('click',()=>{
  const menu=$('#avatarMenu'),open=menu.classList.contains('hidden');
  menu.classList.toggle('hidden',!open);
  $('#avatarBtn').setAttribute('aria-expanded',String(open));
});
document.addEventListener('click',event=>{
  if(!event.target.closest('.avatar-wrap')){$('#avatarMenu').classList.add('hidden');$('#avatarBtn').setAttribute('aria-expanded','false');}
  const themeButton=event.target.closest('[data-theme-mode]');
  if(themeButton){applyTheme(themeButton.dataset.themeMode);syncThemeControls();}
});
window.addEventListener('hashchange',handleHashChange);
$('#sidebarBackdrop').addEventListener('click',closeMobileSidebar);
$('#closeDrawer').addEventListener('click',closeExecutionDrawer);
$('#executionDrawer').addEventListener('click',e=>{if(e.target===$('#executionDrawer'))closeExecutionDrawer();});
$('#closeDiagramLightbox').addEventListener('click',closeDiagramLightbox);
$('#diagramLightbox').addEventListener('click',e=>{if(e.target===$('#diagramLightbox'))closeDiagramLightbox();});
document.addEventListener('keydown',e=>{if(e.key!=='Escape')return;if(!$('#avatarMenu').classList.contains('hidden')){$('#avatarMenu').classList.add('hidden');$('#avatarBtn').setAttribute('aria-expanded','false');$('#avatarBtn').focus();return;}if(!$('#diagramLightbox').classList.contains('hidden')){closeDiagramLightbox();return;}if(!$('#executionDrawer').classList.contains('hidden')){closeExecutionDrawer();return;}if($('#sidebar').classList.contains('open'))closeMobileSidebar();});
$('#uploadDrop').addEventListener('click',()=>$('#filesInput').click());
$('#filesInput').addEventListener('change',e=>handleFiles(e.target.files));
$('#previewRoute').addEventListener('click',handlePreview);
$('#automationForm').addEventListener('submit',handleRun);


$('#pdfUploadDrop').addEventListener('click',e=>{if(e.target===e.currentTarget||e.target.closest('.drop-copy,.upload-icon,.file-counter'))$('#pdfFilesInput').click();});
$('#pdfUploadDrop').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('#pdfFilesInput').click();}});
$('#pdfFilesInput').addEventListener('change',e=>handlePdfFiles(e.target.files));
for(const eventName of ['dragenter','dragover'])$('#pdfUploadDrop').addEventListener(eventName,e=>{e.preventDefault();$('#pdfUploadDrop').classList.add('drag-over');});
for(const eventName of ['dragleave','drop'])$('#pdfUploadDrop').addEventListener(eventName,e=>{e.preventDefault();$('#pdfUploadDrop').classList.remove('drag-over');if(eventName==='drop')handlePdfFiles(e.dataTransfer.files);});
$('#pdfQuestionSearch').addEventListener('input',e=>{state.pdfSearch=e.target.value;renderPdfQuestionList();});
$('#refreshHealthBtn').addEventListener('click',async()=>{await refreshHealth();$('#healthSummary').textContent=`Last checked ${new Date().toLocaleTimeString()} · ${formatStatusLabel(state.health?.status)}`;});
$('#pdfForm').addEventListener('submit',handlePdfRun);
$('#pdfFinalizeBtn').addEventListener('click',async()=>{ if(!state.pdfExecution)return; try{await api.finalizePdfExecution(state.pdfExecution.execution.id);toast('PDF execution finalized.','success');await showPdfExecution(state.pdfExecution.execution.id);await refreshExecutions();}catch(e){toast(e.message,'error');} });
$('#pdfQuestionsList').addEventListener('input',e=>{
  if(!e.target.matches('[data-question-text]'))return;
  const preview=e.target.closest('[data-question-card]')?.querySelector('.math-preview');
  if(!preview)return;
  preview.textContent=e.target.value;
  renderMathPreview(preview);
});
$('#pdfRunNew').addEventListener('click',()=>{ window.scrollTo({top:0,behavior:'smooth'}); $('#pdfInstruction').focus(); });

document.addEventListener('click',e=>{
  const zoom=e.target.closest('[data-diagram-zoom]');
  if(zoom){openDiagramLightbox(zoom.dataset.diagramZoom,zoom.dataset.diagramTitle,zoom);return;}
  const removePdf=e.target.closest('[data-pdf-remove]');
  if(removePdf){state.pdfFiles=state.pdfFiles.filter(file=>file.id!==removePdf.dataset.pdfRemove);renderPdfFiles();return;}
  const filter=e.target.closest('[data-pdf-filter]');
  if(filter){state.pdfFilter=filter.dataset.pdfFilter;$$('[data-pdf-filter]').forEach(tab=>{const active=tab===filter;tab.classList.toggle('active',active);tab.setAttribute('aria-selected',String(active));});renderPdfQuestionList();return;}
  const pdfExec=e.target.closest('[data-pdf-execution-id]');
  if(pdfExec){ showPdfExecution(pdfExec.dataset.pdfExecutionId); return; }
  const action=e.target.closest('[data-q-action]');
  if(action){ const card=action.closest('[data-question-card]'); handlePdfQuestionAction(action.dataset.qAction,action.dataset.questionId,card); return; }
});

document.addEventListener('click',e=>{ const viewButton=e.target.closest('[data-view]'); if(viewButton){const view=viewButton.dataset.view; if(viewButton.dataset.branch){$('#branch').value=viewButton.dataset.branch;} showView(view); return;} const row=e.target.closest('[data-execution-id]'); if(row)showExecution(row.dataset.executionId); });

(async function boot(){
  let me;
  try {
    me = await api.getMe();
  } catch (error) {
    // Only failure to establish the session should send the visitor to login.
    state.user = null;
    setAuthVisible(false);
    $('#bootView').classList.add('hidden');
    return;
  }

  // Authentication succeeded: enter the application before loading optional
  // dashboard data. A health/execution/UI failure must not undo authentication.
  state.user = me.user;
  state.authRequired = me.authRequired !== false;
  setAuthVisible(true, state.authRequired);
  $('#bootView').classList.add('hidden');
  $('#userBadge').textContent = me.user.email;
  $('#userAvatarInitial').textContent = (me.user.email||'P').trim().charAt(0).toUpperCase();
  syncThemeControls();
  const initialRoute=location.hash?routeFromHash():{view:'dashboard',executionId:null};
  showView(initialRoute.view,{updateHash:false,resetScroll:false,executionId:initialRoute.executionId});
  if(!location.hash)history.replaceState(null,'','#home');

  try {
    await Promise.all([refreshHealth(), refreshExecutions()]);
  } catch (error) {
    console.error('Dashboard initialization failed after authentication:', error);
    toast('Dashboard opened, but some status data could not be loaded.', 'error');
  }
})();
