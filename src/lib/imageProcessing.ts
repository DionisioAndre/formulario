import type { SignatureAnalysis } from '../types/vistoria.ts';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível descodificar a imagem.'));
    img.src = src;
  });
}

export async function processGraphicImage(params: {
  dataUrl: string;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
  removeBackground?: boolean;
  bgThreshold?: number;
  contrast?: number;
  targetWidth?: number;
  targetHeight?: number;
}): Promise<string> {
  const img = await loadImage(params.dataUrl);
  const w = params.targetWidth ?? 600;
  const h = params.targetHeight ?? 240;
  const scale = params.scale ?? 1;
  const offsetX = params.offsetX ?? 0;
  const offsetY = params.offsetY ?? 0;
  const removeBackground = params.removeBackground ?? true;
  const bgThreshold = params.bgThreshold ?? 225;
  const contrast = params.contrast ?? 1.15;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponível.');

  ctx.clearRect(0, 0, w, h);

  const fitRatio = Math.min((w * 0.88) / img.width, (h * 0.88) / img.height);
  const drawW = img.width * fitRatio * scale;
  const drawH = img.height * fitRatio * scale;
  const drawX = (w - drawW) / 2 + offsetX;
  const drawY = (h - drawH) / 2 + offsetY;

  ctx.drawImage(img, drawX, drawY, drawW, drawH);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    let a = data[i + 3];

    if (a === 0) continue;

    // Contrast adjustment around midpoint 128
    r = Math.min(255, Math.max(0, (r - 128) * contrast + 128));
    g = Math.min(255, Math.max(0, (g - 128) * contrast + 128));
    b = Math.min(255, Math.max(0, (b - 128) * contrast + 128));

    if (removeBackground) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
      // Light neutral background removal with soft feathering
      if (lum >= bgThreshold && maxDiff < 32) {
        a = 0;
      } else if (lum >= bgThreshold - 25 && maxDiff < 32) {
        const factor = (bgThreshold - lum) / 25;
        a = Math.round(a * Math.max(0, Math.min(1, factor)));
      }
    }

    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

function extractInkGrid(imgData: ImageData): number[] {
  const cols = 16;
  const rows = 8;
  const grid = new Array(cols * rows).fill(0);
  const { width, height, data } = imgData;

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = data[idx + 3];
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (a > 40 && lum < 210) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const boxW = Math.max(1, maxX - minX + 1);
  const boxH = Math.max(1, maxY - minY + 1);

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const idx = (y * width + x) * 4;
      const a = data[idx + 3];
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (a > 40 && lum < 210) {
        const gx = Math.min(cols - 1, Math.floor(((x - minX) / boxW) * cols));
        const gy = Math.min(rows - 1, Math.floor(((y - minY) / boxH) * rows));
        grid[gy * cols + gx] += 1;
      }
    }
  }

  const maxVal = Math.max(1, ...grid);
  return grid.map((v) => v / maxVal);
}

export async function analyzeSignatureImage(
  dataUrl: string,
  previousDataUrl?: string | null
): Promise<SignatureAnalysis> {
  const img = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponível.');

  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, img.width, img.height);
  const { data, width, height } = imageData;

  let inkPixels = 0;
  let transparentPixels = 0;
  let bgLightPixels = 0;
  let edgeInkPixels = 0;
  let laplacianEnergy = 0;
  let gradientSamples = 0;

  const totalPixels = width * height;
  const lumGrid = new Float32Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const a = data[idx + 3];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    lumGrid[i] = a < 20 ? 255 : lum;

    if (a < 25) {
      transparentPixels++;
    } else if (lum >= 225) {
      bgLightPixels++;
    } else {
      inkPixels++;
      const x = i % width;
      const y = Math.floor(i / width);
      if (x < 3 || x >= width - 3 || y < 3 || y >= height - 3) {
        edgeInkPixels++;
      }
    }
  }

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (lumGrid[i] < 210) {
        const lap = Math.abs(
          4 * lumGrid[i] - lumGrid[i - 1] - lumGrid[i + 1] - lumGrid[i - width] - lumGrid[i + width]
        );
        laplacianEnergy += lap;
        gradientSamples++;
      }
    }
  }

  const inkCoveragePct = Number(((inkPixels / Math.max(1, totalPixels)) * 100).toFixed(2));
  const hasVisibleSignature = inkCoveragePct >= 0.35 && inkCoveragePct <= 65;
  const hasTransparency = transparentPixels / Math.max(1, totalPixels) > 0.2;
  const backgroundUniformityPct = Number(
    (((transparentPixels + bgLightPixels) / Math.max(1, totalPixels)) * 100).toFixed(1)
  );
  const sharpnessScore = Number((gradientSamples > 0 ? laplacianEnergy / gradientSamples : 0).toFixed(1));
  const isBlurry = sharpnessScore < 18 && hasVisibleSignature;
  const isLowResolution = width < 220 || height < 80;
  const edgeClipped = inkPixels > 0 && edgeInkPixels / inkPixels > 0.04;

  let similarityScore: number | null = null;
  if (previousDataUrl && hasVisibleSignature) {
    try {
      const prevImg = await loadImage(previousDataUrl);
      const prevCanvas = document.createElement('canvas');
      prevCanvas.width = prevImg.width;
      prevCanvas.height = prevImg.height;
      const pCtx = prevCanvas.getContext('2d');
      if (pCtx) {
        pCtx.drawImage(prevImg, 0, 0);
        const prevData = pCtx.getImageData(0, 0, prevImg.width, prevImg.height);
        const vecA = extractInkGrid(imageData);
        const vecB = extractInkGrid(prevData);
        let dot = 0;
        let magA = 0;
        let magB = 0;
        for (let k = 0; k < vecA.length; k++) {
          dot += vecA[k] * vecB[k];
          magA += vecA[k] * vecA[k];
          magB += vecB[k] * vecB[k];
        }
        const denom = Math.sqrt(magA) * Math.sqrt(magB);
        similarityScore = denom > 0 ? Number(((dot / denom) * 100).toFixed(1)) : 0;
      }
    } catch {
      similarityScore = null;
    }
  }

  const warnings: string[] = [];
  if (!hasVisibleSignature) {
    warnings.push('Não foi detectado um traço de assinatura legível ou o preenchimento é excessivo.');
  }
  if (isLowResolution) {
    warnings.push(`Resolução reduzida (${width}×${height}px). Recomenda-se pelo menos 300×120px.`);
  }
  if (isBlurry) {
    warnings.push('Nitidez reduzida: a assinatura apresenta contornos desfocados.');
  }
  if (!hasTransparency && backgroundUniformityPct < 85) {
    warnings.push('Fundo não uniforme detectado. Active a remoção de fundo para melhor enquadramento.');
  }
  if (edgeClipped) {
    warnings.push('Possível recorte nas extremidades: parte do traço toca os limites da imagem.');
  }
  if (similarityScore !== null && similarityScore < 55) {
    warnings.push(`Diferença visual relevante em relação à assinatura anterior (${similarityScore}%).`);
  }

  return {
    hasVisibleSignature,
    inkCoveragePct,
    width,
    height,
    sharpnessScore,
    isBlurry,
    isLowResolution,
    backgroundUniformityPct,
    hasTransparency,
    edgeClipped,
    similarityScore,
    warnings,
  };
}

export async function compressPhotoFile(file: File, maxWidth = 1400, quality = 0.84): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Falha ao ler fotografia.'));
    reader.readAsDataURL(file);
  });

  const img = await loadImage(rawUrl);
  const scale = img.width > maxWidth ? maxWidth / img.width : 1;
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return rawUrl;

  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}
