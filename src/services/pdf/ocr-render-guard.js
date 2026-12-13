/**
 * Fail an OCR-dependent PDF when page rendering failed and no usable page
 * image exists. Text-heavy PDFs can still continue through text extraction.
 */
export function assertOcrImagesAvailable({ pages, pageCount, renderError }) {
 const pageTotal = Number.isSafeInteger(pageCount) && pageCount > 0 ? pageCount : pages.length;
 const emptyTextPages = pages.filter(page => !String(page.text ?? '').trim()).length;
 const ocrRequired = pageTotal > 0 && emptyTextPages >= Math.ceil(pageTotal / 2);
 const hasAnyImage = pages.some(page => typeof page.imagePath === 'string' && page.imagePath.length > 0);

 if (ocrRequired && !hasAnyImage) {
  const error = new Error(`PDF_IMAGE_RENDER_FAILED: OCR is required for ${emptyTextPages} of ${pageTotal} pages, but page images could not be rendered. ${String(renderError?.message ?? renderError ?? 'Unknown render error')}`);
  error.code = 'PDF_IMAGE_RENDER_FAILED';
  error.cause = renderError;
  throw error;
 }
}
