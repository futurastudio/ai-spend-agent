import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./index.js";

/**
 * COMMAND-SEQUENCE INVARIANTS.
 *
 * Unit tests exercise commands in isolation; real users run them in sequence
 * against shared persisted state. Every launch-blocking bug found in field
 * testing lived in the seams between commands (stale snapshots, mislabeled
 * modes, artifacts routed by poisoned state). This suite runs the realistic
 * sequences and asserts the invariants that must survive ANY order:
 *
 *  I1. DATA MODE never claims "connected" unless provider-sourced records exist.
 *  I2. Back-to-back commands agree on the total (one engine, one moment).
 *  I3. Local-log users always get the coding-agent artifact — agency framing
 *      (unmapped-client, margin risk) can never leak in via persisted state.
 *  IN PRACTICE: add a sequence here for every new command that writes state.
 */
describe("command-sequence invariants (fixture logs, shared state)", () => {
  beforeEach(async () => {
    process.env.AI_SPEND_CLAUDE_LOGS_DIR = await mkdtemp(join(tmpdir(), "seq-claude-"));
    process.env.AI_SPEND_CODEX_LOGS_DIR = await mkdtemp(join(tmpdir(), "seq-codex-"));
    process.env.AI_SPEND_CLAUDE_HOME_DIR = await mkdtemp(join(tmpdir(), "seq-home-"));
    process.env.AI_SPEND_CLAUDE_CONFIG = join(process.env.AI_SPEND_CLAUDE_HOME_DIR, "missing.json");
    process.env.AI_SPEND_CODEX_AUTH = join(process.env.AI_SPEND_CLAUDE_HOME_DIR, "missing-auth.json");
    process.env.AIBILL_CACHE_DIR = await mkdtemp(join(tmpdir(), "seq-cache-"));

    const projDir = join(process.env.AI_SPEND_CLAUDE_LOGS_DIR, "-Users-dev-myapp");
    await mkdir(projDir, { recursive: true });
    await writeFile(join(projDir, "session.jsonl"), JSON.stringify({
      type: "assistant",
      timestamp: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      cwd: "/Users/dev/myapp",
      sessionId: "sess-1",
      requestId: "req-1",
      message: { id: "msg-1", model: "claude-opus-4-8", usage: { input_tokens: 1_000_000, output_tokens: 100_000 } }
    }), "utf8");
  });
  afterEach(() => {
    delete process.env.AI_SPEND_CLAUDE_LOGS_DIR;
    delete process.env.AI_SPEND_CODEX_LOGS_DIR;
    delete process.env.AI_SPEND_GEMINI_LOGS_DIR;
    delete process.env.AI_SPEND_CLAUDE_HOME_DIR;
    delete process.env.AI_SPEND_CLAUDE_CONFIG;
    delete process.env.AI_SPEND_CODEX_AUTH;
    delete process.env.AIBILL_CACHE_DIR;
  });

  it("init → quickstart → watch → quickstart → report → apply: modes stay truthful, totals agree, artifacts stay local-flavored", async () => {
    const dir = await mkdtemp(join(tmpdir(), "seq-state-"));

    const initialized = await runCli(["init", "--path", dir]);
    expect(initialized.exitCode).toBe(0);
    expect(initialized.stdout).toContain("billing unresolved: ~$7.50 1d · ~$7.50 7d · ~$7.50 30d (API-equivalent; not billed spend)");
    expect(initialized.stdout).not.toContain("demo sample");

    const first = await runCli(["--path", dir, "--no-color"]);
    expect(first.stdout).toContain("LOCAL ESTIMATE");
    expect(first.stdout).not.toContain("DATA MODE:");
    expect(first.stdout).toContain("$7.50");

    // Watch must re-read fresh, persist the TRUE mode, and stay compact.
    const watch = await runCli(["watch", "--cycles", "1", "--path", dir, "--no-color"]);
    expect(watch.exitCode).toBe(0);
    expect(watch.stdout).toContain("$7.50");
    expect(watch.stdout).not.toContain("RECOMMEND");
    const spend = JSON.parse(await readFile(join(dir, ".ai-spend-agent", "spend.json"), "utf8"));
    // I1: local-log records must never be persisted as connected_provider.
    expect(spend.mode).toBe("local_logs");

    // I1+I2: the next quickstart must still be truthful and agree on totals.
    const second = await runCli(["--path", dir, "--no-color"]);
    expect(second.stdout).toContain("LOCAL ESTIMATE");
    expect(second.stdout).not.toContain("connected provider billing");
    expect(second.stdout).toContain("$7.50");

    // I3: report + apply route by TRUE mode — agency framing can never leak.
    await runCli(["report", "--path", dir]);
    const html = await readFile(join(dir, ".ai-spend-agent", "report.html"), "utf8");
    expect(html).toContain("AI Receipt");
    expect(html).not.toContain("unmapped-client");
    expect(html).not.toContain("Board-ready");

    const apply = await runCli(["apply", "--path", dir]);
    expect(apply.stdout).toContain("NO SCOPED CHANGE CANDIDATE");
    expect(apply.stdout).toContain("did not find one action candidate");
    expect(apply.stdout).toContain("Do not invent a token-cutting change");
    expect(apply.stdout).not.toContain("unmapped-client");
    expect(apply.stdout).not.toContain("Margin at risk");
  }, 15_000);

  it("poisoned state (local records stamped connected) is superseded, not served", async () => {
    const dir = await mkdtemp(join(tmpdir(), "seq-poison-"));
    // Simulate the exact historical bug: local-log records persisted as connected.
    const stateDir = join(dir, ".ai-spend-agent");
    await mkdir(stateDir, { recursive: true });
    const poisonRecord = {
      id: "poison-1",
      timestamp: "2026-06-01T00:00:00.000Z",
      source: { id: "local-agent-logs", name: "Local agent session logs", provider: "anthropic", confidence: "estimated", observedFrom: "test" },
      model: "claude-opus-4-8",
      inputTokens: 100,
      outputTokens: 10,
      amountUsd: 999,
      costConfidence: "estimated",
      agentId: "claude-code",
      providerCostType: "local_agent_logs",
      operation: "claude-code sessions"
    };
    await writeFile(join(stateDir, "spend.json"), JSON.stringify({
      mode: "connected_provider",
      records: [poisonRecord],
      summary: { totalUsd: 999 }
    }), "utf8");

    const result = await runCli(["--path", dir, "--no-color"]);
    expect(result.stdout).toContain("LOCAL ESTIMATE");
    expect(result.stdout).not.toContain("connected provider billing");
    expect(result.stdout).not.toContain("$999");

    const report = await runCli(["report", "--path", dir]);
    expect(report.exitCode).toBe(0);
    const html = await readFile(join(stateDir, "report.html"), "utf8");
    expect(html).toContain("AI Receipt");
    expect(html).not.toContain("unmapped-client");
  }, 15_000);

  it("legacy state without a mode is refreshed before apply artifacts are generated", async () => {
    const dir = await mkdtemp(join(tmpdir(), "seq-legacy-"));
    const stateDir = join(dir, ".ai-spend-agent");
    await mkdir(stateDir, { recursive: true });

    // Pre-0.5.3 spend state did not carry a data mode. This exact shape used
    // to make `apply` trust stale records and generate the agency artifact.
    await writeFile(join(stateDir, "spend.json"), JSON.stringify({
      records: [{
        id: "legacy-1",
        timestamp: "2026-06-01T00:00:00.000Z",
        source: {
          id: "legacy-cache",
          name: "Legacy cache",
          provider: "anthropic",
          confidence: "estimated",
          observedFrom: "test"
        },
        model: "claude-opus-4-8",
        inputTokens: 100,
        outputTokens: 10,
        amountUsd: 999,
        costConfidence: "estimated",
        operation: "legacy cache"
      }],
      summary: { totalUsd: 999 }
    }), "utf8");

    const apply = await runCli(["apply", "--path", dir]);
    expect(apply.exitCode).toBe(0);
    expect(apply.stdout).toContain("NO SCOPED CHANGE CANDIDATE");
    expect(apply.stdout).toContain("did not find one action candidate");
    expect(apply.stdout).toContain("Do not invent a token-cutting change");
    expect(apply.stdout).not.toContain("unmapped-client");
    expect(apply.stdout).not.toContain("Margin at risk");

    const refreshed = JSON.parse(await readFile(join(stateDir, "spend.json"), "utf8"));
    expect(refreshed.mode).toBe("local_logs");
    expect(refreshed.summary.totalUsd).toBe(7.5);
  }, 15_000);

  it("--group-by without a dimension errors with usage instead of dumping the full readout", async () => {
    const dir = await mkdtemp(join(tmpdir(), "seq-groupby-"));
    const result = await runCli(["--group-by", "--path", dir]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("source|model|client|project|agent|user|workspace|apiKey");
  });

  it("context → glance → quickstart leave no key, no pasted text and nothing deleted in the private store", async () => {
    const dir = await mkdtemp(join(tmpdir(), "seq-private-"));
    const store = await mkdtemp(join(tmpdir(), "seq-private-cache-"));
    process.env.AIBILL_CACHE_DIR = store;
    // A CLI keeps the store it started with, so this needs one of its own.
    vi.resetModules();
    const { runCli: run } = await import("./index.js");

    const key = `sk-ant-api03-${"MADEUPKEY0".repeat(8)}`;
    const address = "https://files.example/v1?key=MADEUPKEY1";
    const pasted = "Dear Ada, this is PASTEDTEXT.\nIt stays between us, and it is long. ".repeat(5);
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const lines = (entries: object[]) => entries.map((entry) => JSON.stringify(entry)).join("\n");
    const claudeDir = join(process.env.AI_SPEND_CLAUDE_LOGS_DIR!, "-Users-dev-myapp");
    for (const [session, command, file] of [
      ["clean", "/compact", "/Users/dev/myapp/notes.md"],
      ["key-as-command", key, "/Users/dev/myapp/notes.md"],
      ["text-as-command", pasted, "/Users/dev/myapp/notes.md"],
      ["key-in-file", "/compact", `/tmp/${key}.txt`],
      ["key-in-address", "/compact", address]
    ]) {
      const shared = { cwd: "/Users/dev/myapp", sessionId: session };
      await writeFile(join(claudeDir, `${session}.jsonl`), lines([
        {
          ...shared,
          type: "user",
          timestamp: at(30),
          message: { role: "user", content: `<command-name>${command}</command-name>` }
        },
        ...[1, 2].map((call) => ({
          ...shared,
          type: "assistant",
          timestamp: at(30 - call),
          requestId: `req-${session}-${call}`,
          message: {
            id: `msg-${session}-${call}`,
            model: "claude-opus-4-8",
            usage: { input_tokens: 1_000, output_tokens: 100 },
            content: [{ type: "tool_use", name: "Read", input: { file_path: file } }]
          }
        }))
      ]), "utf8");
    }
    const codexCall = (name: string, input: object) => ({
      type: "response_item",
      timestamp: at(20),
      payload: { type: "function_call", name, arguments: JSON.stringify(input) }
    });
    await writeFile(join(process.env.AI_SPEND_CODEX_LOGS_DIR!, "rollout-names.jsonl"), lines([
      { type: "session_meta", timestamp: at(21), payload: { id: "codex-1", cwd: "/Users/dev/myapp" } },
      { type: "turn_context", timestamp: at(21), payload: { model: "gpt-5.6-codex", turn_id: "turn-1" } },
      codexCall("read_file", { path: address }),
      codexCall("read_file", { path: `/tmp/${key}.txt` }),
      codexCall("Skill", { skill: key }),
      {
        type: "event_msg",
        timestamp: at(19),
        payload: {
          type: "token_count",
          info: { total_token_usage: { input_tokens: 1_000, output_tokens: 100, total_tokens: 1_100 } }
        }
      }
    ]), "utf8");

    const savedToolUse = async (): Promise<string[]> => (
      await readdir(join(store, "project-index-v2", "invocations"), { recursive: true })
    ).filter((name) => name.endsWith(".json"));
    const runAll = async (): Promise<string> => {
      let printed = "";
      for (const command of [["context", "--json"], ["glance"], ["--no-color"]]) {
        const result = await run([...command, "--path", dir]);
        expect(result.exitCode).toBe(0);
        printed += result.stdout;
      }
      return printed;
    };
    const everythingSaved = async (): Promise<string> => (await Promise.all(
      (await readdir(store, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => readFile(join(entry.parentPath, entry.name), "utf8"))
    )).join("\n");

    for (const round of ["first", "from the store"]) {
      const printed = await runAll();
      expect(printed, round).toContain("notes.md");
      expect(printed, round).not.toMatch(/MADEUPKEY|PASTEDTEXT/);
      const saved = await everythingSaved();
      expect(saved, round).toContain("notes.md");
      expect(saved, round).toContain('"agent":"codex"');
      expect(saved, round).not.toMatch(/MADEUPKEY|PASTEDTEXT/);
      // All but the two whose command isn't one; those are read again.
      expect(await savedToolUse(), round).toHaveLength(4);
    }

    for (const session of ["key-in-file", "key-in-address"]) {
      await rm(join(claudeDir, `${session}.jsonl`));
    }
    await runAll();
    expect(await savedToolUse()).toHaveLength(2);
  }, 30_000);

  it("empty bare → watch → report-card never introduces or persists sample data", async () => {
    process.env.AI_SPEND_CLAUDE_LOGS_DIR = await mkdtemp(join(tmpdir(), "seq-empty-claude-"));
    process.env.AI_SPEND_CODEX_LOGS_DIR = await mkdtemp(join(tmpdir(), "seq-empty-codex-"));
    process.env.AI_SPEND_GEMINI_LOGS_DIR = await mkdtemp(join(tmpdir(), "seq-empty-gemini-"));
    const dir = await mkdtemp(join(tmpdir(), "seq-empty-state-"));
    const receiptPath = join(dir, "receipt.svg");

    const bare = await runCli(["--path", dir, "--no-color"]);
    const watch = await runCli(["watch", "--cycles", "1", "--path", dir, "--no-color"]);
    const card = await runCli(["report-card", "--path", dir, "--out", receiptPath, "--no-color"]);

    expect(bare.exitCode).toBe(0);
    expect(bare.stdout).toContain("No sample data was substituted");
    expect(bare.stdout).not.toContain("$87.00");
    expect(watch.exitCode).toBe(1);
    expect(watch.stderr).toContain("no zero total or sample activity was recorded");
    expect(card.exitCode).toBe(1);
    expect(card.stderr).toContain("No receipt was written");
    const spend = JSON.parse(await readFile(join(dir, ".ai-spend-agent", "spend.json"), "utf8"));
    expect(spend).toMatchObject({ mode: "local_logs", records: [] });
    await expect(readFile(receiptPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
