import { readFileSync } from "node:fs";

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK_TYPE = 0x4e4f534a;
const GLB_HEADER_SIZE = 12;
const CHUNK_HEADER_SIZE = 8;

interface GlbResourceWithUri {
  uri?: unknown;
}

interface GlbJson {
  buffers?: GlbResourceWithUri[];
  images?: GlbResourceWithUri[];
}

export function findExternalGlbUris(json: GlbJson): string[] {
  const uris = [...(json.buffers ?? []), ...(json.images ?? [])]
    .map(({ uri }) => uri)
    .filter((uri): uri is string => typeof uri === "string")
    .filter((uri) => !uri.toLowerCase().startsWith("data:"));

  return [...new Set(uris)].sort();
}

export function inspectGlbExternalUris(filePath: string): string[] {
  const file = readFileSync(filePath);
  if (file.length < GLB_HEADER_SIZE) {
    throw new Error("GLB 文件短于标准头部");
  }
  if (file.readUInt32LE(0) !== GLB_MAGIC) {
    throw new Error("GLB magic 无效");
  }
  if (file.readUInt32LE(4) !== 2) {
    throw new Error(`不支持 GLB version ${file.readUInt32LE(4)}`);
  }

  const declaredLength = file.readUInt32LE(8);
  if (declaredLength !== file.length) {
    throw new Error(
      `GLB 声明长度 ${declaredLength} 与文件长度 ${file.length} 不一致`,
    );
  }

  let offset = GLB_HEADER_SIZE;
  while (offset + CHUNK_HEADER_SIZE <= file.length) {
    const chunkLength = file.readUInt32LE(offset);
    const chunkType = file.readUInt32LE(offset + 4);
    const chunkStart = offset + CHUNK_HEADER_SIZE;
    const chunkEnd = chunkStart + chunkLength;
    if (chunkEnd > file.length) {
      throw new Error("GLB chunk 超出文件边界");
    }

    if (chunkType === JSON_CHUNK_TYPE) {
      let source = file.toString("utf8", chunkStart, chunkEnd);
      while (source.length > 0) {
        const trailingCode = source.charCodeAt(source.length - 1);
        if (trailingCode !== 0 && trailingCode !== 0x20) break;
        source = source.slice(0, -1);
      }
      return findExternalGlbUris(JSON.parse(source) as GlbJson);
    }
    offset = chunkEnd;
  }

  throw new Error("GLB 缺少 JSON chunk");
}
