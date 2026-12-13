import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
process.env.NODE_ENV = 'test';
process.env.AUTH_REQUIRED = 'false';
process.env.DATABASE_URL = path.join(os.tmpdir(), 'pdf-renderer-test.sqlite');
process.env.SESSION_SECRET = 'pdf-renderer-test-session-secret-at-least-32-chars';
process.env.ADMIN_EMAIL = 'pdf-renderer-tests@example.invalid';

const { renderPdfPagesToImages, renderPdfRegionCrop } = await import('../src/services/pdf/renderer.js');

async function withFakePdftoppm(run) {
 const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-render-test-'));
 const bin = path.join(root, 'bin');
 const outputDir = path.join(root, 'output');
 await fs.mkdir(bin);
 const executable = path.join(bin, 'pdftoppm');
 const script = `#!/bin/sh
printf '%s\\n' "$*" >> "$RENDER_ARGS_LOG"
start=1
end=1
previous=
for arg do
  if [ "$previous" = "-f" ]; then start=$arg; fi
  if [ "$previous" = "-l" ]; then end=$arg; fi
  previous=$arg
done
prefix=
for arg do prefix=$arg; done
case " $* " in
  *" -singlefile "*) : > "$prefix.png" ;;
  *) page=$start; while [ "$page" -le "$end" ]; do : > "$prefix-$page.jpg"; page=$((page + 1)); done ;;
esac
`;
 await fs.writeFile(executable, script);
 await fs.chmod(executable, 0o755);
 const pdfPath = path.join(root, 'fixture.pdf');
 await fs.writeFile(pdfPath, '%PDF-fake');
 const argsLog = path.join(root, 'pdftoppm-args.log');
 const oldPath = process.env.PATH;
 const oldLog = process.env.RENDER_ARGS_LOG;
 process.env.PATH = bin + path.delimiter + (oldPath ?? '');
 process.env.RENDER_ARGS_LOG = argsLog;
 try {
  await run({ root, outputDir, pdfPath, argsLog });
 } finally {
  process.env.PATH = oldPath;
  if (oldLog === undefined) delete process.env.RENDER_ARGS_LOG;
  else process.env.RENDER_ARGS_LOG = oldLog;
  await fs.rm(root, { recursive: true, force: true });
 }
}

test('full-page renders use four-page JPEG windows at quality 85 and scale-to 1600', async () => {
 await withFakePdftoppm(async ({ outputDir, pdfPath, argsLog }) => {
  const pages = await renderPdfPagesToImages({ pdfPath, outputDir, startPage: 1, pageCount: 5, dpi: 200 });
  assert.equal(pages.length, 5);
  assert.deepEqual(pages.map(page => page.pageNumber), [1, 2, 3, 4, 5]);
  assert.ok(pages.every(page => page.imagePath.endsWith('.jpg')));
  assert.ok(pages.every(page => page.renderScale === 1600 && page.renderDpi === null));
  const invocations = (await fs.readFile(argsLog, 'utf8')).trim().split('\n');
  assert.equal(invocations.length, 2, 'five pages must be rendered in two bounded windows');
  for (const args of invocations) {
   assert.match(args, /-jpeg/);
   assert.match(args, /-jpegopt quality=85/);
   assert.match(args, /-scale-to 1600/);
   assert.doesNotMatch(args, /-png| -r /);
  }
  assert.match(invocations[0], /-f 1 -l 4/);
  assert.match(invocations[1], /-f 5 -l 5/);
 });
});

test('diagram-region crops remain PNG at the requested 300 DPI', async () => {
 await withFakePdftoppm(async ({ outputDir, pdfPath, argsLog }) => {
  const crop = await renderPdfRegionCrop({
   pdfPath, outputDir, pageNumber: 2, box2d: [100, 100, 500, 500],
   pageWidth: 1000, pageHeight: 1000, dpi: 300
  });
  assert.ok(crop.imagePath.endsWith('.png'));
  assert.equal(crop.renderDpi, 300);
  const args = await fs.readFile(argsLog, 'utf8');
  assert.match(args, /-r 300/);
  assert.match(args, /-png/);
  assert.match(args, /-singlefile/);
  assert.doesNotMatch(args, /-jpeg/);
 });
});
