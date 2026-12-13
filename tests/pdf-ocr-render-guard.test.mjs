import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOcrImagesAvailable } from '../src/services/pdf/ocr-render-guard.js';

test('OCR-dependent PDFs fail clearly when rendering failed and no page image exists', () => {
 const renderError = new Error('pdftoppm timed out');
 assert.throws(
  () => assertOcrImagesAvailable({
   pages: [{ pageNumber: 1, text: '' }, { pageNumber: 2, text: '' }, { pageNumber: 3, text: ' ' }],
   pageCount: 3,
   renderError
  }),
  error => error.code === 'PDF_IMAGE_RENDER_FAILED' && /OCR is required/.test(error.message) && error.cause === renderError
 );
});

test('text PDFs may continue when page rendering is unavailable', () => {
 assert.doesNotThrow(() => assertOcrImagesAvailable({
  pages: [{ text: 'Question 1' }, { text: 'Question 2' }, { text: '' }],
  pageCount: 3,
  renderError: new Error('render failed')
 }));
});

test('OCR PDFs with at least one available page image are not rejected by the guard', () => {
 assert.doesNotThrow(() => assertOcrImagesAvailable({
  pages: [{ text: '', imagePath: '/tmp/page-1.jpg' }, { text: '' }],
  pageCount: 2,
  renderError: new Error('partial render')
 }));
});
