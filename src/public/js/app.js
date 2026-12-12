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

const state = { user: null, authRequired: true, files: [], pdfFiles: [], filesUploading: false, pdfFilesUploading: false, pendingFiles: [], pendingPdfFiles: [], filesUploadError: null, pdfFilesUploadError: null, executions: [], executionsLoading: true, executionsError: null, runsFilter: 'all', runDetailId: null, runDetailData: null, config: null, health: null, healthLoading: true, healthError: null, healthLastChecked: null, selectedExecution: null, stream: null, pdfExecution: null, pdfAudit: null, diagramReviews: {}, pdfFilter: 'all', pdfSearch: '', lightboxTrigger: null };
const featureMeta = [
  { id:'pdf', title:'PDF Studio', icon:'▤', description:'PDF ingestion → multi-pass extraction → diagram review → final audit.', phase:'Phase 3', enabled:true, branch:'pdf_questions' }
];
const viewTitles = { dashboard:['Home','Your workspace for JEE study workflows.'], new:['Create','Describe, route, and start a task.'], executions:['Runs','Your recent and active study tasks.'], pdf:['Create','Build a question set from PDFs or a custom task.'], health:['Settings','Service status and appearance.'] };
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
function renderAiSetupCallouts(){const missing=aiSetupMissing();$$('[data-ai-setup-callout]').forEach(el=>el.classList.toggle('hidden',!missing));$('#homeSetupBanner')?.classList.toggle('hidden',!missing);$('#createSetupBanner')?.classList.toggle('hidden',!missing);}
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
function routeFromHash(){const raw=location.hash||'',match=raw.match(/^#runs\/([^/]+)$/i);let id=null;if(match){try{id=decodeURIComponent(match[1]);}catch{id=match[1];}}return{view:match?'executions':hashToView[raw.toLowerCase()]||'dashboard',executionId:id};}
function showView(name, { updateHash=true, resetScroll=true, executionId=null } = {}) {
  if (!state.user) return;
  const routeHash=viewToHash[name];
  if(updateHash && routeHash && location.hash!==routeHash) location.hash=routeHash;
  $$('.view').forEach(view=>view.classList.add('hidden'));
  const targets={dashboard:$('#dashboardView'),new:$('#pdfView'),pdf:$('#pdfView'),executions:$('#executionsView'),health:$('#healthView')};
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
  if(name==='executions'){renderExecutions();if(!executionId){$('#runDetailView').classList.add('hidden');$('#runListPanel').classList.remove('hidden');state.runDetailId=null;refreshExecutions();}}
  if(name==='pdf'||name==='new')updateCreateValidation();
  if(name==='health'){renderStatus();if(!state.health&&!state.healthLoading&&!state.healthError)refreshHealth();}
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
  if(executionId)showRunDetail(executionId,{updateHash:false});
}
function handleHashChange(){if(!state.user)return;const route=routeFromHash();if(route.view==='executions'&&!route.executionId&&state.runDetailId){state.runDetailId=null;state.runDetailData=null;if(state.stream){state.stream.close();state.stream=null;}}showView(route.view,{updateHash:false,resetScroll:true,executionId:route.executionId});if(route.view==='executions'&&!route.executionId){$('#runDetailView').classList.add('hidden');$('#runListPanel').classList.remove('hidden');refreshExecutions();}}

function renderHealthLoading(){const skeleton=Array.from({length:6},()=>'<div class="settings-service-skeleton"><i></i><i></i></div>').join('');$('#healthGrid').innerHTML=skeleton;$('#healthSummary').textContent=state.healthLastChecked?'Refreshing · Last checked '+state.healthLastChecked.toLocaleTimeString():'Checking service status…';$('#homeStatusStrip').innerHTML='<span class="home-status-dot warn" aria-hidden="true"></span><span class="home-status-copy">Checking service status…</span><a href="#settings">View</a>';}
async function refreshHealth(){state.healthLoading=true;state.healthError=null;renderHealthLoading();try{state.health=await api.health();}catch(e){if(e.data&&(e.data.database||e.data.redis||e.data.worker||e.data.gemini||e.data.telegram||e.data.google)){state.health=e.data;}else{state.health=null;state.healthError=e;}}finally{state.healthLoading=false;state.healthLastChecked=new Date();renderStatus();renderAiSetupCallouts();}}
async function refreshExecutions(){state.executionsError=null;state.executionsLoading=true;renderExecutions();if(!$('#dashboardView').classList.contains('hidden'))renderDashboard();try{const data=await api.executions();state.executions=Array.isArray(data.executions)?data.executions:[];}catch(e){state.executionsError=e;console.error('Runs could not be loaded:',e);}finally{state.executionsLoading=false;renderExecutions();if(!$('#dashboardView').classList.contains('hidden'))renderDashboard();}}

function formatStatusLabel(value){const raw=String(value||'unknown').trim().toLowerCase();const labels={not_configured:'Setup needed',connected:'Ready',running:'Ready',ok:'Ready',healthy:'Ready',configured:'Ready',mock:'Ready',unknown:'Failed',error:'Failed',stale:'Failed',not_seen:'Failed',degraded:'Failed'};return labels[raw]||'Failed';}
function serviceReadiness(service){if(!service)return{label:'Failed',kind:'failed'};const status=String(service.status||'').toLowerCase();if(service.configured===false||['not_configured','disabled','missing','mock'].includes(status))return{label:'Setup needed',kind:'warning'};if(service.ok===false||['error','failed','stale','not_seen','unknown','degraded'].includes(status))return{label:'Failed',kind:'failed'};if(service.ok===true||['connected','running','ok','healthy'].includes(status))return{label:'Ready',kind:'success'};if(service.configured===true||status==='configured')return{label:'Ready',kind:'success'};return{label:'Failed',kind:'failed'};}
function renderStatus(){if(state.healthLoading){renderHealthLoading();return;}if(state.healthError){$('#healthGrid').innerHTML='<div class="settings-state settings-state-error"><span class="settings-state-icon" aria-hidden="true">!</span><p>Service status could not be loaded. Check your connection and try again.</p><button class="ghost-button" type="button" data-health-retry>Retry</button></div>';$('#healthSummary').textContent='Last checked '+state.healthLastChecked.toLocaleTimeString()+' · Unable to reach health checks';$('#homeStatusStrip').innerHTML='<span class="home-status-dot warn" aria-hidden="true"></span><span class="home-status-copy">Service status unavailable</span><button class="text-retry-button" type="button" data-health-retry>Retry</button><a href="#settings">Settings</a>';return;}const h=state.health||{},items=[['Database',h.database,'Persistent workspace data'],['Redis',h.redis,'Background job queue'],['Worker',h.worker,'Automation processing'],['Gemini AI',h.gemini,'Question extraction and verification'],['Telegram',h.telegram,'Channel publishing'],['Google Docs',h.google,'Document export']];const html=items.map(([name,s,description])=>{const status=serviceReadiness(s);return '<article class="settings-service-row"><div class="settings-service-copy"><strong>'+escapeHtml(name)+'</strong><span>'+escapeHtml(description)+'</span></div><span class="status-pill '+status.kind+'">'+status.label+'</span></article>';}).join('');$('#healthGrid').innerHTML=html;$('#statusGrid').innerHTML=html;const ready=items.filter(([,service])=>serviceReadiness(service).label==='Ready').length;const setup=items.filter(([,service])=>serviceReadiness(service).label==='Setup needed').length;$('#healthSummary').textContent='Last checked '+(state.healthLastChecked?state.healthLastChecked.toLocaleTimeString():'Not checked yet')+' · '+ready+' ready · '+setup+' setup needed';$('#homeStatusStrip').innerHTML='<span class="home-status-dot '+(ready===items.length?'ok':'warn')+'" aria-hidden="true"></span><span class="home-status-copy">'+ready+' of 6 services ready</span><a href="#settings">View <span aria-hidden="true">→</span></a>';}
function relativeTime(value){if(!value)return 'Recently';const date=new Date(String(value).includes('Z')?value:value+'Z');if(Number.isNaN(date.getTime()))return 'Recently';const seconds=Math.max(0,Math.floor((Date.now()-date.getTime())/1000));if(seconds<60)return 'Just now';if(seconds<3600)return Math.floor(seconds/60)+'m ago';if(seconds<86400)return Math.floor(seconds/3600)+'h ago';if(seconds<604800)return Math.floor(seconds/86400)+'d ago';return date.toLocaleDateString(undefined,{month:'short',day:'numeric'});}
function friendlyRunStatus(status){const value=String(status||'').toLowerCase();if(['completed','complete','success','succeeded'].includes(value))return ['Ready','success'];if(['queued','running','processing','pending'].includes(value))return ['Running','info'];if(['waiting_review','needs_review','review_required'].includes(value))return ['Needs review','warning'];return ['Failed','danger'];}
function renderDashboard(){const hour=new Date().getHours();$('#homeGreeting').textContent=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';renderStatus();renderAiSetupCallouts();const all=state.executions||[];const success=all.filter(x=>x.status==='completed').length,failed=all.filter(x=>x.status==='failed').length,active=all.filter(x=>['queued','running','processing'].includes(String(x.status||'').toLowerCase())).length;const hasRuns=all.length>0;$('#metrics').classList.toggle('hidden',!hasRuns);$('#metrics').innerHTML=hasRuns?[['Runs',all.length],['Ready',success],['Failed',failed],['Active',active]].map(([label,value])=>'<div class="metric-card"><div class="value">'+value+'</div><div class="label">'+label+'</div></div>').join(''):'';const rows=all.slice(0,5);if(state.executionsLoading){$('#recentExecutions').innerHTML='<div class="home-skeleton" aria-label="Loading recent runs">'+Array.from({length:3},()=>'<div class="home-skeleton-row"><i></i><i></i></div>').join('')+'</div>';return;}if(state.executionsError){$('#recentExecutions').innerHTML='<div class="home-empty-state home-error-state"><span class="home-empty-icon" aria-hidden="true">!</span><p>Recent runs could not be loaded. Please try again.</p><button class="ghost-button" type="button" data-executions-retry>Retry</button></div>';return;}$('#recentExecutions').innerHTML=rows.length?rows.map(ex=>{const status=friendlyRunStatus(ex.status),subject=ex.subject||ex.topic||ex.chapter||String(ex.branch||'').replaceAll('_',' '),count=ex.question_count??ex.total_questions??ex.summary?.total??ex.summary?.question_count;const meta=[subject,count!==undefined&&count!==null?count+' questions':null,relativeTime(ex.created_at)].filter(Boolean);return '<button class="home-run-row" type="button" data-execution-id="'+escapeHtml(ex.id)+'"><span class="home-run-main"><strong>'+escapeHtml(ex.topic||ex.chapter||ex.instruction||'Question set')+'</strong><span class="home-run-meta">'+meta.map(item=>'<span>'+escapeHtml(item)+'</span>').join('<i aria-hidden="true">·</i>')+'</span></span><span class="status-pill '+status[1]+'">'+status[0]+'</span><span class="home-run-arrow" aria-hidden="true">→</span></button>';}).join(''):'<div class="home-empty-state"><span class="home-empty-icon" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M14 7h14l8 8v25H14a4 4 0 0 1-4-4V11a4 4 0 0 1 4-4Z"/><path d="M28 7v9h8M17 25h16M17 31h11"/></svg></span><p>Your recent question sets will appear here after your first run.</p><button class="primary-button" type="button" data-view="pdf">Create question set</button></div>';}
function runSubject(ex){return ex.subject||ex.metadata?.subject||ex.subject_name||'';}function runTitle(ex){return ex.topic||ex.chapter||ex.instruction||'Question set';}function runCount(ex){return ex.question_count??ex.total_questions??ex.summary?.total??ex.summary?.question_count??'—';}
function runFilterMatch(ex,f){const s=String(ex.status||'').toLowerCase(),m=ex.summary||{};if(f==='verified')return Number(m.verified)>0||ex.verified===true;if(f==='needs_review')return['waiting_review','needs_review','review_required'].includes(s)||Number(m.needs_review)>0;if(f==='rejected')return s==='rejected'||Number(m.rejected)>0;if(f==='diagrams')return Number(m.diagrams)>0||Number(ex.diagram_count)>0;return true;}
function renderRunEntry(ex,card=false){const st=friendlyRunStatus(ex.status),subject=runSubject(ex),count=runCount(ex),updated=formatDate(ex.updated_at||ex.completed_at||ex.created_at),chip=subject?'<span class="subject-tag '+escapeHtml(String(subject).toLowerCase())+'">'+escapeHtml(subject)+'</span>':'<span class="muted">—</span>',title=runTitle(ex);return card?'<button class="run-card" type="button" data-execution-id="'+escapeHtml(ex.id)+'"><span class="run-card-top"><span class="run-card-title">'+escapeHtml(title)+'</span><span class="status-pill '+st[1]+'">'+st[0]+'</span></span><span class="run-card-meta">'+chip+'<span class="tabular">'+escapeHtml(count)+' questions</span></span><span class="run-card-updated">Updated '+escapeHtml(updated)+'</span></button>':'<tr class="run-table-row" data-execution-id="'+escapeHtml(ex.id)+'" tabindex="0" role="button" aria-label="Open '+escapeHtml(title)+'"><td><strong>'+escapeHtml(title)+'</strong><small>'+escapeHtml(ex.id)+'</small></td><td>'+chip+'</td><td><span class="status-pill '+st[1]+'">'+st[0]+'</span></td><td class="tabular">'+escapeHtml(count)+'</td><td>'+escapeHtml(updated)+'</td></tr>';}
function renderExecutions(){const root=$('#allExecutions'),all=state.executions||[];if(state.executionsLoading){root.innerHTML='<div class="runs-skeleton" aria-label="Loading runs">'+Array.from({length:5},()=>'<div class="skeleton-row"><i></i><i></i><i></i></div>').join('')+'</div>';return;}if(state.executionsError){root.innerHTML='<div class="runs-message"><p>Runs could not be loaded. Check your connection and try again.</p><button class="ghost-button" type="button" data-runs-retry>Retry</button></div>';return;}const rows=all.filter(x=>runFilterMatch(x,state.runsFilter));if(!all.length){root.innerHTML='<div class="runs-empty"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M14 6h14l8 8v26H14a4 4 0 0 1-4-4V10a4 4 0 0 1 4-4Z"/><path d="M28 6v9h8M17 25h16M17 31h11"/></svg><p>No runs yet. Upload a JEE PDF to create your first verified question set.</p><button class="primary-button" type="button" data-view="pdf">Create question set</button></div>';return;}if(!rows.length){root.innerHTML='<div class="runs-empty"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 12h32M12 12v27h24V12M18 19h12M18 26h12"/></svg><p>No runs match this filter.</p><button class="primary-button" type="button" data-run-filter="all">Clear filter</button></div>';return;}root.innerHTML='<div class="runs-desktop-table"><table class="runs-table"><thead><tr><th>Question set</th><th>Subject</th><th>Status</th><th>Questions</th><th>Updated</th></tr></thead><tbody>'+rows.map(x=>renderRunEntry(x)).join('')+'</tbody></table></div><div class="runs-mobile-cards">'+rows.map(x=>renderRunEntry(x,true)).join('')+'</div>';}function executionRow(ex){return renderRunEntry(ex,true);}
function escapeHtml(v){ return String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'); }

const jeeSyllabus = {
 Physics:{topics:['Mechanics','Thermal Physics','Waves and Oscillations','Electrostatics','Current Electricity','Magnetism','Electromagnetic Induction','Optics','Modern Physics'],chapters:['Units and Measurements','Motion in a Straight Line','Motion in a Plane','Laws of Motion','Work, Energy and Power','System of Particles and Rotational Motion','Gravitation','Mechanical Properties of Solids','Mechanical Properties of Fluids','Thermal Properties of Matter','Thermodynamics','Kinetic Theory','Oscillations','Waves','Electric Charges and Fields','Electrostatic Potential and Capacitance','Current Electricity','Moving Charges and Magnetism','Magnetism and Matter','Electromagnetic Induction','Alternating Current','Electromagnetic Waves','Ray Optics and Optical Instruments','Wave Optics','Dual Nature of Radiation and Matter','Atoms','Nuclei','Semiconductor Electronics']},
 Chemistry:{topics:['Physical Chemistry','Organic Chemistry','Inorganic Chemistry'],chapters:['Some Basic Concepts of Chemistry','Structure of Atom','Classification of Elements and Periodicity','Chemical Bonding and Molecular Structure','States of Matter','Thermodynamics','Equilibrium','Redox Reactions','Hydrogen','The s-Block Elements','The p-Block Elements','Organic Chemistry: Some Basic Principles and Techniques','Hydrocarbons','Environmental Chemistry','The Solid State','Solutions','Electrochemistry','Chemical Kinetics','Surface Chemistry','General Principles and Processes of Isolation of Elements','The p-Block Elements (Class 12)','The d- and f-Block Elements','Coordination Compounds','Haloalkanes and Haloarenes','Alcohols, Phenols and Ethers','Aldehydes, Ketones and Carboxylic Acids','Amines','Biomolecules','Polymers','Chemistry in Everyday Life']},
 Maths:{topics:['Algebra','Trigonometry','Coordinate Geometry','Calculus','Vectors and 3D Geometry','Probability and Statistics'],chapters:['Sets','Relations and Functions','Trigonometric Functions','Complex Numbers and Quadratic Equations','Linear Inequalities','Permutations and Combinations','Binomial Theorem','Sequences and Series','Straight Lines','Conic Sections','Introduction to Three Dimensional Geometry','Limits and Derivatives','Statistics','Probability','Inverse Trigonometric Functions','Matrices','Determinants','Continuity and Differentiability','Applications of Derivatives','Integrals','Applications of Integrals','Differential Equations','Vector Algebra','Three Dimensional Geometry','Linear Programming']}
};
function selectedSubject(formId){return $('#'+formId).dataset.selectedSubject||'';}
function populateSuggestions(kind){const isPdf=kind==='pdf',subject=selectedSubject(isPdf?'pdfForm':'automationForm'),names=subject?[subject]:Object.keys(jeeSyllabus),topics=[...new Set(names.flatMap(name=>jeeSyllabus[name].topics))],chapters=[...new Set(names.flatMap(name=>jeeSyllabus[name].chapters))],topicList=$('#'+(isPdf?'pdfTopicSuggestions':'topicSuggestions')),chapterList=$('#'+(isPdf?'pdfChapterSuggestions':'chapterSuggestions'));topicList.innerHTML=topics.map(item=>'<option value="'+escapeHtml(item)+'"></option>').join('');chapterList.innerHTML=chapters.map(item=>'<option value="'+escapeHtml(item)+'"></option>').join('');}
function setCreateTab(kind){$$('[data-create-tab]').forEach(tab=>{const active=tab.dataset.createTab===kind;tab.classList.toggle('active',active);tab.setAttribute('aria-selected',String(active));});$$('[data-create-panel]').forEach(panel=>{const active=panel.dataset.createPanel===kind;panel.classList.toggle('hidden',!active);panel.setAttribute('aria-hidden',String(!active));});updateCreateValidation();}
function updateCreateValidation(){const pdfForm=$('#pdfForm'),customForm=$('#automationForm');if(!pdfForm||!customForm)return;const pdfSubject=pdfForm.dataset.selectedSubject||'',pdfHasContext=Boolean($('#pdfInstruction').value.trim()||pdfSubject||$('#pdfTopic').value.trim()||$('#pdfChapter').value.trim()),pdfCount=state.pdfFiles.length,pdfCountValue=$('#pdfRequestedCount').value,pdfCountValid=!pdfCountValue||(Number.isInteger(Number(pdfCountValue))&&Number(pdfCountValue)>=1&&Number(pdfCountValue)<=1000),pdfValid=pdfCount>0&&pdfHasContext&&pdfCountValid;$('#pdfSubmitButton').disabled=!pdfValid;$('#pdfUploadError').textContent=pdfCount?'':'Add at least one PDF to continue.';$('#pdfInstructionError').textContent=pdfHasContext?'':'Add an instruction or choose a subject, topic, or chapter.';$('#pdfOptionsError').textContent=pdfCountValid?'':'Enter a count between 1 and 1,000.';const instruction=$('#instruction').value.trim(),countValue=$('#requestedCount').value,countValid=!countValue||(Number.isInteger(Number(countValue))&&Number(countValue)>=1&&Number(countValue)<=1000);$('#automationSubmitButton').disabled=!instruction||!countValid;$('#automationInstructionError').textContent=instruction?'':'Enter task instructions to continue.';$('#automationOptionsError').textContent=countValid?'':'Enter a count between 1 and 1,000.';}
function collectPayload(){ const subject=$('#automationForm').dataset.selectedSubject||'';return { instruction:$('#instruction').value.trim(), branch:$('#branch').value, topic:$('#topic').value.trim()||subject, chapter:$('#chapter').value.trim(), requestedCount:$('#requestedCount').value?Number($('#requestedCount').value):null, publishToTelegram:$('#publishTelegram').checked, createGoogleDoc:$('#createGoogleDoc').checked, fileIds:state.files.map(f=>f.id) }; }
function renderFiles(){$('#fileCounter').textContent=state.files.length+' / 30 files';if(state.filesUploading)$('#fileList').innerHTML='<div class="upload-skeleton"><i></i><i></i></div>';else if(state.filesUploadError)$('#fileList').innerHTML='<div class="upload-error"><p>Files could not be uploaded. Try again.</p><button class="ghost-button" type="button" data-files-retry>Retry</button></div>';else if(!state.files.length)$('#fileList').innerHTML='<div class="create-inline-empty"><span class="create-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5M8 13h8M8 17h6"/></svg></span><p>No supporting files added.</p><button class="ghost-button" type="button" data-trigger-files>Choose files</button></div>';else $('#fileList').innerHTML=state.files.map(f=>`<div class="file-chip"><span class="file-name">${escapeHtml(f.originalName)}</span><span class="file-meta">${formatBytes(f.sizeBytes)}</span><button type="button" class="remove-file" data-file-remove="${escapeHtml(f.id)}" aria-label="Remove ${escapeHtml(f.originalName)}">×</button></div>`).join('');updateCreateValidation();}
function renderRouter(output, low=false){
  const confidence=Math.max(0,Math.min(100,Math.round(Number(output?.confidence||0)*100)));
  const branch=String(output?.branch||'unknown').replaceAll('_',' ');
  const summary=output?.summary||output?.reasoning||output?.message||'The router selected a processing path based on the instruction and supplied files.';
  $('#routerPreview').textContent=JSON.stringify(output,null,2); $('#confidenceFill').style.width=`${confidence}%`;
  $('#routeDecision').classList.remove('empty-route');
  $('#routeDecision').innerHTML=`<span class="route-branch">${escapeHtml(branch.toUpperCase())}</span><strong>${low?'Manual confirmation recommended':'Route selected'}</strong><div class="route-summary">${escapeHtml(summary)}</div><div class="muted">Confidence · ${confidence}%</div>`;
  $('#routeMessage').textContent=low?'Confidence is below the routing threshold. Choose a branch manually before running.':`Ready to queue · ${confidence}% confidence`;
}


function renderPdfFiles(){$('#pdfFileCounter').textContent=`${state.pdfFiles.length} / 30 PDFs`;if(state.pdfFilesUploading)$('#pdfFileList').innerHTML='<div class="upload-skeleton"><i></i><i></i></div>';else if(state.pdfFilesUploadError)$('#pdfFileList').innerHTML='<div class="upload-error"><p>PDFs could not be uploaded. Try again.</p><button class="ghost-button" type="button" data-pdf-files-retry>Retry</button></div>';else if(!state.pdfFiles.length)$('#pdfFileList').innerHTML='<div class="create-inline-empty"><span class="create-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5M8 13h8M8 17h6"/></svg></span><p>No PDFs added yet.</p><button class="ghost-button" type="button" data-trigger-pdf-files>Choose PDFs</button></div>';else $('#pdfFileList').innerHTML=state.pdfFiles.map(f=>`<div class="file-chip"><span class="file-name">${escapeHtml(f.originalName)}</span><span class="file-meta">${formatBytes(f.sizeBytes)}</span><button type="button" class="remove-file" data-pdf-remove="${escapeHtml(f.id)}" aria-label="Remove ${escapeHtml(f.originalName)}">×</button></div>`).join('');updateCreateValidation();}
function pdfPayload(){ const subject=$('#pdfForm').dataset.selectedSubject||'';const topic=$('#pdfTopic').value.trim()||subject;const chapter=$('#pdfChapter').value.trim();const instruction=$('#pdfInstruction').value.trim()||('Extract JEE questions for '+[topic,chapter].filter(Boolean).join(' — ')+' from the uploaded PDFs.');return { instruction, branch:'pdf_questions', topic, chapter, requestedCount:$('#pdfRequestedCount').value?Number($('#pdfRequestedCount').value):null, publishToTelegram:$('#pdfPublishTelegram').checked, createGoogleDoc:$('#pdfCreateGoogleDoc').checked, fileIds:state.pdfFiles.map(f=>f.id) }; }
async function handlePdfFiles(fileList){const incoming=Array.from(fileList||[]);if(!incoming.length)return;const capacity=30-state.pdfFiles.length;if(capacity<=0){toast('This batch already contains 30 PDFs. Remove a file before adding another.','error');return;}const pdfs=incoming.filter(file=>file.type==='application/pdf'||file.name.toLowerCase().endsWith('.pdf'));if(pdfs.length!==incoming.length)toast('Only PDF files can be added here.','error');const withinLimit=pdfs.filter(file=>file.size<=50*1024*1024);if(withinLimit.length!==pdfs.length)toast('Files larger than 50 MB were skipped.','error');const selected=withinLimit.slice(0,capacity);if(withinLimit.length>capacity)toast('Only the first '+capacity+' PDFs fit in this batch.','error');if(!selected.length){updateCreateValidation();return;}state.pendingPdfFiles=selected;state.pdfFilesUploading=true;state.pdfFilesUploadError=null;renderPdfFiles();try{const data=await api.uploadFiles(selected);const saved=(data.files||[]).filter(f=>f.kind==='pdf');state.pdfFiles.push(...saved);state.pendingPdfFiles=[];toast(saved.length+' PDF file(s) added to the batch.','success');}catch(e){state.pdfFilesUploadError=e;toast('PDFs could not be uploaded.','error');}finally{state.pdfFilesUploading=false;renderPdfFiles();$('#pdfFilesInput').value='';}}
async function handlePdfRun(e){
  e.preventDefault();updateCreateValidation();const payload=pdfPayload();
  if(!payload.fileIds.length||!($('#pdfInstruction').value.trim()||$('#pdfForm').dataset.selectedSubject||$('#pdfTopic').value.trim()||$('#pdfChapter').value.trim()))return;
  try{const data=await api.runAutomation(payload);toast('Extraction queued: '+data.executionId,'success');state.pdfFiles=[];renderPdfFiles();await refreshExecutions();showRunDetail(data.executionId);}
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
    root.innerHTML=`<div class="audit-head"><h3>Final checks</h3><span class="status-pill warning">Pending</span></div><p class="muted">The final audit becomes available after PDF compilation and audit processing complete.</p><a id="compiledPdfBtn" class="primary-button audit-download hidden" href="#" target="_blank" rel="noopener">↓ Download compiled PDF</a>`;
    return;
  }
  const {audit={},compiledPdf={}}=state.pdfAudit;
  const layers=[['Structural integrity',audit.structural_ok],['Content reconciliation',audit.content_reconciled],['Visual validation',audit.visual_ok],['Diagram validation',audit.diagrams_ok],['Completion gate',audit.completion_gate_passed]];
  const rawScore=Number(audit.overall_score),score=Number.isFinite(rawScore)?Math.round(rawScore<=1?rawScore*100:rawScore):null;
  const scoreText=score===null?'—':`${score}%`;
  root.innerHTML=`<div class="audit-head"><h3>Final checks</h3><span class="status-pill ${audit.completion_gate_passed?'success':'warning'}">${audit.completion_gate_passed?'Audit passed':'Review required'}</span></div>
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
  $('#pdfPreviewTitle').textContent=`Run · ${data.execution.id}`;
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
  return `<div class="diagram-meta"><span class="status-pill info">Diagram review</span><span class="status-pill ${approved?'success':'warning'}">${score===null?'Vision review pending':approved?'Vision approved':'Review below threshold'}</span></div>
    <div class="diagram-score-wrap"><div class="diagram-score-line"><strong class="diagram-score">${score===null?'—':`${score}%`}</strong><span class="diagram-score-note">Review score</span></div><div class="score-track" role="meter" aria-label="Vision approval score" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${score??0}"><span style="width:${score??0}%"></span><i class="score-threshold" aria-hidden="true"></i></div></div>
    ${latest?`<details class="diagram-review"><summary>Review details · ${reviews.length} review(s)</summary><p class="muted">${escapeHtml(latest.decision||'Review completed')} · ${escapeHtml(latest.reviewer_provider||'Vision reviewer')}</p>${renderRubric(latest.rubric)}${latest.critique?`<p class="muted">${escapeHtml(latest.critique)}</p>`:''}${(latest.hardFailures||[]).length?`<div class="review-issues">Hard checks: ${escapeHtml(latest.hardFailures.join(' · '))}</div>`:''}</details>`:'<p class="muted">Diagram review data is not available yet.</p>'}`;
}
function renderPdfQuestion(q){const issues=q.issues||[],opts=q.options||[],status=String(q.status||'needs_review').toLowerCase(),cls=status==='rejected'?'rejected':status==='needs_review'?'needs-review':'',question=String(q.question_text||''),diagramId=q.diagram?.id,diagram=diagramId?`<div class="diagram-column"><div class="inspector-label">Diagram preview</div><button type="button" class="diagram-zoom-button" data-diagram-zoom="/api/pdf/diagrams/${encodeURIComponent(diagramId)}" data-diagram-title="${escapeHtml(q.question_number||q.id)}"><img class="diagram-preview" src="/api/pdf/diagrams/${encodeURIComponent(diagramId)}" alt="Question diagram — open full preview" loading="lazy" /></button></div>`:'<div class="diagram-column empty"><div class="inspector-label">Diagram preview</div><p>No diagram is attached to this question.</p></div>',details=[...issues.map(escapeHtml),q.duplicate_candidate?'Duplicate candidate — compare this question with the source set.':''].filter(Boolean);return `<article class="question-card ${cls}" data-question-card="${escapeHtml(q.id)}"><header class="question-head"><div><h3 class="question-id">${escapeHtml(q.question_number||'Question')}</h3><div class="question-source">${escapeHtml(q.source_filename||'Source PDF')} · pages ${escapeHtml(q.source_page_start??'—')}–${escapeHtml(q.source_page_end??'—')}</div></div><span class="status-pill ${escapeHtml(status)}">${escapeHtml(status==='needs_review'?'Needs review':status.replaceAll('_',' '))}</span></header><div class="question-inspector"><div class="inspector-column"><label class="inspector-label" for="question-text-${escapeHtml(q.id)}">Question text</label><textarea id="question-text-${escapeHtml(q.id)}" class="question-textarea" data-question-text aria-label="Edit extracted question">${escapeHtml(question)}</textarea><div class="math-preview" aria-label="Mathematical preview">${escapeHtml(question)}</div><div class="option-grid">${opts.map((o,i)=>`<input class="option-input" data-option value="${escapeHtml(o)}" placeholder="Option ${String.fromCharCode(65+i)}" aria-label="Option ${String.fromCharCode(65+i)}" />`).join('')}</div></div><div class="inspector-column">${diagram}</div></div><details class="question-technical-details"><summary>Details</summary>${details.length?`<ul>${details.map(x=>`<li>${x}</li>`).join('')}</ul>`:''}${q.diagram?renderDiagramReview(q.diagram):'<p class="muted">No diagram rubric or score was returned.</p>'}<p class="question-source">Question ID: ${escapeHtml(q.id)} · Source pages: ${escapeHtml(q.source_page_start??'—')}–${escapeHtml(q.source_page_end??'—')}</p></details><div class="question-actions"><button class="ghost-button" data-q-action="approve" data-question-id="${escapeHtml(q.id)}">Approve</button><button class="ghost-button" data-q-action="reject" data-question-id="${escapeHtml(q.id)}">Reject</button><button class="ghost-button" data-q-action="save" data-question-id="${escapeHtml(q.id)}">Save</button><button class="ghost-button" data-q-action="regenerate" data-question-id="${escapeHtml(q.id)}">Regenerate</button></div></article>`;}
async function handlePdfQuestionAction(action,id,card){
  try{
    if(action==='save'){const text=card.querySelector('[data-question-text]').value.trim();const options=[...card.querySelectorAll('[data-option]')].map(x=>x.value.trim()).filter(Boolean);await api.updatePdfQuestion(id,{questionText:text,options});toast('Question edit saved as a new version.','success');}
    else if(action==='approve'){await api.approvePdfQuestion(id);toast('Question approved.','success');}
    else if(action==='reject'){await api.rejectPdfQuestion(id);toast('Question rejected.','success');}
    else if(action==='regenerate'){await api.regeneratePdfQuestion(id);toast('Regeneration queued. Refreshing shortly.','success');}
    if(state.runDetailId)await showRunDetail(state.runDetailId,{updateHash:false});else if(state.pdfExecution)await showPdfExecution(state.pdfExecution.execution.id);
  }catch(e){toast(e.message,'error');}
}

async function handleFiles(files){const incoming=Array.from(files||[]);if(!incoming.length)return;const capacity=30-state.files.length;const accepted=incoming.filter(file=>file.size<=50*1024*1024).slice(0,Math.max(0,capacity));if(accepted.length!==incoming.length)toast('Some files were skipped: maximum 30 files and 50 MB each.','error');if(!accepted.length){updateCreateValidation();return;}state.pendingFiles=accepted;state.filesUploading=true;state.filesUploadError=null;renderFiles();try{const data=await api.uploadFiles(accepted);state.files.push(...(data.files||[]));state.pendingFiles=[];toast((data.files||[]).length+' file(s) uploaded.','success');}catch(e){state.filesUploadError=e;toast('Files could not be uploaded.','error');}finally{state.filesUploading=false;renderFiles();$('#filesInput').value='';}}
async function handlePreview(){ const payload=collectPayload(); if(!payload.instruction){toast('Enter an instruction first.','error');return;} try{const data=await api.previewRouter(payload); renderRouter(data.output,data.lowConfidence); if(data.lowConfidence) toast('Router confidence is low; choose a branch manually before running.','error');}catch(e){toast(e.message,'error');}}

async function handleRun(event){event.preventDefault();updateCreateValidation();const payload=collectPayload();if(!payload.instruction)return;try{const data=await api.runAutomation(payload);toast('Task queued: '+data.executionId,'success');showExecution(data.executionId);refreshExecutions();}catch(e){toast(e.message,'error');}}

function pipelineLabel(step){const n=String(step.action||step.name||step.step||'').toLowerCase();if(/page|pdf|read|ingest|document/.test(n))return'Reading PDF pages';if(/extract|parse|question/.test(n))return'Extracting questions';if(/verif|accuracy|reconcil|review.*answer/.test(n))return'Verifying accuracy';if(/diagram|image|vision/.test(n))return'Reviewing diagrams';if(/compil|render|build.*pdf/.test(n))return'Compiling final PDF';if(/audit|quality|final.*check/.test(n))return'Final quality check';return String(step.action||step.name||'Processing step').replaceAll('_',' ').replace(/\b\w/g,x=>x.toUpperCase());}
function renderPipeline(data){const steps=data.steps||data.execution?.steps||[],progress=Number(data.progress??data.execution?.progress??0),labels=['Reading PDF pages','Extracting questions','Verifying accuracy','Reviewing diagrams','Compiling final PDF','Final quality check'],mapped=labels.map(label=>({label,step:steps.find(x=>pipelineLabel(x)===label)})),has=mapped.some(x=>x.step);let timeline=has?mapped.filter(x=>x.step):steps.map(step=>({label:pipelineLabel(step),step}));if(!timeline.length){const status=String(data.status||data.execution?.status||'queued').toLowerCase(),done=status==='completed'?6:Math.min(5,Math.floor(progress/17)),active=Math.min(5,done);timeline=labels.map((label,i)=>({label,step:{status:status==='completed'||i<done?'completed':status==='failed'&&i===active?'failed':i===active?'running':'pending'}}));}$('#runProgressLabel').textContent=Number.isFinite(progress)?Math.max(0,Math.min(100,progress))+'% complete':'Progress updating';$('#runPipelineTimeline').innerHTML=timeline.map(({label,step})=>{const raw=String(step?.status||'pending').toLowerCase(),s=['completed','complete','success','succeeded'].includes(raw)?'done':['running','processing','in_progress'].includes(raw)?'running':['failed','error'].includes(raw)?'failed':'pending',mark=s==='done'?'✓':s==='running'?'•':s==='failed'?'!':'';return'<li class="pipeline-step '+s+'"><span class="pipeline-indicator" aria-hidden="true">'+mark+'</span><span class="pipeline-step-copy"><strong>'+escapeHtml(label)+'</strong><small>'+escapeHtml(s==='done'?'Complete':s==='running'?'In progress':s==='failed'?'Needs attention':'Waiting')+'</small></span></li>';}).join('');}
function renderRunDetail(ex,pdf){const data=ex.execution||ex,isPdf=Boolean(pdf),title=runTitle(data);$('#runBreadcrumbTitle').textContent=title;$('#runDetailTitle').textContent=title;$('#runDetailSubtitle').textContent=[runSubject(data),formatDate(data.created_at)].filter(Boolean).join(' · ');const status=friendlyRunStatus(data.status);$('#runDetailStatus').className='status-pill '+status[1];$('#runDetailStatus').textContent=status[0];renderPipeline(data);$('#runTechnicalLogs').textContent=JSON.stringify({steps:data.steps||[],logs:data.logs||data.events||[],audit:state.pdfAudit?.audit||null},null,2);$('#runPdfSection').classList.toggle('hidden',!isPdf);$('#runGenericOutput').classList.toggle('hidden',isPdf);if(isPdf){state.pdfExecution=pdf;renderPdfPreview(pdf);const m=pdf.summary||{},v=Number(m.verified||0),t=Number(m.total||pdf.questions?.length||0),n=Number(m.needs_review||0),r=Number(m.rejected||0);$('#runVerifiedSummary').textContent=v+' of '+t+' questions verified';$('#runStickyMeta').textContent=n+' need review · '+r+' rejected';$('#pdfFinalizeBtn').disabled=n>0||r>0||!t;$('#runDownloadPdf').href=api.compiledPdfUrl(data.id);$('#runDownloadPdf').classList.toggle('hidden',!state.pdfAudit?.compiledPdf);$('#runStickyBar').classList.remove('hidden');}else{state.pdfExecution=null;$('#pdfPreviewPanel').classList.add('hidden');$('#runStickyBar').classList.add('hidden');}}
async function showRunDetail(id,{updateHash=true}={}){if(updateHash){const hash='#runs/'+encodeURIComponent(id);if(location.hash!==hash)location.hash=hash;}state.runDetailId=id;$('#runListPanel').classList.add('hidden');$('#runDetailView').classList.remove('hidden');$('#runDetailTitle').textContent='Loading run…';$('#runDetailSubtitle').textContent='Retrieving the latest execution state.';$('#runPipelineTimeline').innerHTML=Array.from({length:6},()=>'<li class="pipeline-skeleton-row"><i></i><i></i></li>').join('');$('#pdfPreviewPanel').classList.add('hidden');$('#runStickyBar').classList.add('hidden');try{const execution=await api.execution(id),branch=String(execution.branch||'').toLowerCase();let pdf=null;if(branch==='pdf_questions'||execution.question_count!==undefined||execution.summary?.verified!==undefined){pdf=await api.pdfExecution(id);state.pdfAudit=null;state.diagramReviews={};const audit=await Promise.allSettled([api.pdfAudit(id)]);if(audit[0].status==='fulfilled')state.pdfAudit=audit[0].value;const ids=[...new Set((pdf.questions||[]).map(q=>q.diagram?.id).filter(Boolean))],reviews=await Promise.allSettled(ids.map(async x=>[x,await api.diagramReviews(x)]));for(const result of reviews)if(result.status==='fulfilled')state.diagramReviews[result.value[0]]=result.value[1];state.pdfFilter='all';state.pdfSearch='';$('#pdfQuestionSearch').value='';$$('[data-pdf-filter]').forEach(tab=>{const active=tab.dataset.pdfFilter==='all';tab.classList.toggle('active',active);tab.setAttribute('aria-selected',String(active));});}state.runDetailData={execution,pdf};renderRunDetail(execution,pdf);subscribeExecution(id);}catch(e){$('#runPipelineTimeline').innerHTML='<li class="pipeline-step failed"><span class="pipeline-indicator">!</span><span class="pipeline-step-copy"><strong>Run could not be loaded</strong><small>Try again or return to Runs.</small></span></li>';$('#runTechnicalLogs').textContent=e.message||'Unknown error';$('#runPipelineTimeline').innerHTML='<li class="pipeline-step failed"><span class="pipeline-indicator">!</span><span class="pipeline-step-copy"><strong>Run could not be loaded</strong><small>Check your connection and try again.</small></span></li><li class="run-detail-retry"><button class="ghost-button" type="button" data-run-detail-retry>Retry</button></li>';toast('Run details could not be loaded.','error');}}
function showExecution(id,options={}){return showRunDetail(id,options);}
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
document.addEventListener('click',event=>{const tab=event.target.closest('[data-create-tab]');if(tab){setCreateTab(tab.dataset.createTab);return;}const chip=event.target.closest('[data-subject]');if(chip){const group=chip.closest('[data-subject-group]'),kind=group.dataset.subjectGroup,form=$('#'+(kind==='pdf'?'pdfForm':'automationForm'));form.dataset.selectedSubject=chip.dataset.subject;group.querySelectorAll('[data-subject]').forEach(item=>{const active=item===chip;item.classList.toggle('active',active);item.setAttribute('aria-pressed',String(active));});populateSuggestions(kind);updateCreateValidation();return;}const removeCustom=event.target.closest('[data-file-remove]');if(removeCustom){state.files=state.files.filter(file=>file.id!==removeCustom.dataset.fileRemove);renderFiles();return;}});
['pdf','custom'].forEach(populateSuggestions);$('#pdfForm').addEventListener('input',updateCreateValidation);$('#automationForm').addEventListener('input',updateCreateValidation);updateCreateValidation();
$('#uploadDrop').addEventListener('click',()=>$('#filesInput').click());
$('#uploadDrop').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('#filesInput').click();}});
$('#uploadDrop').addEventListener('dragover',e=>{e.preventDefault();$('#uploadDrop').classList.add('drag-over');});
$('#uploadDrop').addEventListener('dragleave',()=>$('#uploadDrop').classList.remove('drag-over'));
$('#uploadDrop').addEventListener('drop',e=>{e.preventDefault();$('#uploadDrop').classList.remove('drag-over');handleFiles(e.dataTransfer.files);});
$('#filesInput').addEventListener('change',e=>handleFiles(e.target.files));
$('#previewRoute').addEventListener('click',handlePreview);
$('#automationForm').addEventListener('submit',handleRun);


$('#pdfUploadDrop').addEventListener('click',e=>{if(e.target===e.currentTarget||e.target.closest('.drop-copy,.upload-icon,.file-counter'))$('#pdfFilesInput').click();});
$('#pdfUploadDrop').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('#pdfFilesInput').click();}});
$('#pdfFilesInput').addEventListener('change',e=>handlePdfFiles(e.target.files));
for(const eventName of ['dragenter','dragover'])$('#pdfUploadDrop').addEventListener(eventName,e=>{e.preventDefault();$('#pdfUploadDrop').classList.add('drag-over');});
for(const eventName of ['dragleave','drop'])$('#pdfUploadDrop').addEventListener(eventName,e=>{e.preventDefault();$('#pdfUploadDrop').classList.remove('drag-over');if(eventName==='drop')handlePdfFiles(e.dataTransfer.files);});
$('#pdfQuestionSearch').addEventListener('input',e=>{state.pdfSearch=e.target.value;renderPdfQuestionList();});
$('#refreshHealthBtn').addEventListener('click',refreshHealth);
$('#pdfForm').addEventListener('submit',handlePdfRun);
$('#pdfFinalizeBtn').addEventListener('click',async()=>{if(!state.pdfExecution)return;try{await api.finalizePdfExecution(state.pdfExecution.execution.id);toast('PDF execution finalized.','success');if(state.runDetailId)await showRunDetail(state.runDetailId,{updateHash:false});else await showPdfExecution(state.pdfExecution.execution.id);await refreshExecutions();}catch(e){toast(e.message,'error');}});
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
  if(pdfExec){ showRunDetail(pdfExec.dataset.pdfExecutionId); return; }
  const action=e.target.closest('[data-q-action]');
  if(action){ const card=action.closest('[data-question-card]'); handlePdfQuestionAction(action.dataset.qAction,action.dataset.questionId,card); return; }
});

document.addEventListener('click',e=>{if(e.target.closest('[data-trigger-files]')){$('#filesInput').click();return;}if(e.target.closest('[data-trigger-pdf-files]')){$('#pdfFilesInput').click();return;}if(e.target.closest('[data-health-retry]')){refreshHealth();return;}if(e.target.closest('[data-executions-retry]')){refreshExecutions();return;}if(e.target.closest('[data-run-detail-retry]')){if(state.runDetailId)showRunDetail(state.runDetailId,{updateHash:false});return;}if(e.target.closest('[data-files-retry]')){if(state.pendingFiles.length)handleFiles(state.pendingFiles);return;}if(e.target.closest('[data-pdf-files-retry]')){if(state.pendingPdfFiles.length)handlePdfFiles(state.pendingPdfFiles);return;}});
document.addEventListener('click',e=>{const b=e.target.closest('[data-view]');if(b){const view=b.dataset.view;if(b.dataset.branch)$('#branch').value=b.dataset.branch;showView(view);return;}const row=e.target.closest('[data-execution-id]');if(row)showRunDetail(row.dataset.executionId);});
document.addEventListener('keydown',e=>{const row=e.target.closest('.run-table-row');if(row&&(e.key==='Enter'||e.key===' ')){e.preventDefault();showRunDetail(row.dataset.executionId);}});
$('#runListPanel').addEventListener('click',e=>{if(e.target.closest('[data-runs-retry]')){refreshExecutions();return;}const f=e.target.closest('[data-run-filter]');if(f){state.runsFilter=f.dataset.runFilter;$('[data-run-filter]').forEach(b=>{const a=b.dataset.runFilter===state.runsFilter;b.classList.toggle('active',a);b.setAttribute('aria-pressed',String(a));});renderExecutions();}});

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
