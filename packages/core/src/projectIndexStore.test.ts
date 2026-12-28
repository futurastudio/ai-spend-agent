import { mkdtemp, chmod, lstat, mkdir, open, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createProjectIndexAdapters,
  projectIndexMaxWindowedVariants,
  projectIndexFinancialParserVersion,
  type ProjectIndexFinancialKey
} from "./projectIndexStore.js";
import { localAgentQualitativeParserVersion } from "./localAgentLogs.js";
import { claudeInvocationEvidenceVersion, type ClaudeInvocationEvidence } from "./claudeInvocationEvidence.js";
import type {
  LocalAgentQualitativeIndexKey,
  LocalAgentQualitativeIndexValue
} from "./localAgentLogs.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function isolatedStore() {
  const cacheDirectory = await mkdtemp(join(tmpdir(), "aibill-index-v2-"));
  cleanups.push(() => rm(cacheDirectory, { recursive: true, force: true }));
  return {
    cacheDirectory,
    adapters: createProjectIndexAdapters({ cacheDirectory })
  };
}

const pathHash = "a".repeat(64);

function qualitativeKey(
  overrides: Partial<LocalAgentQualitativeIndexKey> = {}
): LocalAgentQualitativeIndexKey {
  return {
    schemaVersion: 1,
    parserVersion: localAgentQualitativeParserVersion,
    agent: "codex",
    pathHash,
    fileIdentity: "1:2:3:4:5:6",
    sinceIso: null,
    collectInvocationEvidence: true,
    ...overrides
  };
}

function callValue(model: string): LocalAgentQualitativeIndexValue {
  return {
    calls: [{
      agent: "codex",
      model,
      timestamp: "2026-08-17T12:00:00.000Z",
      usage: { inputTokens: 10, outputTokens: 5 }
    }],
    diagnostics: []
  } as unknown as LocalAgentQualitativeIndexValue;
}

function financialKey(
  overrides: Partial<ProjectIndexFinancialKey> = {}
): ProjectIndexFinancialKey {
  return {
    schemaVersion: 2,
    section: "financial",
    agent: "codex",
    pathHash,
    fileIdentity: "1:2:3:4:5:6",
    financialParserVersion: projectIndexFinancialParserVersion,
    ...overrides
  };
}

describe("projectIndexStore", () => {
  it("round-trips per-request tier evidence instead of rejecting the entry", async () => {
    // `maxRequestPromptTokens` must be part of the strict value contract. When
    // it was missing, every write failed with `unrecognized_keys`, the caller
    // swallowed the failure, and the cache never populated — turning the warm
    // sub-second path back into a full multi-GB re-parse on EVERY run.
    const { adapters } = await isolatedStore();
    const value = {
      calls: [{
        agent: "codex",
        model: "gpt-5.6-sol",
        timestamp: "2026-08-17T12:00:00.000Z",
        usageScope: "session_cumulative",
        usageSupport: "complete",
        maxRequestPromptTokens: 250_000,
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 400_000 }
      }],
      diagnostics: []
    } as unknown as LocalAgentQualitativeIndexValue;

    await adapters.financial.write(financialKey(), value);
    const hit = await adapters.financial.read(financialKey());
    expect(hit?.calls[0]?.maxRequestPromptTokens).toBe(250_000);

    await adapters.qualitative.write(qualitativeKey(), value);
    expect((await adapters.qualitative.read(qualitativeKey()))?.calls[0]?.maxRequestPromptTokens)
      .toBe(250_000);
  });

  it("round-trips a qualitative entry and misses on identity change", async () => {
    const { adapters } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("gpt-5.6"));
    const hit = await adapters.qualitative.read(qualitativeKey());
    expect(hit?.calls[0]?.model).toBe("gpt-5.6");
    const miss = await adapters.qualitative.read(
      qualitativeKey({ fileIdentity: "9:9:9:9:9:9" })
    );
    expect(miss).toBeUndefined();
  });

  it("reuses a wider cached window for a narrower request (v1 narrowing rules)", async () => {
    const { adapters } = await isolatedStore();
    await adapters.qualitative.write(
      qualitativeKey({ sinceIso: null, collectInvocationEvidence: false }),
      callValue("gpt-5.6")
    );
    const narrowed = await adapters.qualitative.read(
      qualitativeKey({ sinceIso: "2026-08-10T00:00:00.000Z", collectInvocationEvidence: false })
    );
    expect(narrowed?.calls[0]?.model).toBe("gpt-5.6");
  });

  it("supersedes every stale-identity variant when the file changes", async () => {
    const { adapters } = await isolatedStore();
    await adapters.qualitative.write(
      qualitativeKey({ sinceIso: "2026-08-01T00:00:00.000Z" }),
      callValue("old-window")
    );
    await adapters.qualitative.write(
      qualitativeKey({ fileIdentity: "2:2:2:2:2:2", sinceIso: null }),
      callValue("new-identity")
    );
    const staleWindow = await adapters.qualitative.read(
      qualitativeKey({ sinceIso: "2026-08-01T00:00:00.000Z" })
    );
    expect(staleWindow).toBeUndefined();
  });

  it("bounds windowed variants, keeping the null window plus the newest windows", async () => {
    const { adapters } = await isolatedStore();
    await adapters.qualitative.write(
      qualitativeKey({ sinceIso: null, collectInvocationEvidence: false }),
      callValue("null-window")
    );
    for (let day = 1; day <= projectIndexMaxWindowedVariants + 1; day += 1) {
      await adapters.qualitative.write(
        qualitativeKey({ sinceIso: `2026-08-${String(day).padStart(2, "0")}T00:00:00.000Z` }),
        callValue(`window-${day}`)
      );
    }
    expect(await adapters.qualitative.read(
      qualitativeKey({ sinceIso: null, collectInvocationEvidence: false })
    )).toBeDefined();
    // The oldest bounded window was evicted...
    const oldestExact = await adapters.qualitative.read(
      qualitativeKey({ sinceIso: "2026-08-01T00:00:00.000Z", collectInvocationEvidence: false })
    );
    // ...but the null-window variant still answers it by narrowing.
    expect(oldestExact?.calls[0]?.model).toBe("null-window");
  });

  it("keeps financial and qualitative sections independent", async () => {
    const { adapters } = await isolatedStore();
    await adapters.financial.write(financialKey(), callValue("financial-row"));
    await adapters.qualitative.write(qualitativeKey(), callValue("qualitative-row"));
    expect((await adapters.financial.read(financialKey()))?.calls[0]?.model)
      .toBe("financial-row");
    expect((await adapters.qualitative.read(qualitativeKey()))?.calls[0]?.model)
      .toBe("qualitative-row");
    const financialMiss = await adapters.financial.read(
      financialKey({ fileIdentity: "9:9:9:9:9:9" })
    );
    expect(financialMiss).toBeUndefined();
  });

  it("keeps both sections when their readers save at the same moment", async () => {
    const { adapters } = await isolatedStore();
    await Promise.all([
      adapters.financial.write(financialKey(), callValue("financial-row")),
      adapters.qualitative.write(qualitativeKey(), callValue("qualitative-row"))
    ]);
    expect((await adapters.financial.read(financialKey()))?.calls[0]?.model)
      .toBe("financial-row");
    expect((await adapters.qualitative.read(qualitativeKey()))?.calls[0]?.model)
      .toBe("qualitative-row");
  });

  it("goes on with the next save into an entry after one was refused", async () => {
    const { adapters } = await isolatedStore();
    const [call] = callValue("x".repeat(4_096)).calls;
    const saves = await Promise.allSettled([
      // Over the 8 MB an entry may have.
      adapters.financial.write(financialKey(), { calls: Array(2_100).fill(call), diagnostics: [] }),
      adapters.qualitative.write(qualitativeKey(), callValue("qualitative-row"))
    ]);
    expect(saves.map((save) => save.status)).toEqual(["rejected", "fulfilled"]);
    expect((await adapters.qualitative.read(qualitativeKey()))?.calls[0]?.model)
      .toBe("qualitative-row");
  });

  it("saves while a read is still finding out that there is no store yet", async () => {
    const { cacheDirectory } = await isolatedStore();
    const adapters = createProjectIndexAdapters({ cacheDirectory: join(cacheDirectory, "new") });
    const [found] = await Promise.all([
      adapters.qualitative.read(qualitativeKey()),
      adapters.financial.write(financialKey(), callValue("financial-row"))
    ]);
    expect(found).toBeUndefined();
    expect((await adapters.financial.read(financialKey()))?.calls[0]?.model)
      .toBe("financial-row");
  });

  it("counts usage of another parser version again and keeps the rest of the entry", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("qualitative-row"));
    await adapters.writeOwnership("codex", pathHash, {
      status: "unknown",
      fileIdentity: "1:2:3:4:5:6",
      projectRefs: []
    });
    await adapters.financial.write(financialKey(), callValue("old-count"));
    const shard = join(
      cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2), `${pathHash}.json`
    );
    const stored = JSON.parse(await readFile(shard, "utf8"));
    stored.financial.key.financialParserVersion -= 1;
    await writeFile(shard, JSON.stringify(stored), { mode: 0o600 });

    const updated = createProjectIndexAdapters({ cacheDirectory });
    expect(await updated.financial.read(financialKey())).toBeUndefined();
    await updated.financial.write(financialKey(), callValue("new-count"));
    expect((await updated.financial.read(financialKey()))?.calls[0]?.model).toBe("new-count");
    expect((await updated.qualitative.read(qualitativeKey()))?.calls[0]?.model)
      .toBe("qualitative-row");
    expect((await updated.readOwnership("codex", pathHash))?.status).toBe("unknown");
  });

  it("forces to the disk only what took several runs to collect", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    const file = await open(join(cacheDirectory, "any"), "w");
    const forced = vi.spyOn(Object.getPrototypeOf(file) as typeof file, "sync");
    cleanups.push(async () => {
      forced.mockRestore();
      await file.close();
    });
    await adapters.qualitative.write(qualitativeKey(), callValue("row"));
    await adapters.financial.write(financialKey(), callValue("row"));
    await adapters.claudeInvocations.write(
      { pathHash, fileIdentity: "1:2:3:4:5:6" },
      { isSubagent: false, names: [], compactions: [], commands: [], responses: [] }
    );
    expect(forced).not.toHaveBeenCalled();

    await adapters.writeStreamCheckpoint("codex", pathHash, {
      pin: { dev: 1, ino: 2, birthtimeMs: 3 },
      parserVersion: localAgentQualitativeParserVersion,
      collectInvocationEvidence: false,
      sinceIso: null,
      offset: 64,
      prefixProbe: { bytes: 64, sha256: "c".repeat(64) },
      reducerState: {}
    });
    expect(forced).toHaveBeenCalled();

    // Without its checkpoint the finished entry is all there is.
    forced.mockClear();
    await adapters.deleteStreamCheckpoint("codex", pathHash);
    expect(forced).toHaveBeenCalled();
    expect(await adapters.readStreamCheckpoint("codex", pathHash)).toBeUndefined();
    await adapters.deleteStreamCheckpoint("codex", "b".repeat(64));
  });

  it("financial reads return clones — caller mutation never reaches the memo", async () => {
    const { adapters } = await isolatedStore();
    await adapters.financial.write(financialKey(), callValue("pristine"));
    const first = await adapters.financial.read(financialKey());
    (first!.calls[0] as Record<string, unknown>).workingDirectory = "/leaked/raw/path";
    const second = await adapters.financial.read(financialKey());
    expect((second!.calls[0] as Record<string, unknown>).workingDirectory).toBeUndefined();
  });

  it("rejects financial values carrying invocation evidence", async () => {
    const { adapters } = await isolatedStore();
    const poisoned = {
      ...callValue("x"),
      invocationWindowProof: { allCountedEventsTimestamped: true }
    } as unknown as LocalAgentQualitativeIndexValue;
    await expect(adapters.financial.write(financialKey(), poisoned)).rejects.toThrow();
  });

  it("treats a corrupt document as a miss, never as poison", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("gpt-5.6"));
    const shard = join(
      cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2), `${pathHash}.json`
    );
    await writeFile(shard, "{ torn", { mode: 0o600 });
    const fresh = createProjectIndexAdapters({ cacheDirectory });
    expect(await fresh.qualitative.read(qualitativeKey())).toBeUndefined();
    // And a rewrite repairs it.
    await fresh.qualitative.write(qualitativeKey(), callValue("repaired"));
    expect((await fresh.qualitative.read(qualitativeKey()))?.calls[0]?.model).toBe("repaired");
  });

  it("fails closed on a symlinked entry document", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("gpt-5.6"));
    const shardDirectory = join(
      cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2)
    );
    const shard = join(shardDirectory, `${pathHash}.json`);
    const target = join(cacheDirectory, "outside.json");
    await writeFile(target, "{}", { mode: 0o600 });
    await rm(shard);
    await symlink(target, shard);
    const fresh = createProjectIndexAdapters({ cacheDirectory });
    await expect(fresh.qualitative.read(qualitativeKey())).rejects.toThrow();
  });

  it("stores ownership evidence and returns it only for the owning agent", async () => {
    const { adapters } = await isolatedStore();
    await adapters.writeOwnership("codex", pathHash, {
      status: "unknown",
      fileIdentity: "1:2:3:4:5:6",
      projectRefs: []
    });
    expect((await adapters.readOwnership("codex", pathHash))?.status).toBe("unknown");
    expect(await adapters.readOwnership("claude-code", pathHash)).toBeUndefined();
  });

  it("garbage-collects only unretained path hashes under the writer lock", async () => {
    const { adapters } = await isolatedStore();
    const otherHash = "b".repeat(64);
    await adapters.qualitative.write(qualitativeKey(), callValue("keep"));
    await adapters.qualitative.write(
      qualitativeKey({ pathHash: otherHash }),
      callValue("drop")
    );
    const { removed } = await adapters.collectGarbage({
      retainPathHashes: new Set([pathHash]),
      graceMs: 0
    });
    expect(removed).toBe(1);
    expect((await adapters.qualitative.read(qualitativeKey()))?.calls[0]?.model).toBe("keep");
    expect(await adapters.qualitative.read(qualitativeKey({ pathHash: otherHash })))
      .toBeUndefined();
  });

  it("writes private files and directories only", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("gpt-5.6"));
    const storeRoot = join(cacheDirectory, "project-index-v2");
    const shard = join(storeRoot, "entries", pathHash.slice(0, 2), `${pathHash}.json`);
    for (const path of [storeRoot, join(storeRoot, "entries"), shard]) {
      const info = await lstat(path);
      expect(info.mode & 0o077).toBe(0);
    }
    const contents = await readFile(shard, "utf8");
    expect(contents).not.toContain("workingDirectory\":");
  });

  it("strips raw working directories to refs on write", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    const value = callValue("gpt-5.6");
    const syntheticRoot = join(tmpdir(), "synthetic-project-root");
    (value.calls[0] as Record<string, unknown>).workingDirectory = syntheticRoot;
    await adapters.qualitative.write(qualitativeKey(), value);
    const shard = join(
      cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2), `${pathHash}.json`
    );
    const contents = await readFile(shard, "utf8");
    expect(contents).not.toContain(syntheticRoot);
    expect(contents).toContain("workingDirectoryRef");
  });

  it("last writer wins without tearing when two adapters race on one key", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    const second = createProjectIndexAdapters({ cacheDirectory });
    await Promise.all([
      adapters.qualitative.write(qualitativeKey(), callValue("writer-one")),
      second.qualitative.write(qualitativeKey(), callValue("writer-two"))
    ]);
    const fresh = createProjectIndexAdapters({ cacheDirectory });
    const winner = await fresh.qualitative.read(qualitativeKey());
    expect(["writer-one", "writer-two"]).toContain(winner?.calls[0]?.model);
    const shardDirectory = join(cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2));
    const litter = (await readdir(shardDirectory)).filter((name) => name.endsWith(".tmp"));
    expect(litter).toHaveLength(0);
  });

  it("treats a zero-length crash artifact as a miss and repairs on rewrite", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("gpt-5.6"));
    const shard = join(cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2), `${pathHash}.json`);
    await writeFile(shard, "", { mode: 0o600 });
    const fresh = createProjectIndexAdapters({ cacheDirectory });
    expect(await fresh.qualitative.read(qualitativeKey())).toBeUndefined();
    await fresh.qualitative.write(qualitativeKey(), callValue("repaired"));
    expect((await fresh.qualitative.read(qualitativeKey()))?.calls[0]?.model).toBe("repaired");
  });

  it("GC never removes an entry fresher than the grace window even when unretained", async () => {
    const { adapters } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("fresh"));
    const { removed } = await adapters.collectGarbage({ retainPathHashes: new Set(["b".repeat(64)]) });
    expect(removed).toBe(0);
    expect((await adapters.qualitative.read(qualitativeKey()))?.calls[0]?.model).toBe("fresh");
  });

  it("a write never clobbers a variant another process persisted since this process last read", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    const external = createProjectIndexAdapters({ cacheDirectory });
    await adapters.qualitative.write(qualitativeKey(), callValue("mine"));
    await adapters.qualitative.read(qualitativeKey());
    await external.qualitative.write(qualitativeKey({ sinceIso: "2026-08-10T00:00:00.000Z" }), callValue("theirs"));
    await adapters.qualitative.write(qualitativeKey({ sinceIso: "2026-08-12T00:00:00.000Z" }), callValue("refresh"));
    expect((await external.qualitative.read(
      qualitativeKey({ sinceIso: "2026-08-10T00:00:00.000Z" })
    ))?.calls[0]?.model).toBe("theirs");
  });

  it("rejects qualitative calls that do not belong to the keyed agent", async () => {
    const { adapters } = await isolatedStore();
    const foreign = callValue("x");
    (foreign.calls[0] as Record<string, unknown>).agent = "claude-code";
    await expect(adapters.qualitative.write(qualitativeKey(), foreign)).rejects.toThrow();
  });

  it("never serves ownership recorded for a superseded file identity", async () => {
    const { adapters } = await isolatedStore();
    await adapters.writeOwnership("codex", pathHash, {
      status: "resolved",
      fileIdentity: "1:2:3:4:5:6",
      projectRefs: [`avref_${"c".repeat(64)}`]
    });
    await adapters.qualitative.write(qualitativeKey({ fileIdentity: "7:7:7:7:7:7" }), callValue("rotated"));
    expect(await adapters.readOwnership("codex", pathHash)).toBeUndefined();
  });

  it("prefers the exact windowed variant over a compatible wider one", async () => {
    const { adapters } = await isolatedStore();
    const windowed = qualitativeKey({ sinceIso: "2026-08-10T00:00:00.000Z", collectInvocationEvidence: false });
    await adapters.qualitative.write(qualitativeKey({ sinceIso: null, collectInvocationEvidence: false }), callValue("wide"));
    await adapters.qualitative.write(windowed, callValue("exact"));
    expect((await adapters.qualitative.read(windowed))?.calls[0]?.model).toBe("exact");
  });

  it("refuses to narrow a wider invocation-bearing variant without a window proof", async () => {
    const { adapters } = await isolatedStore();
    const value = {
      ...callValue("wide"),
      invocationFile: {
        invocations: [{ name: "shell", count: 2 }],
        invokedMcpTools: [], invokedSkills: [], invokedSubagents: [], invokedCommands: [],
        assistantTurns: 3,
        contextSignal: {
          agent: "codex", compactionEvents: 0, fileReads: [], repeatedFileReads: [],
          isSubagent: false, readCoverage: "explicit_read_tools_only"
        }
      }
    } as unknown as LocalAgentQualitativeIndexValue;
    await adapters.qualitative.write(qualitativeKey({ sinceIso: null }), value);
    expect(await adapters.qualitative.read(qualitativeKey({ sinceIso: "2026-08-10T00:00:00.000Z" }))).toBeUndefined();
  });

  it("sweeps crash-orphaned tmp litter during GC and tolerates non-entry litter", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("keep"));
    const shardDirectory = join(cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2));
    const deadTemp = join(shardDirectory, `${pathHash}.json.999.dead.tmp`);
    await writeFile(deadTemp, "{ torn", { mode: 0o600 });
    // The sweep keeps a temp file whose mtime is not older than the grace cutoff. A file
    // written in the same millisecond as the sweep's clock read is "not older", so back-date
    // it: a crash-orphaned file is, by definition, old.
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(deadTemp, anHourAgo, anHourAgo);
    await mkdir(join(shardDirectory, "litter.json"), { mode: 0o700 });
    await adapters.collectGarbage({ retainPathHashes: new Set([pathHash]), graceMs: 0 });
    expect((await readdir(shardDirectory)).filter((name) => name.endsWith(".tmp"))).toHaveLength(0);
    expect((await adapters.qualitative.read(qualitativeKey()))?.calls[0]?.model).toBe("keep");
  });

  it("forgets the checkpoints of sessions that are gone, and what a killed save left of them", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.keepOnlyStreamCheckpoints!("codex", new Set());
    expect(await readdir(cacheDirectory)).toEqual([]);

    const [gone, justSaved, otherAgent, newerVersion] = ["b", "c", "d", "e"].map((letter) => letter.repeat(64));
    const checkpoint = {
      pin: { dev: 1, ino: 2, birthtimeMs: 3 },
      parserVersion: localAgentQualitativeParserVersion,
      collectInvocationEvidence: false,
      sinceIso: null,
      offset: 64,
      prefixProbe: { bytes: 64, sha256: "c".repeat(64) },
      reducerState: {}
    };
    for (const hash of [pathHash, gone!, justSaved!]) await adapters.writeStreamCheckpoint("codex", hash, checkpoint);
    await adapters.writeStreamCheckpoint("claude-code", otherAgent!, checkpoint);
    await adapters.qualitative.write(qualitativeKey({ pathHash: gone! }), callValue("history"));
    const folder = join(cacheDirectory, "project-index-v2", "checkpoints");
    await writeFile(join(folder, `${newerVersion}.json`), JSON.stringify({
      kind: "aibill.project_index_checkpoint", schemaVersion: 3
    }), { mode: 0o600 });
    await writeFile(join(folder, `${gone}.json.1.killed.tmp`), "{", { mode: 0o600 });
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    for (const name of await readdir(folder)) {
      if (!name.startsWith(justSaved!)) await utimes(join(folder, name), anHourAgo, anHourAgo);
    }

    await adapters.keepOnlyStreamCheckpoints!("codex", new Set([pathHash]));
    expect((await readdir(folder)).sort()).toEqual(
      [pathHash, justSaved, otherAgent, newerVersion].map((hash) => `${hash}.json`)
    );
    expect((await adapters.qualitative.read(qualitativeKey({ pathHash: gone! })))?.calls[0]?.model).toBe("history");
  });

  it("leaves the v1 qualitative index untouched", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    const v1Path = join(cacheDirectory, "qualitative-index-v1.json");
    await writeFile(v1Path, `${JSON.stringify({ kind: "aibill.qualitative_index", schemaVersion: 1, entries: [] })}\n`, { mode: 0o600 });
    await adapters.qualitative.write(qualitativeKey(), callValue("x"));
    await adapters.collectGarbage({ retainPathHashes: new Set() });
    expect(await readFile(v1Path, "utf8")).toContain("aibill.qualitative_index");
  });

  it("fails closed on a document written by a newer store version", async () => {
    const { adapters, cacheDirectory } = await isolatedStore();
    await adapters.qualitative.write(qualitativeKey(), callValue("current"));
    const shard = join(cacheDirectory, "project-index-v2", "entries", pathHash.slice(0, 2), `${pathHash}.json`);
    await writeFile(shard, `${JSON.stringify({ kind: "aibill.project_index_file", schemaVersion: 3 })}\n`, { mode: 0o600 });
    const fresh = createProjectIndexAdapters({ cacheDirectory });
    await expect(fresh.qualitative.read(qualitativeKey())).rejects.toThrow();
  });

  describe("Claude Code invocation evidence", () => {
    const key = { pathHash, fileIdentity: "1:2:3:4:5:6" };
    const evidence: ClaudeInvocationEvidence = {
      sessionId: "session-1",
      isSubagent: false,
      lastActivityAt: "2026-08-17T12:00:00.000Z",
      startedAt: 1_786_968_000_000,
      names: ["Read", "a.ts", "/compact"],
      compactions: [null],
      commands: [[1_786_968_000_000, 2]],
      responses: [["r".repeat(22), 1_786_968_060_000, [["b".repeat(22), 0, 1]]]]
    };
    const version = `v${claudeInvocationEvidenceVersion}`;
    const documentPath = (cacheDirectory: string) => join(
      cacheDirectory, "project-index-v2", "invocations", version, `${pathHash}.json`
    );

    it("round-trips privately and leaves the entry document alone", async () => {
      const { adapters, cacheDirectory } = await isolatedStore();
      expect(await adapters.claudeInvocations.read(key)).toBeUndefined();
      await adapters.claudeInvocations.write(key, evidence);
      expect(await adapters.claudeInvocations.read(key)).toEqual(evidence);
      expect((await lstat(documentPath(cacheDirectory))).mode & 0o077).toBe(0);
      expect(await readdir(join(cacheDirectory, "project-index-v2"))).toEqual(["invocations"]);
    });

    it("misses when the file, the reader or the document changed", async () => {
      const { adapters, cacheDirectory } = await isolatedStore();
      await adapters.claudeInvocations.write(key, evidence);
      expect(await adapters.claudeInvocations.read({ ...key, fileIdentity: "1:2:4:4:5:6" }))
        .toBeUndefined();
      const target = documentPath(cacheDirectory);
      const stored = JSON.parse(await readFile(target, "utf8"));
      for (const contents of [
        "",
        JSON.stringify(stored).slice(0, -20),
        JSON.stringify({ ...stored, evidenceVersion: claudeInvocationEvidenceVersion + 1 }),
        JSON.stringify({ ...stored, pathHash: "b".repeat(64) }),
        JSON.stringify({ ...stored, evidence: { ...evidence, names: ["Read"] } }),
        JSON.stringify({ ...stored, evidence: { ...evidence, names: ["Read", "a.ts?key=b", "/compact"] } }),
        JSON.stringify({ ...stored, evidence: { ...evidence, prompt: "text" } })
      ]) {
        await writeFile(target, contents, { mode: 0o600 });
        expect(await adapters.claudeInvocations.read(key)).toBeUndefined();
      }
      await adapters.claudeInvocations.write(key, evidence);
      expect(await adapters.claudeInvocations.read(key)).toEqual(evidence);
    });

    it("saves nothing of a transcript in which a name isn't only a name", async () => {
      const { adapters, cacheDirectory } = await isolatedStore();
      const using = (tool: string, used: string, command = "/compact") => ({
        ...evidence,
        names: [tool, used, command]
      });
      for (const plain of [
        using("mcp__claude_ai_Gmail_5ee16721__list_drafts", "a.ts", "/plugin:command"),
        using("Skill", "frontend-design:frontend-design", "compact"),
        using("Agent", "general-purpose"),
        using("Read", "OAuth2AuthenticationProvider.java"),
        using("Read", "task-rename-the-settings-page.md"),
        using("Read", "[slug] (1) & more.tsx"),
        using("Read", "Übersicht 2026-12-26 at 10.00.00\u202FAM.png")
      ]) {
        await adapters.claudeInvocations.write(key, plain);
        expect(await adapters.claudeInvocations.read(key)).toEqual(plain);
      }

      await rm(documentPath(cacheDirectory));
      const secret = `sk-ant-api03-${"MADEUPKEY0".repeat(8)}`;
      const unlistedSecret = `gsk_${"MadeUp7Key".repeat(5)}`;
      for (const other of [
        using("Read", secret),
        using("Read", `${unlistedSecret}.txt`),
        using("Read", "MADEUPKEY1MADEUPKEY1"),
        using("Read", "QwErTyUiOpAsDfGhJkLzXcVb"),
        using("Read", "0a1b2c3d4e5f60718293"),
        using("Read", "v1?key=short"),
        using("Read", "page#part"),
        using("Read", "KEY=value"),
        using("Read", "C:\\Users\\ada\\notes.txt"),
        using("Read", "two\nlines"),
        using("Read", "x".repeat(129)),
        using("Skill", "two words"),
        using("Agent", secret),
        using("two words", "a.ts"),
        using("Read", "a.ts", `/${unlistedSecret}`),
        using("Read", "a.ts", secret),
        using("Read", "a.ts", "Dear Ada, this is between us."),
        { ...evidence, sessionId: secret },
        { ...evidence, parentSessionId: "between us" },
        { ...evidence, lastActivityAt: "yesterday" }
      ]) {
        await expect(adapters.claudeInvocations.write(key, other)).rejects.toThrow();
      }
      expect(await readdir(join(documentPath(cacheDirectory), ".."))).toEqual([]);
    });

    it("keeps one whole document when runs overlap", async () => {
      const { cacheDirectory } = await isolatedStore();
      const versions = Array.from({ length: 8 }, (_, index) => ({
        ...evidence,
        names: ["Read", `file-${index}.ts`, "/compact"]
      }));
      await Promise.all(versions.map((version) => (
        createProjectIndexAdapters({ cacheDirectory }).claudeInvocations.write(key, version)
      )));
      const read = await createProjectIndexAdapters({ cacheDirectory }).claudeInvocations.read(key);
      expect(versions).toContainEqual(read);
      expect(await readdir(join(documentPath(cacheDirectory), ".."))).toHaveLength(1);
    });

    it("forgets transcripts that are gone and everything an older version saved", async () => {
      const { adapters, cacheDirectory } = await isolatedStore();
      await adapters.claudeInvocations.keepOnly(new Set());
      expect(await readdir(cacheDirectory)).toEqual([]);

      const gone = "b".repeat(64);
      await adapters.claudeInvocations.write(key, evidence);
      await adapters.claudeInvocations.write({ ...key, pathHash: gone }, evidence);
      const folder = join(documentPath(cacheDirectory), "..");
      await writeFile(join(folder, `${gone}.json.1.killed.tmp`), "{", { mode: 0o600 });
      const newer = `v${claudeInvocationEvidenceVersion + 1}`;
      for (const other of ["v1", newer]) {
        await mkdir(join(folder, "..", other), { mode: 0o700 });
        await writeFile(join(folder, "..", other, `${pathHash}.json`), "{}", { mode: 0o600 });
      }

      await adapters.claudeInvocations.keepOnly(new Set([pathHash]));
      expect(await readdir(folder)).toEqual([`${pathHash}.json`]);
      expect((await readdir(join(folder, ".."))).sort()).toEqual([version, newer]);
      expect(await adapters.claudeInvocations.read(key)).toEqual(evidence);
    });
  });

  describe("clean-ups", () => {
    type Store = Awaited<ReturnType<typeof filledStore>>;
    // Whoever adds a clean-up adds it here: the first test asks for it.
    const cleanUps: Record<string, (adapters: Store["adapters"]) => Promise<unknown>> = {
      "claudeInvocations.keepOnly": (adapters) => adapters.claudeInvocations.keepOnly(new Set()),
      collectGarbage: (adapters) => adapters.collectGarbage({ retainPathHashes: new Set(), graceMs: 0 }),
      keepOnlyStreamCheckpoints: (adapters) => adapters.keepOnlyStreamCheckpoints!("codex", new Set())
    };
    const runAll = async (adapters: Store["adapters"]) => {
      for (const cleanUp of Object.values(cleanUps)) await cleanUp(adapters);
    };
    const below = async (folder: string, kind: "isFile" | "isDirectory") =>
      (await readdir(folder, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry[kind]())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
        .sort();

    /** One file of each kind, an hour old, and every session gone. */
    async function filledStore() {
      const { adapters, cacheDirectory } = await isolatedStore();
      await adapters.qualitative.write(qualitativeKey(), callValue("history"));
      await adapters.writeStreamCheckpoint("codex", pathHash, {
        pin: { dev: 1, ino: 2, birthtimeMs: 3 },
        parserVersion: localAgentQualitativeParserVersion,
        collectInvocationEvidence: false,
        sinceIso: null,
        offset: 64,
        prefixProbe: { bytes: 64, sha256: "c".repeat(64) },
        reducerState: {}
      });
      await adapters.claudeInvocations.write({ pathHash, fileIdentity: "1:2:3:4:5:6" }, {
        sessionId: "session-1",
        isSubagent: false,
        lastActivityAt: "2026-08-17T12:00:00.000Z",
        startedAt: 1_786_968_000_000,
        names: [],
        compactions: [],
        commands: [],
        responses: []
      });
      const store = join(cacheDirectory, "project-index-v2");
      await mkdir(join(store, "invocations", "v1"), { mode: 0o700 });
      await writeFile(join(store, "invocations", "v1", `${pathHash}.json`), "{}", { mode: 0o600 });
      const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      for (const file of await below(store, "isFile")) await utimes(join(store, file), anHourAgo, anHourAgo);
      return { adapters, store };
    }

    it("are all known to these tests", async () => {
      const functions = (value: object, path = ""): string[] => Object.entries(value).flatMap(([name, member]) => (
        typeof member === "function" ? [path + name] : functions(member as object, `${path}${name}.`)
      ));
      const { adapters } = await isolatedStore();
      expect(functions(adapters).filter((name) => !/(?:^|\.)(?:read|write|delete)/.test(name)).sort())
        .toEqual(Object.keys(cleanUps).sort());
    });

    it("leave nothing of a session that is gone", async () => {
      const { adapters, store } = await filledStore();
      await runAll(adapters);
      expect(await below(store, "isFile")).toEqual([]);
    });

    it("delete nothing outside the store, whichever of its folders is a link", async () => {
      for (const folder of [".", ...await below((await filledStore()).store, "isDirectory")]) {
        const { adapters, store } = await filledStore();
        const outside = await mkdtemp(join(tmpdir(), "aibill-index-outside-"));
        cleanups.push(() => rm(outside, { recursive: true, force: true }));
        // The folder moves out of the store, and a link to it takes its place.
        await rename(join(store, folder), join(outside, "moved"));
        await symlink(join(outside, "moved"), join(store, folder));
        const files = await below(outside, "isFile");
        expect(files).not.toEqual([]);

        await runAll(adapters);
        expect(await below(outside, "isFile"), `${join("project-index-v2", folder)} is a link`).toEqual(files);
      }
    });
  });

  it("refuses an unsafe cache directory", async () => {
    const cacheDirectory = await mkdtemp(join(tmpdir(), "aibill-index-loose-"));
    cleanups.push(() => rm(cacheDirectory, { recursive: true, force: true }));
    await mkdir(join(cacheDirectory, "keep"), { recursive: true });
    await chmod(cacheDirectory, 0o755);
    const adapters = createProjectIndexAdapters({ cacheDirectory });
    if (process.platform !== "win32") {
      await expect(
        adapters.qualitative.write(qualitativeKey(), callValue("x"))
      ).rejects.toThrow();
    }
  });
});
