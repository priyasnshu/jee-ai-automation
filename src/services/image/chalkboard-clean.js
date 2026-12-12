const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function isDarkChalkboard(rgba, width, height) {
  if (!(rgba instanceof Uint8Array || Buffer.isBuffer(rgba)) || rgba.length !== width * height * 4 || width < 1 || height < 1) {
    throw new TypeError('Expected a valid RGBA pixel buffer and positive dimensions.');
  }
  let luminance = 0, sampled = 0;
  const stride = Math.max(1, Math.floor((width * height) / 4096));
  for (let pixel = 0; pixel < width * height; pixel += stride) {
    const i = pixel * 4;
    if (rgba[i + 3] < 16) continue;
    luminance += 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    sampled += 1;
  }
  return sampled > 0 && luminance / sampled < 105;
}

/** Keep near-white, low-chroma chalk marks and render them as dark ink on white. */
export function cleanChalkboardRgba(rgba, width, height, options = {}) {
  if (!(rgba instanceof Uint8Array || Buffer.isBuffer(rgba)) || rgba.length !== width * height * 4 || width < 1 || height < 1) {
    throw new TypeError('Expected a valid RGBA pixel buffer and positive dimensions.');
  }
  const minLuminance = clamp(Number(options.minLuminance ?? 168), 0, 255);
  const maxSaturation = clamp(Number(options.maxSaturation ?? 48), 0, 255);
  const output = Buffer.alloc(rgba.length, 255);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const saturation = max === 0 ? 0 : ((max - min) / max) * 255;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const alpha = rgba[i + 3] / 255;
    if (alpha > 0.05 && luminance >= minLuminance && saturation <= maxSaturation) {
      const ink = Math.round(255 - luminance);
      output[i] = output[i + 1] = output[i + 2] = ink;
      output[i + 3] = 255;
    } else {
      output[i] = output[i + 1] = output[i + 2] = 255;
      output[i + 3] = 255;
    }
  }
  return output;
}

function luminanceAt(rgba, index) {
  return 0.2126 * rgba[index] + 0.7152 * rgba[index + 1] + 0.0722 * rgba[index + 2];
}
function edgeMap(rgba, width, height) {
  const map = new Uint8Array(width * height);
  const gray = new Float32Array(width * height);
  for (let p = 0; p < width * height; p++) gray[p] = luminanceAt(rgba, p * 4);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const p = y * width + x;
    const gx = -gray[p-width-1] + gray[p-width+1] - 2*gray[p-1] + 2*gray[p+1] - gray[p+width-1] + gray[p+width+1];
    const gy = -gray[p-width-1] - 2*gray[p-width] - gray[p-width+1] + gray[p+width-1] + 2*gray[p+width] + gray[p+width+1];
    if (Math.hypot(gx, gy) >= 180) map[p] = 1;
  }
  return map;
}

/** Deterministic blend of Sobel edge Dice and global luminance SSIM (0..1). */
export function computeEdgeOverlapScore(rgbaA, rgbaB, width, height) {
  const valid = value => (value instanceof Uint8Array || Buffer.isBuffer(value)) && value.length === width * height * 4;
  if (!valid(rgbaA) || !valid(rgbaB) || width < 3 || height < 3) throw new TypeError('Both RGBA buffers must match dimensions of at least 3x3.');
  const edgesA = edgeMap(rgbaA, width, height), edgesB = edgeMap(rgbaB, width, height);
  let countA = 0, countB = 0, overlap = 0;
  for (let i = 0; i < edgesA.length; i++) {
    if (edgesA[i]) countA++;
    if (edgesB[i]) countB++;
    if (edgesA[i] && edgesB[i]) overlap++;
  }
  const edgeDice = countA + countB ? (2 * overlap) / (countA + countB) : 1;
  const n = width * height;
  let meanA = 0, meanB = 0;
  const a = new Float64Array(n), b = new Float64Array(n);
  for (let p = 0; p < n; p++) { a[p] = luminanceAt(rgbaA, p*4); b[p] = luminanceAt(rgbaB, p*4); meanA += a[p]; meanB += b[p]; }
  meanA /= n; meanB /= n;
  let varA = 0, varB = 0, covariance = 0;
  for (let p = 0; p < n; p++) { const da=a[p]-meanA, db=b[p]-meanB; varA+=da*da; varB+=db*db; covariance+=da*db; }
  varA /= n-1; varB /= n-1; covariance /= n-1;
  const c1 = 6.5025, c2 = 58.5225;
  const ssim = ((2*meanA*meanB+c1)*(2*covariance+c2))/((meanA*meanA+meanB*meanB+c1)*(varA+varB+c2));
  return clamp(0.75 * edgeDice + 0.25 * clamp((ssim + 1) / 2, 0, 1), 0, 1);
}
