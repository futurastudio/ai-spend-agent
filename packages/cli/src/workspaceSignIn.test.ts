import { generateKeyPairSync } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAgentBillingFacts, type ClaudeAuthStatusRunner, type LocalAgentCall } from "@agent-finops/core";
import { runCli } from "./index.js";
import {
  isWorkspaceAgentBillingFact, isWorkspaceAgentPlanFact, isWorkspaceSessionFact, prepareWorkspacePush, sendWorkspacePending, workspaceAgentBillingFactKey,
  workspaceCanonicalJson, workspaceFactKey, workspacePushCapabilities, workspaceStatus, WORKSPACE_ORIGIN,
  type WorkspaceDevice, type WorkspaceEnvelope, type WorkspaceSignIn, type WorkspaceState
} from "./workspaceConnect.js";

/**
 * The sign-in observation in `workspace push`: one word per coding agent, sent only once the Workspace announces it
 * takes the kind. Claude Code is asked through a stand-in for `claude auth status` that answers as Claude Code 2.1.287
 * was seen to, with dummy values; nothing here runs a real `claude` or reads a real sign-in.
 */
const ref = (char: string) => `oref_${char.repeat(43)}`;
const now = "2026-09-20T12:00:00.000Z";
const later = (days: number, from = now) => new Date(Date.parse(from) + days * 86400000).toISOString();
const BOTH = "agentPlanFacts=1;agentBillingFacts=1";
const answers = {
  subscription: { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email: "person@example.test", orgId: "org-fixture-0001", orgName: "Fixture Org" },
  none: { loggedIn: false, authMethod: "none", apiProvider: "firstParty" },
  environmentKey: { loggedIn: true, authMethod: "api_key", apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" },
  bedrock: { loggedIn: true, authMethod: "third_party", apiProvider: "bedrock" }
} as const;
const evidence = {
  inputTokens: "observed", outputTokens: "observed", cacheReadTokens: "observed",
  cacheWriteTokens: "not_separately_reported", thoughtTokens: "not_separately_reported", toolTokens: "not_separately_reported",
  calculatedTotalTokens: "calculated_partial", reportedTotalTokens: "not_reported"
} as const;
const call = (day: string, overrides: Partial<LocalAgentCall> = {}): LocalAgentCall => ({
  agent: "codex", sessionId: `private-session-${day}`, callId: `call-${day}`, model: "gpt-5",
  timestamp: `${day}T10:00:00.000Z`, startedAt: `${day}T10:00:00.000Z`, usageScope: "turn",
  workingDirectory: "/private/repo", project: "repo", usage: { inputTokens: 20, outputTokens: 5, cacheReadTokens: 3 },
  tokenComponentEvidence: evidence, ...overrides
});
const loaded = (calls: LocalAgentCall[]) => async () => ({ calls, records: [], diagnostics: [], sourceScans: [], filesParsed: 1, agentsDetected: ["codex" as const] });

type Runs = { claudePath: string; env: Record<string, string | undefined> }[];
/** Stands in for `claude auth status`: answers by which names the run's environment holds, over a standing sign-in. */
function claudeAs(standing: () => unknown, runs: Runs): ClaudeAuthStatusRunner {
  return async request => {
    runs.push(request);
    if (request.env.CLAUDE_CODE_USE_BEDROCK) return answers.bedrock;
    if (request.env.ANTHROPIC_API_KEY) return answers.environmentKey;
    return standing();
  };
}

/**
 * A paired machine in a throwaway home, with a stand-in `claude` on a path of its own and Codex signed in with a dummy
 * API key. `announced` writes the sign-in record a machine has once an ACCEPT said the Workspace takes the observation.
 */
async function pairedHome(options: { announced?: boolean; codexMode?: string | null } = {}) {
  const capabilities = { agentPlanFacts: true }, codexMode = options.codexMode === undefined ? "apikey" : options.codexMode;
  const home = await mkdtemp(join(tmpdir(), "aibill-sign-in-push-")), bin = join(home, "bin");
  const device: WorkspaceDevice = { origin: WORKSPACE_ORIGIN, grantId: ref("a"), keyId: ref("b"), grantRevision: "1", connectionEpoch: "1",
    sequence: "0", token: Buffer.alloc(32, 1).toString("base64url"), privateKeyPem: generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    collectionNotBefore: "2026-09-01T00:00:00.000Z", authorityStartsAt: "2026-09-01T00:00:00.000Z", expiresAt: "2027-09-01T00:00:00.000Z" };
  const state: WorkspaceState = { version: 1, device, facts: {}, pending: null, lastAcceptedAt: null, disconnect: null, capabilities };
  await mkdir(join(home, ".aibill"), { mode: 0o700 });
  const statePath = join(home, ".aibill", "workspace-device.json"), signInPath = join(home, ".aibill", "workspace-sign-in.json");
  await writeFile(statePath, workspaceCanonicalJson(state as never), { mode: 0o600 });
  if (options.announced) await writeFile(signInPath, workspaceCanonicalJson({ version: 1, deviceKeyId: device.keyId, announced: true }), { mode: 0o600 });
  await mkdir(bin);
  await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 3\n");
  await chmod(join(bin, "claude"), 0o755);
  if (codexMode !== null) {
    await mkdir(join(home, ".codex"));
    await writeFile(join(home, ".codex", "auth.json"), JSON.stringify({ auth_mode: codexMode, OPENAI_API_KEY: "dummy-not-a-key" }));
  }
  return { home, bin, device, statePath, signInPath, claudePath: join(bin, "claude") };
}
type Machine = Awaited<ReturnType<typeof pairedHome>>;
const readState = async (statePath: string) => JSON.parse(await readFile(statePath, "utf8")) as WorkspaceState;
/** The sign-in record as it sits on disk, or null when the machine has none. */
const readSignIn = async (machine: Machine) => readFile(machine.signInPath, "utf8").then(text => JSON.parse(text) as WorkspaceSignIn & { version: 1; deviceKeyId: string }, () => null);
const parse = (body: string) => JSON.parse(body) as WorkspaceEnvelope;
const accepting = (requests: string[], header: string | undefined, at: string) => async (_path: string, body: string) => {
  requests.push(body);
  const envelope = parse(body);
  return { status: 200, body: { state: "accepted", batchId: envelope.batchId, manifestHash: envelope.manifestHash, factCount: envelope.facts.length,
    introduced: envelope.facts.length, replaced: 0, unchanged: 0, acceptedAt: at }, headers: header === undefined ? {} : { "x-tilden-push-capabilities": header } };
};

/** One `workspace push` a person runs in a terminal and answers yes to. */
async function push(machine: Machine, calls: LocalAgentCall[], options: { standing?: unknown; names?: Record<string, string>; header?: string; at?: string; transport?: ReturnType<typeof accepting> } = {}) {
  const requests: string[] = [], messages: string[] = [], runs: Runs = [], at = options.at ?? now;
  const result = await runCli(["workspace", "push"], { homeDirectory: machine.home, interactive: true, workspaceNow: at, workspaceLoadCalls: loaded(calls),
    consentRead: async (message: string) => { messages.push(message); return "y"; },
    workspaceTransport: options.transport ?? accepting(requests, "header" in options ? options.header : BOTH, at),
    workspaceSignIn: { env: { PATH: `${machine.bin}:/usr/bin:/bin`, HOME: machine.home, ...options.names }, runClaudeAuthStatus: claudeAs(() => options.standing ?? answers.none, runs) } });
  return { result, requests, messages, runs, envelopes: requests.map(parse) };
}
const observation = (agent: "claude_code" | "codex", billing: string, at = now) => ({ kind: "agent_billing", agent, billing,
  source: agent === "codex" ? "codex_auth.auth_mode" : "claude_auth_status.authMethod", observedAt: at });
const KEY = { names: { ANTHROPIC_API_KEY: "dummy-not-a-key" } };

describe("workspace push carries how each coding agent is signed in, once the Workspace accepts it", () => {
  beforeEach(() => {
    delete process.env.AI_SPEND_CLAUDE_CONFIG;
    delete process.env.AI_SPEND_CODEX_AUTH;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reads nothing, runs nothing and sends nothing until an accepted push announces it, and leaves the private record as a CLI before this one wrote it", async () => {
    const machine = await pairedHome();
    const { result, envelopes, runs } = await push(machine, [call("2026-09-18")], { ...KEY, header: "agentPlanFacts=1" });
    expect(result.exitCode).toBe(0);
    expect(runs).toEqual([]);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]!.facts.every(isWorkspaceSessionFact)).toBe(true);
    const state = await readState(machine.statePath);
    expect(state.capabilities).toEqual({ agentPlanFacts: true });
    // Every key is one 0.9.19 knows, so a stale copy of that release still reads this record.
    const known = ["version", "device", "facts", "pending", "lastAcceptedAt", "disconnect", "capabilities", "agentPlansAccepted", "factNames", "codexKeptPlaces"];
    expect(Object.keys(state).filter(key => !known.includes(key))).toEqual([]);
    // And no sign-in record is written for a Workspace that never announced the kind.
    expect(await readSignIn(machine)).toBeNull();
    const status = await runCli(["workspace", "status"], { homeDirectory: machine.home, workspaceNow: now });
    expect(status.stdout).toContain("Sign-in observations: off until an accepted push announces them; no sign-in is read and none is sent");
  });

  it("the push whose ACCEPT first announces it sends the observation in the same command, alone and previewed, and never beside the session facts it has not been accepted with", async () => {
    const machine = await pairedHome();
    const { result, envelopes, messages, runs, requests } = await push(machine, [call("2026-09-18")], KEY);
    expect(result.exitCode).toBe(0);
    // The session facts went first and alone: the capability was not announced when that batch was built.
    expect(envelopes).toHaveLength(2);
    expect(envelopes[0]!.facts.every(isWorkspaceSessionFact)).toBe(true);
    expect(envelopes[1]!.facts).toEqual([observation("claude_code", "api_key"), observation("codex", "api_key")]);
    expect(envelopes[1]!.facts.map(fact => workspaceAgentBillingFactKey(fact as never, machine.device.keyId)))
      .toEqual([`agent_billing:${machine.device.keyId}:claude_code`, `agent_billing:${machine.device.keyId}:codex`]);
    // Two runs of `claude`: the standing one with no credential name, the terminal one with this terminal's own environment.
    expect(runs.map(run => [run.claudePath, Boolean(run.env.ANTHROPIC_API_KEY)])).toEqual([[machine.claudePath, false], [machine.claudePath, true]]);
    // Its own preview: the exact payload, what it is, and what it carries.
    expect(messages).toHaveLength(2);
    expect(messages[1]).toContain(requests[1]!);
    expect(messages[1]).toContain("Workspace accepted that batch. One more batch to review, with how this machine's coding agents are signed in:");
    expect(messages[1]).toContain("Exact outgoing sign-in observation facts (no session facts, prompts, paths, session IDs, or amounts):");
    expect(messages[1]).toContain("Sign-in observation included for claude_code (api_key), codex (api_key): five fields each (kind, agent, one of four words, where it was read, when), no key, token, account or email. Set AIBILL_NO_PLAN_TIER=1 to leave it out.");
    expect(result.stdout).toContain("Workspace accepted 1 local session facts");
    expect(result.stdout).toContain("Workspace accepted the sign-in observation for claude_code (api_key), codex (api_key). It says how this machine is signed in, not how any one session was paid.");
    // No dummy value, identity or path left the machine.
    for (const body of requests) for (const secret of ["dummy", "example.test", "org-fixture", "Fixture Org", machine.home, "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) expect(body).not.toContain(secret);

    // The pairing record gains no key: a CLI before this one (the copy a daily sync keeps) reads it as before.
    const state = await readState(machine.statePath);
    expect(state.capabilities).toEqual({ agentPlanFacts: true });
    expect(Object.keys(state).filter(key => !["version", "device", "facts", "pending", "lastAcceptedAt", "disconnect", "capabilities", "agentPlansAccepted", "factNames", "codexKeptPlaces"].includes(key))).toEqual([]);
    // The ledger of session facts holds session facts only.
    expect(Object.keys(state.facts)).toHaveLength(1);
    // Everything about the sign-in is in a private file of its own, bound to this pairing's device key.
    const record = await readSignIn(machine);
    expect(record).toEqual({ version: 1, deviceKeyId: machine.device.keyId, announced: true,
      accepted: { claude_code: { billing: "api_key", sentAt: now, words: ["api_key"] }, codex: { billing: "api_key", sentAt: now, words: ["api_key"] } },
      // What this terminal read stays on the machine for daily sync: the word, when, and where `claude` is.
      kept: { path: machine.claudePath, terminal: { state: "word", word: "api_key", at: now }, standing: "no_sign_in" },
      reports: [{ agent: "claude_code", billing: "api_key", at: now, standing: "no_sign_in", terminal: { reading: "api_key", at: now } }, { agent: "codex", billing: "api_key", at: now }] });
    expect((await stat(machine.signInPath)).mode & 0o777).toBe(0o600);
  });

  it("a word the Workspace has accepted from this machine rides beside the session facts from then on: one batch, the exact five fields, no session fact changed", async () => {
    const machine = await pairedHome();
    await push(machine, [call("2026-09-18")], KEY);
    const next = later(1);
    const { result, envelopes, messages } = await push(machine, [call("2026-09-18"), call("2026-09-19")], { ...KEY, at: next });
    expect(result.exitCode).toBe(0);
    expect(envelopes).toHaveLength(1);
    const sessions = envelopes[0]!.facts.filter(isWorkspaceSessionFact), observations = envelopes[0]!.facts.filter(isWorkspaceAgentBillingFact);
    expect(sessions.map(fact => fact.day)).toEqual(["2026-09-19"]);
    expect(observations).toEqual([observation("claude_code", "api_key", next), observation("codex", "api_key", next)]);
    expect(envelopes[0]!.facts.some(isWorkspaceAgentPlanFact)).toBe(false);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Exact outgoing local facts (no prompts, paths, session IDs, or amounts):");
    expect(messages[0]).toContain("Sign-in observation included for claude_code (api_key), codex (api_key)");
    expect(result.stdout).toContain("Workspace accepted 1 local session facts");
    expect(result.stdout).toContain("Workspace accepted the sign-in observation for claude_code (api_key), codex (api_key)");
    expect((await readSignIn(machine))?.accepted?.claude_code).toEqual({ billing: "api_key", sentAt: next, words: ["api_key"] });

    // The same calls from a machine the Workspace never announced the kind to: byte for byte the same session fact, under the same key, on no key reference.
    const control = await pairedHome();
    await push(control, [call("2026-09-18")], { header: "agentPlanFacts=1" });
    const plain = await push(control, [call("2026-09-18"), call("2026-09-19")], { header: "agentPlanFacts=1", at: next });
    const plainSessions = plain.envelopes[0]!.facts.filter(isWorkspaceSessionFact);
    expect(workspaceCanonicalJson(sessions as never)).toBe(workspaceCanonicalJson(plainSessions as never));
    expect(sessions.map(workspaceFactKey)).toEqual(plainSessions.map(workspaceFactKey));
    expect(sessions.every(fact => fact.apiKeyRef === null && fact.workspaceRef === null && !("kind" in fact))).toBe(true);
  });

  it("a word the Workspace has not accepted yet goes alone again, after the session facts, while the other agent's rides", async () => {
    const machine = await pairedHome();
    await push(machine, [call("2026-09-18")], KEY);
    // The person removes the export and signs Claude Code in with a subscription: a new word for this machine.
    const next = later(1);
    const { result, envelopes } = await push(machine, [call("2026-09-18"), call("2026-09-19")], { standing: answers.subscription, at: next });
    expect(result.exitCode).toBe(0);
    expect(envelopes).toHaveLength(2);
    expect(envelopes[0]!.facts.filter(isWorkspaceAgentBillingFact)).toEqual([observation("codex", "api_key", next)]);
    expect(envelopes[0]!.facts.filter(isWorkspaceSessionFact)).toHaveLength(1);
    expect(envelopes[1]!.facts).toEqual([observation("claude_code", "subscription", next)]);
    expect((await readSignIn(machine))?.accepted?.claude_code).toEqual({ billing: "subscription", sentAt: next, words: ["api_key", "subscription"] });
    // Back to the key a day later: that word was accepted before, so it rides.
    const back = await push(machine, [call("2026-09-18"), call("2026-09-19"), call("2026-09-20")], { ...KEY, at: later(2) });
    expect(back.envelopes).toHaveLength(1);
    expect(back.envelopes[0]!.facts.filter(isWorkspaceAgentBillingFact).map(fact => [fact.agent, fact.billing])).toEqual([["claude_code", "api_key"], ["codex", "api_key"]]);
  });

  it("with no session fact to send, a changed word goes alone at once, and an unchanged one only when it is due again", async () => {
    const machine = await pairedHome();
    await push(machine, [call("2026-09-18")], KEY);
    const same = await push(machine, [call("2026-09-18")], { ...KEY, at: later(1) });
    expect(same.requests).toEqual([]);
    expect(same.result.stdout).toContain("No changed eligible local session facts to push.");
    // Fourteen days on, still unchanged: not yet. A day later it is due.
    expect((await push(machine, [call("2026-09-18")], { ...KEY, at: later(14) })).requests).toEqual([]);
    const due = await push(machine, [call("2026-09-18")], { ...KEY, at: later(15) });
    expect(due.envelopes.map(envelope => envelope.facts)).toEqual([[observation("claude_code", "api_key", later(15)), observation("codex", "api_key", later(15))]]);
    // Bedrock in the terminal the next day: a new word, sent alone at once.
    const changed = await push(machine, [call("2026-09-18")], { names: { CLAUDE_CODE_USE_BEDROCK: "1" }, at: later(16) });
    expect(changed.envelopes.map(envelope => envelope.facts)).toEqual([[observation("claude_code", "cloud_or_gateway", later(16))]]);
    expect(changed.result.stdout).toContain("Workspace accepted the sign-in observation for claude_code (cloud_or_gateway)");
  });

  it("a refusal of an observation alone drops it, stops the reading until it is announced again, and never holds session facts back", async () => {
    const machine = await pairedHome({ announced: true });
    const requests: string[] = [];
    // A Workspace that announced the kind and whose database does not take it yet.
    const refusing = async (_path: string, body: string) => {
      requests.push(body);
      const envelope = parse(body);
      return envelope.facts.some(isWorkspaceAgentBillingFact) ? { status: 409, body: { state: "refused", reason: "invalid" } }
        : { status: 200, body: { state: "accepted", batchId: envelope.batchId, manifestHash: envelope.manifestHash, factCount: envelope.facts.length, introduced: envelope.facts.length, replaced: 0, unchanged: 0, acceptedAt: now },
          headers: { "x-tilden-push-capabilities": BOTH } };
    };
    const first = await push(machine, [call("2026-09-18")], { ...KEY, transport: refusing as never });
    // Never accepted, so the observation did not ride: the session fact landed, and the observation's own batch was refused and dropped.
    expect(first.result.exitCode).toBe(0);
    expect(requests.map(body => parse(body).facts.map(fact => "kind" in fact ? fact.kind : "session"))).toEqual([["session"], ["agent_billing", "agent_billing"]]);
    expect(first.result.stdout).toContain("Workspace accepted 1 local session facts");
    expect(first.result.stdout).toContain("Workspace did not accept the sign-in observation; it was dropped, not retained, and session pushes continue.");
    const state = await readState(machine.statePath);
    expect(state.pending).toBeNull();
    // The tier's announcement stands; the observation's is off until an ACCEPT says it again.
    expect(state.capabilities).toEqual({ agentPlanFacts: true });
    expect(await readSignIn(machine)).toMatchObject({ announced: false });
    expect((await readSignIn(machine))?.accepted).toBeUndefined();
    // The next push sends its session facts and asks Claude Code nothing.
    const second = await push(machine, [call("2026-09-18"), call("2026-09-19")], { ...KEY, at: later(1), header: "agentPlanFacts=1" });
    expect(second.result.exitCode).toBe(0);
    expect(second.runs).toEqual([]);
    expect(second.envelopes).toHaveLength(1);
    expect(second.envelopes[0]!.facts.every(isWorkspaceSessionFact)).toBe(true);
  });

  it("the tier's opt-out keeps the observation out too: nothing is read or run", async () => {
    vi.stubEnv("AIBILL_NO_PLAN_TIER", "1");
    const machine = await pairedHome({ announced: true });
    const { result, envelopes, runs } = await push(machine, [call("2026-09-18")], KEY);
    expect(result.exitCode).toBe(0);
    expect(runs).toEqual([]);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]!.facts.every(isWorkspaceSessionFact)).toBe(true);
    expect(await readSignIn(machine)).toEqual({ version: 1, deviceKeyId: machine.device.keyId, announced: true });
  });

  it("a sign-in record that is not private, not this shape, or another pairing's is read as empty, never as an error", async () => {
    for (const [content, mode] of [["{not json", 0o600], [workspaceCanonicalJson({ version: 1, deviceKeyId: ref("z"), announced: true }), 0o600],
      [workspaceCanonicalJson({ version: 1, deviceKeyId: ref("b"), announced: true, extra: 1 }), 0o600], [workspaceCanonicalJson({ version: 1, deviceKeyId: ref("b"), announced: true }), 0o644]] as const) {
      const machine = await pairedHome();
      await writeFile(machine.signInPath, content, { mode });
      await chmod(machine.signInPath, mode);
      const { result, runs, envelopes } = await push(machine, [call("2026-09-18")], { ...KEY, header: "agentPlanFacts=1" });
      expect(result.exitCode, content).toBe(0);
      expect(runs).toEqual([]);
      expect(envelopes[0]!.facts.every(isWorkspaceSessionFact)).toBe(true);
    }
  });
});

describe("what `workspace status` says about the sign-in", () => {
  beforeEach(() => { delete process.env.AI_SPEND_CLAUDE_CONFIG; delete process.env.AI_SPEND_CODEX_AUTH; });

  it("says what each part read as and what Workspace last accepted, from the private record alone", async () => {
    const machine = await pairedHome();
    const { runs } = await push(machine, [call("2026-09-18")], KEY);
    const before = runs.length;
    const status = await runCli(["workspace", "status"], { homeDirectory: machine.home, workspaceNow: later(1),
      workspaceSignIn: { env: { PATH: `${machine.bin}:/usr/bin:/bin`, HOME: machine.home }, runClaudeAuthStatus: claudeAs(() => answers.none, runs) } });
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Sign-in observations: announced by this Workspace; one word per coding agent (subscription, api_key, cloud_or_gateway or not_known)");
    expect(status.stdout).toContain(`Sign-in last read for claude_code: api_key at ${now} (with no terminal: no sign-in; in a terminal: api_key, read ${now})`);
    expect(status.stdout).toContain(`Sign-in last read for codex: api_key at ${now}`);
    expect(status.stdout).toContain(`Sign-in last accepted by Workspace for claude_code: api_key at ${now}`);
    // Status asks Claude Code nothing.
    expect(runs).toHaveLength(before);
    expect(status.stdout).not.toContain(machine.claudePath);
  });

  it("says why a part is not known: a machine where a terminal and the desktop app get different sign-ins", async () => {
    const machine = await pairedHome({ announced: true, codexMode: null });
    const mixed = await push(machine, [call("2026-09-18")], { ...KEY, standing: answers.subscription });
    const why = "Sign-in for claude_code is not known: a terminal gets one sign-in and a session started without one (the desktop app, daily sync) gets another, so no one word is true of this machine.";
    // The word is sent as not known, and the push says why in the preview and after.
    expect(mixed.envelopes.at(-1)!.facts).toEqual([observation("claude_code", "not_known")]);
    expect(mixed.messages.at(-1)).toContain(why);
    expect(mixed.result.stdout).toContain(why);
    const status = await runCli(["workspace", "status"], { homeDirectory: machine.home, workspaceNow: now });
    expect(status.stdout).toContain(`Sign-in last read for claude_code: not known at ${now} (with no terminal: subscription; in a terminal: api_key, read ${now}). ${why}`);
  });

  it("says when what a terminal gets is too old for daily sync to reuse, and how to read it again", async () => {
    const machine = await pairedHome();
    await push(machine, [call("2026-09-18")], KEY);
    const fresh = await runCli(["workspace", "status"], { homeDirectory: machine.home, workspaceNow: later(30) });
    expect(fresh.stdout).not.toContain("days ago");
    const stale = await runCli(["workspace", "status"], { homeDirectory: machine.home, workspaceNow: later(31) });
    expect(stale.stdout).toContain("What a terminal gets for claude_code was read 31 days ago, past the 30 days daily sync reuses it for, so the next push reads it as not known. Run npx aibill@latest workspace push in a terminal to read it again.");
  });
});

describe("daily sync has no terminal", () => {
  beforeEach(() => { delete process.env.AI_SPEND_CLAUDE_CONFIG; delete process.env.AI_SPEND_CODEX_AUTH; });
  /** What a scheduled run does at this layer: the same push, with a reader that has no terminal and a background job's path and environment. */
  const scheduledPush = async (machine: Machine, calls: LocalAgentCall[], at: string, standing: unknown, runs: Runs) => {
    const prepared = await prepareWorkspacePush({ home: machine.home, calls, generatedAt: at, confirm: async () => true,
      readAgentBillingFacts: kept => readAgentBillingFacts({ now: at, home: machine.home, env: { PATH: "/usr/bin:/bin", HOME: machine.home }, terminal: false, kept, runClaudeAuthStatus: claudeAs(() => standing, runs) }) });
    const requests: string[] = [];
    const sent = prepared.state === "prepared" ? await sendWorkspacePending({ home: machine.home, transport: accepting(requests, BOTH, at) as never, firstSend: true }) : null;
    return { prepared, sent, envelopes: requests.map(parse) };
  };

  it("takes the standing reading with the `claude` a terminal found, reuses what that terminal read, and sends the same word a terminal push would", async () => {
    const machine = await pairedHome();
    await push(machine, [call("2026-09-18")], KEY);
    const runs: Runs = [], at = later(1);
    const { sent, envelopes } = await scheduledPush(machine, [call("2026-09-18"), call("2026-09-19")], at, answers.none, runs);
    expect(sent?.state).toBe("accepted");
    // One run, of the kept file, with no credential name: the key a terminal exports is not in a background job's environment.
    expect(runs.map(run => [run.claudePath, Object.keys(run.env).filter(name => name.startsWith("ANTHROPIC_"))])).toEqual([[machine.claudePath, []]]);
    expect(envelopes[0]!.facts.filter(isWorkspaceAgentBillingFact)).toEqual([observation("claude_code", "api_key", at), observation("codex", "api_key", at)]);
    // The terminal reading is still the terminal's, with the terminal's time.
    expect((await readSignIn(machine))?.kept).toEqual({ path: machine.claudePath, terminal: { state: "word", word: "api_key", at: now }, standing: "no_sign_in" });
  });

  it("past 30 days it sends not known for Claude Code, alone, and status says how to refresh it", async () => {
    const machine = await pairedHome();
    await push(machine, [call("2026-09-18")], KEY);
    const runs: Runs = [], at = later(31);
    const { envelopes, prepared } = await scheduledPush(machine, [call("2026-09-18")], at, answers.none, runs);
    expect(prepared.coverage?.agentBillingReports?.[0]).toMatchObject({ agent: "claude_code", billing: "not_known", why: "terminal_stale" });
    // `not_known` was never accepted from this machine, so it goes alone; Codex's word is due again too (past 14 days).
    expect(envelopes.map(envelope => envelope.facts)).toEqual([[observation("claude_code", "not_known", at), observation("codex", "api_key", at)]]);
    const status = await workspaceStatus(machine.home);
    expect(status.state === "connected" && status.signIn.reports?.[0]).toMatchObject({ billing: "not_known", why: "terminal_stale" });
    const words = await runCli(["workspace", "status"], { homeDirectory: machine.home, workspaceNow: at });
    expect(words.stdout).toContain("Sign-in for claude_code is not known: what a terminal gets was last read more than 30 days ago. Run npx aibill@latest workspace push in a terminal to read it again.");
  });
});

describe("what an ACCEPT announces", () => {
  it("reads each capability as its own pair, skips pairs it does not know, and writes the new one only when it is on", () => {
    const of = (value: string | string[] | undefined) => workspacePushCapabilities(value === undefined ? {} : { "x-tilden-push-capabilities": value });
    expect(of("agentPlanFacts=1")).toEqual({ agentPlanFacts: true });
    expect(of(BOTH)).toEqual({ agentPlanFacts: true, agentBillingFacts: true });
    expect(of("agentPlanFacts=0;agentBillingFacts=1")).toEqual({ agentPlanFacts: false, agentBillingFacts: true });
    expect(of("agentPlanFacts=1;agentBillingFacts=0")).toEqual({ agentPlanFacts: true });
    // A later capability sits beside these and changes neither.
    expect(of("agentPlanFacts=1;branchRefs=1;agentBillingFacts=1")).toEqual({ agentPlanFacts: true, agentBillingFacts: true });
    expect(of("agentPlanFacts=1, agentBillingFacts=1")).toEqual({ agentPlanFacts: true, agentBillingFacts: true });
    for (const none of [undefined, "", "agentBillingFacts", "agentBillingFacts=true", "agentBillingFacts=1=1", "x".repeat(300)]) expect(of(none)).toEqual({ agentPlanFacts: false });
  });
});

describe("the daily sync's standing consent names it", () => {
  it("asks about the sign-in observation in words before anything is installed", async () => {
    const machine = await pairedHome();
    const state = await readState(machine.statePath);
    await writeFile(machine.statePath, workspaceCanonicalJson({ ...state, lastAcceptedAt: now } as never), { mode: 0o600 });
    const asked: string[] = [];
    const declined = await runCli(["workspace", "push", "--schedule", "daily"], { homeDirectory: machine.home, interactive: true, workspaceNow: now,
      consentRead: async (message: string) => { asked.push(message); return "n"; }, workspaceLoadCalls: loaded([]),
      workspaceScheduleOptions: { platform: "linux", command: async (_command, args) => ({ code: 0, stdout: args[0] === "-l" ? "" : "" }) } });
    expect(declined.stdout).toContain("Daily sync unchanged");
    expect(asked[0]).toContain("So is how each coding agent is signed in, once Workspace announces support: one word per agent (subscription, api_key, cloud_or_gateway or not_known).");
    expect(asked[0]).toContain("no key, token, account or email is read into it or sent");
  });
});


describe("unreadable sign-in file reports not_known end to end", () => {
  it("reports codex as not_known (codex_auth_unreadable) in push and status when ~/.codex/auth.json is corrupt", async () => {
    const machine = await pairedHome({ announced: true, codexMode: null });
    await mkdir(join(machine.home, ".codex"), { recursive: true });
    await writeFile(join(machine.home, ".codex", "auth.json"), '{"auth_mode":"apikey","OPENAI_API_KEY":"sk-corrupt-secret"');
    const { result, envelopes } = await push(machine, [call("2026-09-18")], KEY);
    expect(result.exitCode).toBe(0);
    // The follow-up sign-in batch carries codex as not_known instead of dropping it.
    expect(envelopes.flatMap(envelope => envelope.facts)).toContainEqual(observation("codex", "not_known", now));
    expect(result.stdout).toContain("Sign-in for codex is not known: Codex's sign-in file exists but could not be read or parsed.");
    expect(result.stdout).not.toContain("sk-corrupt-secret");
    const status = await runCli(["workspace", "status"], { homeDirectory: machine.home, workspaceNow: now });
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Sign-in for codex is not known: Codex's sign-in file exists but could not be read or parsed.");
  });
});
