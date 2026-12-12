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
