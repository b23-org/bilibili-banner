import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  analyzeLogoImage,
  calculateLogoSimilarity,
  decodePngRgba,
} from "../scripts/shared/logo-image";

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Buffer): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter 0
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("Logo 图像特征分析与 PNG 解码器", () => {
  const fixturePath = path.resolve(
    process.cwd(),
    "test/fixtures/interlaced-white-logo.png",
  );

  it("能正确解码 Adam7 隔行扫描 PNG 图像且像素不失真", () => {
    const buf = fs.readFileSync(fixturePath);
    expect(buf[28]).toBe(1);

    const decoded = decodePngRgba(buf);
    expect(decoded.width).toBe(220);
    expect(decoded.height).toBe(105);

    let visibleCount = 0;
    let whiteCount = 0;
    for (let i = 0; i < decoded.rgba.length; i += 4) {
      const a = decoded.rgba[i + 3]!;
      if (a > 25) {
        visibleCount++;
        const r = decoded.rgba[i]!;
        const g = decoded.rgba[i + 1]!;
        const b = decoded.rgba[i + 2]!;
        if (r === 255 && g === 255 && b === 255) {
          whiteCount++;
        }
      }
    }

    expect(visibleCount).toBeGreaterThan(1000);
    expect(whiteCount / visibleCount).toBe(1);
  });

  it("能正确将隔行与连续扫描白色 Logo 识别为纯白并计算高相似度", () => {
    const candidateBuf = fs.readFileSync(fixturePath);
    const decoded = decodePngRgba(candidateBuf);
    // 生成一份平移 2px 的连续扫描同款白色 Logo，不依赖本地未入库的 public/assets
    const shifted = Buffer.alloc(decoded.rgba.length);
    for (let y = 0; y < decoded.height; y++) {
      for (let x = 2; x < decoded.width; x++) {
        const srcIdx = (y * decoded.width + (x - 2)) * 4;
        const dstIdx = (y * decoded.width + x) * 4;
        decoded.rgba.copy(shifted, dstIdx, srcIdx, srcIdx + 4);
      }
    }
    const standardBuf = encodeRgbaPng(decoded.width, decoded.height, shifted);

    const candidateAnalysis = analyzeLogoImage(candidateBuf);
    const standardAnalysis = analyzeLogoImage(standardBuf);

    expect(candidateAnalysis.isWhiteOrGrayscale).toBe(true);
    expect(standardAnalysis.isWhiteOrGrayscale).toBe(true);
    expect(candidateAnalysis.bbox).not.toBeNull();

    const similarity = calculateLogoSimilarity(
      candidateAnalysis,
      standardAnalysis,
    );
    expect(similarity).toBeGreaterThanOrEqual(0.95);
  });

  it("能自动识别并排除带有深色阴影/边框的 Logo", () => {
    const width = 220;
    const height = 100;
    const rgba = Buffer.alloc(width * height * 4);
    // 标准比例 2.2:1 (110x50)，其中 20% 区域为深色描边像素
    for (let y = 25; y < 75; y++) {
      for (let x = 55; x < 165; x++) {
        const idx = (y * width + x) * 4;
        const isDarkBorder = y < 35;
        const c = isDarkBorder ? 20 : 255;
        rgba[idx] = c;
        rgba[idx + 1] = c;
        rgba[idx + 2] = c;
        rgba[idx + 3] = 255;
      }
    }
    const analysis = analyzeLogoImage(encodeRgbaPng(width, height, rgba));
    expect(analysis.isWhiteOrGrayscale).toBe(false);
  });

  it("能自动识别并排除附带额外横排文字内容的超宽 Logo", () => {
    const width = 260;
    const height = 80;
    const rgba = Buffer.alloc(width * height * 4);
    // 有效区域 220x40 -> 长宽比 5.5 (> 2.45)
    for (let y = 20; y < 60; y++) {
      for (let x = 20; x < 240; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 255;
        rgba[idx + 1] = 255;
        rgba[idx + 2] = 255;
        rgba[idx + 3] = 255;
      }
    }
    const analysis = analyzeLogoImage(encodeRgbaPng(width, height, rgba));
    expect(analysis.isWhiteOrGrayscale).toBe(false);
  });
});
