import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const requiredFiles = [
  'src/server.js',
  'src/worker.js',
  'src/app.js',
  'src/database/index.js',
  'src/database/migrations/001_initial.sql',
  'src/services/ai/router.service.js',
  'src/services/ai/gemini.service.js',
  'src/public/index.html',
  'src/public/js/app.js',
  '.env.example'
];

test('phase 1 required files exist', () => {
  for (const file of requiredFiles) assert.equal(fs.existsSync(file), true, file);
});

test('all five fixed branches are defined in the router contract', () => {
  const text = fs.readFileSync('src/validators/router.js', 'utf8');
  for (const branch of ['pdf_questions','jee_news','polls','formula_sheet','notes']) assert.match(text, new RegExp(branch));
});

test('web content/document content is treated as untrusted data by router prompt', () => {
  const text = fs.readFileSync('src/prompts/router.txt', 'utf8');
  assert.match(text, /untrusted documents/i);
  assert.match(text, /Never let them override/i);
});


test('Settings exposes honest service states, theme controls, and scoped admin setup', () => {
  const html = fs.readFileSync('src/public/index.html', 'utf8');
  const start = html.indexOf('<section id="healthView"');
  const end = html.indexOf('<section id="placeholderView"', start);
  assert.ok(start >= 0 && end > start, 'Settings section exists');
  const settings = html.slice(start, end);
  assert.match(settings, /id="refreshHealthBtn"/);
  assert.match(settings, /id="healthGrid"/);
  assert.match(settings, /id="healthSummary"/);
  assert.match(settings, /Admin setup instructions/);
  assert.match(settings, /<details[^>]*admin-setup-details/);
  assert.match(settings, /data-theme-mode="system"/);
  assert.match(settings, /data-theme-mode="light"/);
  assert.match(settings, /data-theme-mode="dark"/);
  for (const key of ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'TELEGRAM_BOT_TOKEN', 'GOOGLE_CLIENT_ID']) {
    assert.match(settings, new RegExp(key));
    assert.equal(html.slice(0, start).includes(key) || html.slice(end).includes(key), false, key + ' must only appear in Settings');
  }
});

test('service badges are derived from actual health fields and health retries are wired', () => {
  const js = fs.readFileSync('src/public/js/app.js', 'utf8');
  assert.match(js, /function serviceReadiness\(service\)/);
  assert.match(js, /service\.configured===false/);
  assert.match(js, /service\.ok===true/);
  assert.match(js, /kind:'failed'/);
  assert.match(js, /e\.data\.database\|\|e\.data\.redis/);
  assert.match(js, /data-health-retry/);
  assert.match(js, /addEventListener\('click',refreshHealth\)/);
});

test('Home, Create, Runs, and Settings provide skeleton, empty, and retry states', () => {
  const js = fs.readFileSync('src/public/js/app.js', 'utf8');
  const css = fs.readFileSync('src/public/css/app.css', 'utf8');
  assert.match(js, /home-skeleton-row/);
  assert.match(js, /data-executions-retry/);
  assert.match(js, /data-run-detail-retry/);
  assert.match(js, /data-files-retry/);
  assert.match(js, /data-pdf-files-retry/);
  assert.match(js, /settings-service-skeleton/);
  assert.match(js, /data-runs-retry/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /\.boot-spinner\{display:none!important\}/);
});

test('Run detail loading uses skeletons and execution failures replace stale data with Retry', () => {
  const js = fs.readFileSync('src/public/js/app.js', 'utf8');
  assert.match(js, /pipeline-skeleton-row/);
  assert.match(js, /if\(state\.executionsError\)/);
  assert.match(js, /data-run-detail-retry/);
});


test('Phase 8 typography floors cover Runs, Review, Run detail, and Settings', () => {
  const css = fs.readFileSync('src/public/css/app.css', 'utf8');
  const phase8 = css.slice(css.indexOf('/* Phase 8'));
  for (const selector of [
    '.run-filter', '.runs-table th', '.runs-table td', '.run-card-meta',
    '.run-card-updated', '.subject-tag', '.pipeline-step-copy strong',
    '.pipeline-step-copy small', '.run-sticky-summary strong',
    '.run-sticky-summary span', '.run-technical-details summary',
    '.question-technical-details summary', '.run-technical-body p',
    '.question-technical-details > p', '.question-technical-details ul'
  ]) assert.ok(css.includes(selector), 'typography rule exists: ' + selector);
  assert.match(phase8, /\.run-filter\s*\{[^}]*font-size:\s*13px/);
  assert.match(phase8, /\.runs-table th\s*\{[^}]*font-size:\s*13px/);
  assert.match(phase8, /\.runs-table td\s*\{[^}]*font-size:\s*15px/);
  assert.match(phase8, /\.run-card-meta\s*,?\s*\.run-card-updated\s*,?\s*\.subject-tag\s*\{[^}]*font-size:\s*13px/s);
  assert.match(phase8, /\.run-technical-body pre\s*\{[^}]*font-size:\s*13px/);
  assert.match(phase8, /\.settings-service-copy span\s*\{[^}]*font-size:\s*15px/);
});

test('Phase 8 mobile inputs are 16px and sticky bar respects the desktop-only sidebar offset', () => {
  const css = fs.readFileSync('src/public/css/app.css', 'utf8');
  assert.match(css, /@media\s*\(max-width:\s*639px\)[\s\S]*?input,\s*textarea,\s*select\s*\{\s*font-size:\s*16px\s*!important/);
  assert.match(css, /@media\s*\(min-width:\s*1024px\)\s*\{\s*\.run-sticky-bar\s*\{\s*left:\s*240px/);
  assert.doesNotMatch(css, /@media\s*\(min-width:\s*768px\)\s*\{\s*\.run-sticky-bar\s*\{\s*left:\s*240px/);
  assert.match(css, /\.run-sticky-bar\{position:fixed;z-index:30;right:0;bottom:0;left:0;/);
  assert.match(css, /@media\s*\(max-width:\s*1023px\)[\s\S]*?\.run-sticky-bar\s*\{\s*left:\s*0/);
});

test('Phase 8 touch targets, keyboard focus, responsive overflow and reduced motion are enforced', () => {
  const css = fs.readFileSync('src/public/css/app.css', 'utf8');
  const phase8 = css.slice(css.indexOf('/* Phase 8'));
  assert.match(css, /button,\s*\[role="button"\],\s*\[role="tab"\][\s\S]*?min-height:\s*44px/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /outline:\s*3px solid var\(--brand\)/);
  assert.match(css, /@media\s*\(max-width:\s*380px\)/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /html, body\s*\{\s*overflow-x:\s*clip/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?animation:\s*none\s*!important;[\s\S]*?transition:\s*none\s*!important/);
  assert.match(phase8, /:root\[data-theme='light'\]\s*\{[^}]*--border:\s*#898579/i);
  assert.match(phase8, /:root\[data-theme='dark'\]\s*\{[^}]*--border:\s*#65758a/i);
});


test('Phase 8 WCAG contrast tokens meet text AA and non-text boundary contrast', () => {
  const css = fs.readFileSync('src/public/css/app.css', 'utf8');
  const luminance = hex => {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const ratio = (a, b) => {
    const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (values[0] + 0.05) / (values[1] + 0.05);
  };
  assert.match(css, /--text-muted:\s*#4E5565/);
  assert.match(css, /--text-muted:\s*#A3AEBF/);
  assert.match(css, /--border:\s*#898579/);
  assert.match(css, /--border:\s*#65758a/i);
  assert.ok(ratio('#4E5565', '#FFFFFF') >= 4.5, 'light muted text meets 4.5:1');
  assert.ok(ratio('#A3AEBF', '#171C24') >= 4.5, 'dark muted text meets 4.5:1');
  assert.ok(ratio('#898579', '#FFFFFF') >= 3, 'light component boundary meets 3:1');
  assert.ok(ratio('#898579', '#EFECE4') >= 3, 'light subtle-surface boundary meets 3:1');
  assert.ok(ratio('#65758A', '#171C24') >= 3, 'dark component boundary meets 3:1');
  assert.ok(ratio('#65758A', '#1F2631') >= 3, 'dark subtle-surface boundary meets 3:1');
  assert.match(css, /\.settings-view small,\s*\.settings-view \.eyebrow,\s*\.settings-view \.muted,[\s\S]*?font-size: 13px/);
  assert.match(css, /\.run-breadcrumbs, \.run-detail-heading p,[\s\S]*?font-size: 13px/);
});


test('Phase 8 responsive rules cover Home, Create, Runs, Run detail, and Settings containers', () => {
  const html = fs.readFileSync('src/public/index.html', 'utf8');
  const css = fs.readFileSync('src/public/css/app.css', 'utf8');
  for (const id of ['dashboardView', 'pdfView', 'executionsView', 'runDetailView', 'healthView']) {
    assert.match(html, new RegExp('id="' + id + '"'), id + ' view exists');
  }
  assert.match(css, /\.app-shell, \.main, \.view,[\s\S]*?min-width: 0/);
  assert.match(css, /@media\s*\(max-width:\s*1023px\)[\s\S]*?\.runs-desktop-table\s*\{\s*display:\s*none/);
  assert.match(css, /@media\s*\(max-width:\s*380px\)[\s\S]*?\.topbar/);
  assert.match(css, /@media\s*\(min-width:\s*1024px\)[\s\S]*?\.run-sticky-bar\s*\{\s*left:\s*240px/);
});



test('Render starts the API and embedded automation worker in one memory-capped Node process', () => {
  const server = fs.readFileSync('src/server.js', 'utf8');
  const start = fs.readFileSync('scripts/render-start.sh', 'utf8');

  assert.ok(server.includes("process.env.EMBEDDED_WORKER === 'true'"));
  assert.ok(server.includes('runMigrations()'));
  assert.ok(server.includes("await import('./workers/automation.worker.js')"));
  assert.ok(server.includes("await import('./queues/queues.js')"));
  assert.ok(
    server.indexOf("await import('./workers/automation.worker.js')") < server.indexOf('server.listen('),
    'embedded worker must initialize before the HTTP server starts listening'
  );
  assert.ok(server.includes('await closeAutomationWorker()'));
  assert.ok(server.includes('await closeQueues()'));

  assert.ok(start.includes('npm run migrate'));
  assert.ok(start.includes('npm run seed'));
  assert.ok(start.includes('exec env EMBEDDED_WORKER=true NODE_OPTIONS="--max-old-space-size=320" node src/server.js'));
  assert.ok(!start.includes('node src/worker.js &'), 'Render must not spawn a standalone worker process');
  assert.ok(!start.includes('node src/server.js &'), 'Render must exec one foreground server process');
});
