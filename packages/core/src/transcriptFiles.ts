import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { basename, resolve } from "node:path";

type FileChangeMetadata = {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;
};

/** Changes whenever a file was appended to, rewritten, truncated, replaced or restored. */
export function qualitativeFileIdentity(metadata: FileChangeMetadata): string {
  return [
    metadata.dev,
    metadata.ino,
    metadata.size,
    metadata.mtimeMs,
    metadata.ctimeMs,
    metadata.birthtimeMs
  ].join(":");
}

/** Opaque name of a transcript in the private project index. */
export function transcriptPathHash(filePath: string): string {
  return createHash("sha256").update(resolve(filePath)).digest("hex");
}

/**
 * The name of a file a tool was given. A web address loses its sign-in, query
 * and fragment first: they often hold a key. A password can hold "/", "?", "#"
 * and "@" itself, so it ends at the last "@". A number before "/" is a port.
 */
export function fileNameFrom(pathOrAddress: string): string {
  const address = /\w:\/\/(?:[^/?#:]*:(?!\d+\/)[\s\S]*@|[^/?#]*@)?([^?#]*)/.exec(pathOrAddress);
  // The second step is for "ada:pass@host" and "https:/ada:pass@host".
  return basename(address ? address[1]! : pathOrAddress).replace(/^[^\s:@\\]*:[^\s\\]*@/, "");
}

const READ_BYTES = 4 * 1024 * 1024;
const SMALLEST_READ_BYTES = 64 * 1024;
const NEWLINE = 0x0a;

/**
 * Hands every "\n"-separated line of a file to `onLine`, in order, keeping one
 * chunk and the current line in memory instead of the whole file.
 */
export async function readLines(
  filePath: string,
  onLine: (line: string) => void
): Promise<void> {
  const handle = await open(filePath, "r");
  try {
    // Most transcripts are small, and a full-size buffer for each one of
    // thousands costs more in garbage collection than the reading does.
    const { size } = await handle.stat();
    const buffer = Buffer.allocUnsafe(Math.max(SMALLEST_READ_BYTES, Math.min(READ_BYTES, size)));
    // The parts of a line that started in an earlier chunk.
    let carried: Buffer[] = [];
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      let end = chunk.indexOf(NEWLINE);
      while (end !== -1) {
        if (carried.length > 0) {
          onLine(Buffer.concat([...carried, chunk.subarray(start, end)]).toString("utf8"));
          carried = [];
        } else {
          onLine(chunk.toString("utf8", start, end));
        }
        start = end + 1;
        end = chunk.indexOf(NEWLINE, start);
      }
      // Copied, because the next read overwrites the chunk.
      if (start < bytesRead) carried.push(Buffer.from(chunk.subarray(start)));
    }
    if (carried.length > 0) onLine(Buffer.concat(carried).toString("utf8"));
  } finally {
    await handle.close();
  }
}

/** Undefined, which no JSON text can mean, when the text is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
