import zlib from "node:zlib";

/**
 * 解码后的 PNG 原始 RGBA 图像信息
 */
export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly rgba: Buffer;
}

/**
 * 非透明有效区域的外接矩形
 */
export interface AlphaBoundingBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
  readonly visiblePixels: number;
}

/**
 * Logo 图片的视觉特征分析结果
 */
export interface LogoAnalysis {
  readonly width: number;
  readonly height: number;
  readonly isWhiteOrGrayscale: boolean;
  readonly bbox: AlphaBoundingBox | null;
  readonly normalizedGrid: Float32Array;
}

export interface CenteringEvaluation {
  readonly isCentered: boolean;
  readonly centerTag: string;
}

/**
 * Paeth 预测器算法（PNG Filter 4）
 */
function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * 原生解析 PNG Buffer 并解码为 RGBA 格式
 * 支持 Color Type 6 (RGBA), 4 (Grayscale+Alpha), 3 (Indexed Palette), 2 (RGB), 0 (Grayscale)
 * 支持普通连续扫描与 Adam7 隔行扫描 (Interlaced PNG)
 */
export function decodePngRgba(buf: Buffer): DecodedPng {
  if (buf.length < 8 || buf.toString("ascii", 1, 4) !== "PNG") {
    throw new Error("Invalid PNG header signature");
  }

  let pos = 8;
  const idatChunks: Buffer[] = [];
  let plteChunk: Buffer | null = null;
  let trnsChunk: Buffer | null = null;
  let width = 0;
  let height = 0;
  let colorType = 6;
  let interlace = 0;

  while (pos < buf.length) {
    const chunkLength = buf.readUInt32BE(pos);
    const chunkType = buf.toString("ascii", pos + 4, pos + 8);
    const chunkData = buf.subarray(pos + 8, pos + 8 + chunkLength);

    if (chunkType === "IHDR") {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      colorType = chunkData[9]!;
      interlace = chunkData[12]!;
    } else if (chunkType === "PLTE") {
      plteChunk = chunkData;
    } else if (chunkType === "tRNS") {
      trnsChunk = chunkData;
    } else if (chunkType === "IDAT") {
      idatChunks.push(chunkData);
    } else if (chunkType === "IEND") {
      break;
    }

    pos += 12 + chunkLength;
  }

  if (width === 0 || height === 0 || idatChunks.length === 0) {
    throw new Error("Corrupted or incomplete PNG data");
  }

  const rawDecompressed = zlib.inflateSync(Buffer.concat(idatChunks));

  let bpp = 4;
  if (colorType === 3 || colorType === 0) bpp = 1;
  else if (colorType === 4) bpp = 2;
  else if (colorType === 2) bpp = 3;
  else if (colorType === 6) bpp = 4;

  const passes =
    interlace === 1
      ? [
          [0, 0, 8, 8],
          [4, 0, 8, 8],
          [0, 4, 4, 8],
          [2, 0, 4, 4],
          [0, 2, 2, 4],
          [1, 0, 2, 2],
          [0, 1, 1, 2],
        ]
      : [[0, 0, 1, 1]];

  const rgba = Buffer.alloc(width * height * 4);
  let srcPos = 0;

  for (const [xOrig, yOrig, xSp, ySp] of passes) {
    const passWidth = Math.floor((width - xOrig! + xSp! - 1) / xSp!);
    const passHeight = Math.floor((height - yOrig! + ySp! - 1) / ySp!);
    if (passWidth <= 0 || passHeight <= 0) continue;

    const passStride = passWidth * bpp;
    const prevRow = Buffer.alloc(passStride);
    const currRow = Buffer.alloc(passStride);

    for (let py = 0; py < passHeight; py++) {
      const filter = rawDecompressed[srcPos++]!;
      for (let i = 0; i < passStride; i++) {
        const curr = rawDecompressed[srcPos++]!;
        const left = i >= bpp ? currRow[i - bpp]! : 0;
        const up = prevRow[i]!;
        const upleft = i >= bpp ? prevRow[i - bpp]! : 0;

        let val = 0;
        if (filter === 0) val = curr;
        else if (filter === 1) val = (curr + left) & 0xff;
        else if (filter === 2) val = (curr + up) & 0xff;
        else if (filter === 3)
          val = (curr + Math.floor((left + up) / 2)) & 0xff;
        else if (filter === 4)
          val = (curr + paethPredictor(left, up, upleft)) & 0xff;

        currRow[i] = val;
      }

      currRow.copy(prevRow);

      const realY = yOrig! + py * ySp!;
      for (let px = 0; px < passWidth; px++) {
        const realX = xOrig! + px * xSp!;
        const dstIdx = (realY * width + realX) * 4;
        const srcIdx = px * bpp;

        if (colorType === 6) {
          rgba[dstIdx] = currRow[srcIdx]!;
          rgba[dstIdx + 1] = currRow[srcIdx + 1]!;
          rgba[dstIdx + 2] = currRow[srcIdx + 2]!;
          rgba[dstIdx + 3] = currRow[srcIdx + 3]!;
        } else if (colorType === 4) {
          const g = currRow[srcIdx]!;
          const a = currRow[srcIdx + 1]!;
          rgba[dstIdx] = g;
          rgba[dstIdx + 1] = g;
          rgba[dstIdx + 2] = g;
          rgba[dstIdx + 3] = a;
        } else if (colorType === 3 && plteChunk) {
          const idx = currRow[srcIdx]!;
          rgba[dstIdx] = plteChunk[idx * 3] ?? 0;
          rgba[dstIdx + 1] = plteChunk[idx * 3 + 1] ?? 0;
          rgba[dstIdx + 2] = plteChunk[idx * 3 + 2] ?? 0;
          rgba[dstIdx + 3] =
            trnsChunk && idx < trnsChunk.length ? trnsChunk[idx]! : 255;
        } else if (colorType === 2) {
          rgba[dstIdx] = currRow[srcIdx]!;
          rgba[dstIdx + 1] = currRow[srcIdx + 1]!;
          rgba[dstIdx + 2] = currRow[srcIdx + 2]!;
          rgba[dstIdx + 3] = 255;
        } else if (colorType === 0) {
          const g = currRow[srcIdx]!;
          rgba[dstIdx] = g;
          rgba[dstIdx + 1] = g;
          rgba[dstIdx + 2] = g;
          rgba[dstIdx + 3] = 255;
        }
      }
    }
  }

  return { width, height, rgba };
}

/**
 * 提取 Logo 的视觉特征（判断白度、计算有效 Bounding Box、生成 48x24 归一化网格）
 */
export function analyzeLogoImage(
  pngBuf: Buffer,
  gridWidth = 48,
  gridHeight = 24,
): LogoAnalysis {
  const { width, height, rgba } = decodePngRgba(pngBuf);

  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;
  let visibleCount = 0;
  let saturatedCount = 0;
  let darkCount = 0;
  let totalBrightness = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3]!;

      if (a > 25) {
        visibleCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        const r = rgba[idx]!;
        const g = rgba[idx + 1]!;
        const b = rgba[idx + 2]!;

        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        if (maxC - minC > 20) {
          saturatedCount++;
        }
        const lum = (r + g + b) / 3;
        if (lum < 150) {
          darkCount++;
        }
        totalBrightness += lum;
      }
    }
  }

  const bbox: AlphaBoundingBox | null =
    visibleCount > 0
      ? {
          minX,
          maxX,
          minY,
          maxY,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
          visiblePixels: visibleCount,
        }
      : null;

  const ar = bbox && bbox.height > 0 ? bbox.width / bbox.height : 0;
  const isStandardAspectRatio = ar >= 2.0 && ar <= 2.45;

  const isWhiteOrGrayscale =
    visibleCount > 50 &&
    saturatedCount / visibleCount < 0.05 &&
    darkCount / visibleCount < 0.05 &&
    isStandardAspectRatio &&
    totalBrightness / visibleCount > 160;

  const normalizedGrid = new Float32Array(gridWidth * gridHeight);

  if (bbox && bbox.width > 0 && bbox.height > 0) {
    for (let gy = 0; gy < gridHeight; gy++) {
      for (let gx = 0; gx < gridWidth; gx++) {
        const sx = Math.floor(bbox.minX + (gx / gridWidth) * bbox.width);
        const sy = Math.floor(bbox.minY + (gy / gridHeight) * bbox.height);
        const a = rgba[(sy * width + sx) * 4 + 3]!;
        normalizedGrid[gy * gridWidth + gx] = a / 255;
      }
    }
  }

  return {
    width,
    height,
    isWhiteOrGrayscale,
    bbox,
    normalizedGrid,
  };
}

/**
 * 计算两个白色 Logo 归一化轮廓的形状交并比（Soft IoU）
 */
export function calculateLogoSimilarity(
  a: LogoAnalysis,
  b: LogoAnalysis,
): number {
  if (!a.isWhiteOrGrayscale || !b.isWhiteOrGrayscale) return 0;
  if (!a.bbox || !b.bbox) return 0;

  const arA = a.bbox.width / a.bbox.height;
  const arB = b.bbox.width / b.bbox.height;
  if (Math.abs(arA - arB) > 0.45) return 0;

  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.normalizedGrid.length; i++) {
    const va = a.normalizedGrid[i]!;
    const vb = b.normalizedGrid[i]!;
    inter += Math.min(va, vb);
    union += Math.max(va, vb);
  }

  return union === 0 ? 1 : inter / union;
}

/**
 * 计算 Logo 有效 BBox 在画布中的居中状态
 * 允许离散像素网格引起的 1px 奇偶差值 (diffX <= 1 && diffY <= 1 视为正中心)
 */
export function evaluateBBoxCentering(
  width: number,
  height: number,
  bbox: { minX: number; maxX: number; minY: number; maxY: number } | null,
): CenteringEvaluation {
  if (!bbox) return { isCentered: false, centerTag: "" };

  const left = bbox.minX;
  const right = width - 1 - bbox.maxX;
  const top = bbox.minY;
  const bottom = height - 1 - bbox.maxY;
  const diffX = Math.abs(left - right);
  const diffY = Math.abs(top - bottom);

  if (diffX <= 1 && diffY <= 1) {
    return { isCentered: true, centerTag: "🎯 **正中心**" };
  }

  const parts: string[] = [];
  if (diffX > 1) {
    const ox = Math.round(diffX / 2);
    parts.push(left < right ? `偏左 ${ox}px` : `偏右 ${ox}px`);
  }
  if (diffY > 1) {
    const oy = Math.round(diffY / 2);
    parts.push(top < bottom ? `偏上 ${oy}px` : `偏下 ${oy}px`);
  }
  return { isCentered: false, centerTag: `*(${parts.join(", ")})*` };
}
