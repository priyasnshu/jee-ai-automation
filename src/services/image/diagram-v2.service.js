import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { sanitizeSvg } from './diagram.router.js';
import { PNG } from 'pngjs';
import { isDarkChalkboard, cleanChalkboardRgba, computeEdgeOverlapScore } from './chalkboard-clean.js';
import { selectDiagramCandidateV2 } from './diagram.score.js';

const execFile = promisify(execFileCallback);
const DPI = 300;

function normalizeBox(box) {
  if (Array.isArray(box) && box.length === 4) return { yMin: box[0], xMin: box[1], yMax: box[2], xMax: box[3] };
  if (box && typeof box === 'object') return {
    yMin: box.y_min ?? box.yMin ?? box.top,
    xMin: box.x_min ?? box.xMin ?? box.left,
    yMax: box.y_max ?? box.yMax ?? box.bottom,
    xMax: box.x_max ?? box.xMax ?? box.right
  };
  throw new TypeError('figure_ref.box_2d must be [yMin,xMin,yMax,xMax] or a coordinate object.');
}
function parsePageSize(output, pageNumber) {
  const escaped = String(pageNumber).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = output.match(new RegExp('Page\\s+' + escaped + '\\s+size:\\s+([0-9.]+)\\s+x\\s+([0-9.]+)\\s+pts', 'i')) ||
    output.match(/Page size:\s+([0-9.]+)\s+x\s+([0-9.]+)\s+pts/i);
  if (!match) throw new Error('Could not read PDF page dimensions from pdfinfo output.');
  return { width: Number(match[1]), height: Number(match[2]) };
}

/** Render only the figure_ref box at 300 DPI using Poppler (no native Node addons). */
export async function renderPdfRegionCrop({ pdfPath, pageNumber = 1, box2d, outputPath, dpi = DPI } = {}) {
  if (!pdfPath || !outputPath || !Number.isInteger(pageNumber) || pageNumber < 1) throw new TypeError('pdfPath, outputPath and a positive pageNumber are required.');
  const box = normalizeBox(box2d);
  for (const value of Object.values(box)) if (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 1000) throw new RangeError('box_2d coordinates must be finite values from 0 to 1000.');
  if (box.xMax <= box.xMin || box.yMax <= box.yMin) throw new RangeError('box_2d must have positive width and height.');
  const { stdout: info } = await execFile('pdfinfo', ['-f', String(pageNumber), '-l', String(pageNumber), pdfPath], { maxBuffer: 1024 * 1024 });
  const size = parsePageSize(info, pageNumber);
  const pageWidth = Math.round(size.width * dpi / 72), pageHeight = Math.round(size.height * dpi / 72);
  const x = Math.max(0, Math.floor((box.xMin / 1000) * pageWidth));
  const y = Math.max(0, Math.floor((box.yMin / 1000) * pageHeight));
  const width = Math.max(1, Math.min(pageWidth - x, Math.ceil(((box.xMax - box.xMin) / 1000) * pageWidth)));
  const height = Math.max(1, Math.min(pageHeight - y, Math.ceil(((box.yMax - box.yMin) / 1000) * pageHeight)));
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const prefix = outputPath.replace(/\.png$/i, '');
  await execFile('pdftoppm', ['-f', String(pageNumber), '-l', String(pageNumber), '-r', String(dpi), '-x', String(x), '-y', String(y), '-W', String(width), '-H', String(height), '-singlefile', '-png', pdfPath, prefix], { maxBuffer: 4 * 1024 * 1024 });
  const generated = prefix + '.png';
  if (generated !== outputPath) await fs.rename(generated, outputPath);
  return { path: outputPath, dpi, box2d: box, pixelBox: { x, y, width, height } };
}

function readPng(filePath) {
  const png = PNG.sync.read(requireBuffer(filePath));
  return { data: png.data, width: png.width, height: png.height };
}
function requireBuffer(filePath) {
  // fs.readFile is synchronous here only for small, bounded image crops.
  return readFileSync(filePath);
}


/** Read explicit SVG text nodes when present; raster/path-only redraws still require supplied OCR labels. */
export function extractSvgTextLabels(svgMarkup) {
  const safe = sanitizeSvg(svgMarkup);
  const safeCodePoint = value => {
    const point = Number(value);
    return Number.isInteger(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  };
  const decode = value => value
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => safeCodePoint(n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => safeCodePoint(parseInt(n, 16)));
  return [...safe.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)]
    .map(match => decode(match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(Boolean);
}

function resizeNearest(source, width, height) {
  if (source.width === width && source.height === height) return source.data;
  const out = Buffer.alloc(width * height * 4);
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const sx=Math.min(source.width-1,Math.floor(x*source.width/width));
    const sy=Math.min(source.height-1,Math.floor(y*source.height/height));
    const si=(sy*source.width+sx)*4, di=(y*width+x)*4;
    source.data.copy(out,di,si,si+4);
  }
  return out;
}
async function renderSvg(svg, outputPath, width, height) {
  let browser;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent('<!doctype html><html><body style="margin:0">' + svg + '</body></html>', { waitUntil: 'load' });
    await page.locator('svg').screenshot({ path: outputPath, timeout: 15000 });
    return true;
  } catch { return false; }
  finally { await browser?.close().catch(() => {}); }
}

/**
 * Builds source-faithful candidates first. The SVG candidate is considered only
 * after crop candidates fail their computed gate and is compared to the cleaned crop.
 */
export async function generateDiagramV2({
  sourcePdfPath, pageNumber = 1, figureRef, requiredLabels = [], ocrLabels = [],
  cleanedOcrLabels, svgOcrLabels = [], stemText = '', rubric = {}, svgMarkup, outputDir = 'storage/diagrams',
  threshold = 0.9, diagramId, db
} = {}) {
  if (!Array.isArray(requiredLabels) || !Array.isArray(ocrLabels)) throw new TypeError('requiredLabels and ocrLabels must be arrays.');
  const box2d = figureRef?.box_2d ?? figureRef?.box2d;
  const candidates = [];
  const safeId = String(diagramId ?? 'diagram-v2').replace(/[^a-zA-Z0-9_-]/g, '_');
  await fs.mkdir(outputDir, { recursive: true });
  let cropPath = null, cleanedCropPath = null, edgeOverlapScore = null, cropReady = false;
  if (sourcePdfPath && box2d) {
    cropPath = path.join(outputDir, safeId + '.faithful.png');
    try {
      await renderPdfRegionCrop({ pdfPath: sourcePdfPath, pageNumber, box2d, outputPath: cropPath, dpi: DPI });
      const crop = readPng(cropPath);
      cropReady = true;
      candidates.push({ renderMode: 'faithful_crop', filePath: cropPath, width: crop.width, height: crop.height, ocrLabels, rubric });
      if (isDarkChalkboard(crop.data, crop.width, crop.height)) {
        cleanedCropPath = path.join(outputDir, safeId + '.cleaned.png');
        const cleaned = cleanChalkboardRgba(crop.data, crop.width, crop.height);
        await fs.writeFile(cleanedCropPath, PNG.sync.write(Object.assign(new PNG({width:crop.width,height:crop.height}),{data:cleaned})));
        candidates.push({ renderMode: 'cleaned_crop', filePath: cleanedCropPath, width: crop.width, height: crop.height, ocrLabels, cleanedOcrLabels, rubric });
      }
    } catch (error) {
      candidates.push({ renderMode: 'faithful_crop', filePath: null, ocrLabels: [], rubric: {}, cropError: String(error.message ?? error) });
    }
  }
  const firstPass = selectDiagramCandidateV2({ candidates, requiredLabels, stemText, rubric, threshold });
  if (!firstPass.approved && svgMarkup) {
    svgMarkup = sanitizeSvg(svgMarkup);
    const resolvedSvgOcrLabels = svgOcrLabels.length ? svgOcrLabels : extractSvgTextLabels(svgMarkup);
    const svgPath = path.join(outputDir, safeId + '.redraw.svg');
    await fs.writeFile(svgPath, svgMarkup, { encoding: 'utf8', mode: 0o600 });
    if (cropReady && cropPath) {
      const comparisonPath = cleanedCropPath ?? cropPath;
      const source = readPng(comparisonPath);
      const previewPath = path.join(outputDir, safeId + '.redraw.png');
      if (await renderSvg(svgMarkup, previewPath, source.width, source.height)) {
        const rendered = readPng(previewPath);
        const aligned = resizeNearest(rendered, source.width, source.height);
        edgeOverlapScore = computeEdgeOverlapScore(source.data, aligned, source.width, source.height);
      }
    }
    candidates.push({ renderMode: 'svg_redraw', filePath: svgPath, ocrLabels: resolvedSvgOcrLabels, edgeOverlapScore, rubric });
  }
  const selected = selectDiagramCandidateV2({ candidates, requiredLabels, stemText, rubric, threshold });
  const result = {
    ...selected,
    box2d: box2d ?? null,
    cropPath,
    cleanedCropPath,
    edgeOverlapScore: selected.edgeOverlapScore ?? edgeOverlapScore,
    ocrLabels,
    labelLossFlags: selected.labelLossFlags ?? [],
    renderMode: selected.renderMode ?? 'svg_redraw',
    status: selected.approved ? 'approved' : 'needs_review',
    renderModeLabel: ({ faithful_crop: 'Faithful crop', cleaned_crop: 'Cleaned crop', svg_redraw: 'Redrawn SVG' })[selected.renderMode ?? 'svg_redraw']
  };
  if (db && diagramId) {
    db.prepare(`UPDATE diagrams SET render_mode=?,box_2d_json=?,crop_path=?,cleaned_crop_path=?,ocr_labels_json=?,edge_overlap_score=?,label_loss_flags_json=?,approval_status=? WHERE id=?`)
      .run(result.renderMode, JSON.stringify(result.box2d), result.cropPath, result.cleanedCropPath, JSON.stringify(result.ocrLabels), result.edgeOverlapScore, JSON.stringify(result.labelLossFlags), result.status, diagramId);
    if (!result.approved) db.prepare("UPDATE questions SET status='needs_review',updated_at=CURRENT_TIMESTAMP WHERE id=(SELECT question_id FROM diagrams WHERE id=?)").run(diagramId);
  }
  return result;
}

export { isDarkChalkboard, cleanChalkboardRgba, computeEdgeOverlapScore };
