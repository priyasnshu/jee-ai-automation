import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env.js';
import { logger } from '../logger.js';

const execFileAsync = promisify(execFile);
const PAGE_WINDOW = 8;
const MAX_BUFFER = 4 * 1024 * 1024;

function positiveInteger(value, name) {
 if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive safe integer.`);
}

async function renderWindow({ pdfPath, outputDir, prefix, startPage, endPage, dpi }) {
 await execFileAsync('pdftoppm', ['-f', String(startPage), '-l', String(endPage), '-r', String(dpi), '-png', pdfPath, prefix],
  { timeout: 120000, maxBuffer: MAX_BUFFER, windowsHide: true });
 const prefixName = path.basename(prefix);
 const entries = await fs.readdir(outputDir);
 const byPage = new Map();
 for (const name of entries) {
  if (!name.startsWith(`${prefixName}-`) || !name.toLowerCase().endsWith('.png')) continue;
  const pageText = name.slice(prefixName.length + 1, -4);
  if (/^\d+$/.test(pageText)) byPage.set(Number(pageText), path.join(outputDir, name));
 }
 const pages = [];
 for (let pageNumber = startPage; pageNumber <= endPage; pageNumber += 1) {
  const imagePath = byPage.get(pageNumber);
  if (!imagePath) throw new Error(`pdftoppm did not produce the expected image for page ${pageNumber}.`);
  pages.push({ pageNumber, imagePath, renderDpi: dpi });
 }
 return pages;
}

/** Render a requested range in bounded windows of no more than eight pages. */
export async function renderPdfPagesToImages({ pdfPath, outputDir, startPage = 1, pageCount = PAGE_WINDOW, dpi = env.PDF_RENDER_DPI }) {
 if (typeof pdfPath !== 'string' || !pdfPath.trim()) throw new TypeError('pdfPath is required.');
 if (typeof outputDir !== 'string' || !outputDir.trim()) throw new TypeError('outputDir is required.');
 positiveInteger(startPage, 'startPage'); positiveInteger(pageCount, 'pageCount'); positiveInteger(dpi, 'dpi');
 const source = path.resolve(pdfPath); const destination = path.resolve(outputDir);
 await fs.access(source); await fs.mkdir(destination, { recursive: true });
 // Unique prefixes prevent concurrent renders and stale files from being mistaken for fresh pages.
 const prefix = path.join(destination, `render-${randomUUID()}`);
 const rendered = [];
 for (let offset = 0; offset < pageCount; offset += PAGE_WINDOW) {
  const first = startPage + offset;
  const last = Math.min(startPage + pageCount - 1, first + PAGE_WINDOW - 1);
  rendered.push(...await renderWindow({ pdfPath: source, outputDir: destination, prefix, startPage: first, endPage: last, dpi }));
 }
 logger.info({ pdfPath: source, pages: rendered.length, dpi }, 'Rendered PDF pages to PNG');
 return rendered;
}

/** Render all pages for compiled-PDF visual QA, still in bounded windows. */
export async function renderCompiledPdfForAudit({ pdfPath, outputDir, pageCount, dpi = env.PDF_RENDER_DPI }) {
 positiveInteger(pageCount, 'pageCount');
 return renderPdfPagesToImages({ pdfPath, outputDir, startPage: 1, pageCount, dpi });
}

export function box2dToPixels({box2d,width,height}){
 if(!Array.isArray(box2d)||box2d.length!==4||!box2d.every(Number.isFinite))throw new TypeError('box2d must be [ymin,xmin,ymax,xmax].');
 positiveInteger(width,'width');positiveInteger(height,'height');
 const [ymin,xmin,ymax,xmax]=box2d,clamp=(v,max)=>Math.max(0,Math.min(max,Math.round(v*max/1000)));
 const x=clamp(xmin,width),y=clamp(ymin,height),right=clamp(xmax,width),bottom=clamp(ymax,height);
 if(right<=x||bottom<=y)throw new RangeError('box2d must describe a non-empty crop.');
 return {x,y,width:right-x,height:bottom-y};
}
export async function renderPdfRegionCrop({pdfPath,outputDir,pageNumber,box2d,pageWidth,pageHeight,dpi=300}){
 if(typeof pdfPath!=='string'||!pdfPath.trim()||typeof outputDir!=='string'||!outputDir.trim())throw new TypeError('pdfPath and outputDir are required.');
 positiveInteger(pageNumber,'pageNumber');positiveInteger(dpi,'dpi');
 const crop=box2dToPixels({box2d,width:pageWidth,height:pageHeight}),source=path.resolve(pdfPath),destination=path.resolve(outputDir);
 await fs.access(source);await fs.mkdir(destination,{recursive:true});
 const prefix=path.join(destination,'region-'+randomUUID());
 await execFileAsync('pdftoppm',['-f',String(pageNumber),'-l',String(pageNumber),'-r',String(dpi),'-x',String(crop.x),'-y',String(crop.y),'-W',String(crop.width),'-H',String(crop.height),'-singlefile','-png',source,prefix],{timeout:120000,maxBuffer:MAX_BUFFER,windowsHide:true});
 const imagePath=prefix+'.png';await fs.access(imagePath);return {imagePath,pageNumber,renderDpi:dpi,...crop};
}
