import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENT_BILLING_SOURCES, AGENT_BILLING_VALUES, CLAUDE_TERMINAL_READING_MAX_AGE_DAYS, claudeMachineBilling, claudeSignInReadingOf, findClaudeOnPath,
  readAgentBillingFacts, runClaudeAuthStatus, standingClaudeEnvironment, withUserName,
  type ClaudeAuthStatusRunner, type ClaudeCredentialNames, type KeptClaudeSignIn
} from "./agentBilling.js";

/**
 * Every answer below has the shape Claude Code 2.1.287 gave on a real machine, probed with dummy values in empty
 * config folders. The identity fields a signed-in answer carries are here as obvious stand-ins, so a test can show
 * none of them leaves the reader.
 */
const NONE: ClaudeCredentialNames = { baseUrl: false, authToken: false, oauthToken: false };
const answers = {
  subscription: { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email: "person@example.test",
    orgId: "org-fixture-0001", orgName: "Fixture Org", configDirectory: "/fixture/user-dir/.claude", projectsDirectory: "/fixture/user-dir/.claude/projects", analyticsDisabled: false },
  none: { loggedIn: false, authMethod: "none", apiProvider: "firstParty", configDirectory: "/fixture/user-dir/.claude", projectsDirectory: "/fixture/user-dir/.claude/projects", analyticsDisabled: false },
  environmentKey: { loggedIn: true, authMethod: "api_key", apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty", analyticsDisabled: false },
  helper: { loggedIn: true, authMethod: "api_key_helper", apiKeySource: "apiKeyHelper", apiProvider: "firstParty", analyticsDisabled: false },
  token: { loggedIn: true, authMethod: "oauth_token", apiProvider: "firstParty", analyticsDisabled: false },
  bedrock: { loggedIn: true, authMethod: "third_party", apiProvider: "bedrock", analyticsDisabled: true },
  vertex: { loggedIn: true, authMethod: "third_party", apiProvider: "vertex", analyticsDisabled: true },
  foundry: { loggedIn: true, authMethod: "third_party", apiProvider: "foundry", analyticsDisabled: true }
} as const;
const now = "2026-11-15T12:00:00.000Z";
const daysBefore = (days: number) => new Date(Date.parse(now) - days * 86400000).toISOString();

describe("one `claude auth status` answer gives one word", () => {
  const word = (value: string) => ({ state: "word", word: value });
  it("a subscription sign-in is a subscription, and a base URL alone does not replace it", () => {
    expect(claudeSignInReadingOf(answers.subscription, NONE)).toEqual(word("subscription"));
    expect(claudeSignInReadingOf(answers.subscription, { ...NONE, baseUrl: true })).toEqual(word("subscription"));
  });
  it("a key in the environment or a settings file, or a helper, is an API key on Anthropic's own API with no base URL set", () => {
    for (const answer of [answers.environmentKey, answers.helper]) {
      expect(claudeSignInReadingOf(answer, NONE)).toEqual(word("api_key"));
      // The same answer behind a gateway: status does not show the gateway, the name does.
      expect(claudeSignInReadingOf(answer, { ...NONE, baseUrl: true })).toEqual(word("cloud_or_gateway"));
      // A key on another provider's API is an answer nobody has seen: no word.
      expect(claudeSignInReadingOf({ ...answer, apiProvider: "bedrock" }, NONE)).toEqual({ state: "not_recognized" });
    }
  });
  it("`oauth_token` is two things, and the names say which: a gateway's bearer token, or a subscription's long-lived token", () => {
    expect(claudeSignInReadingOf(answers.token, { ...NONE, authToken: true })).toEqual(word("cloud_or_gateway"));
    expect(claudeSignInReadingOf(answers.token, { ...NONE, authToken: true, oauthToken: true })).toEqual(word("cloud_or_gateway"));
    expect(claudeSignInReadingOf(answers.token, { ...NONE, oauthToken: true })).toEqual(word("subscription"));
    expect(claudeSignInReadingOf(answers.token, NONE)).toEqual({ state: "not_recognized" });
  });
  it("Bedrock, Vertex and Foundry are a cloud provider", () => {
    for (const answer of [answers.bedrock, answers.vertex, answers.foundry]) expect(claudeSignInReadingOf(answer, NONE)).toEqual(word("cloud_or_gateway"));
  });
  it("no sign-in is said as such, and anything unseen gives no word", () => {
    expect(claudeSignInReadingOf(answers.none, NONE)).toEqual({ state: "no_sign_in" });
    // A sign-in that answers `claude.ai` with no subscription type (a Console sign-in may: not sampled) is not called a subscription.
    const { subscriptionType: _dropped, ...withoutType } = answers.subscription;
    expect(claudeSignInReadingOf(withoutType, NONE)).toEqual({ state: "not_recognized" });
    for (const unseen of [{ authMethod: "sso" }, { authMethod: 7 }, {}, { authMethod: "API_KEY" }]) expect(claudeSignInReadingOf(unseen, NONE)).toEqual({ state: "not_recognized" });
    for (const nothing of [undefined, null, "claude.ai", 1, []]) expect(claudeSignInReadingOf(nothing, NONE)).toEqual({ state: "no_answer" });
  });
});

describe("two readings give the machine's word", () => {
  const kept = (reading: string, at = now) => reading === "no_sign_in" || reading === "not_recognized" ? { state: reading, at } as const : { state: "word", word: reading, at } as never;
  const standing = (reading: string) => ["no_sign_in", "not_recognized", "no_answer", "claude_not_found"].includes(reading) ? { state: reading } as never : { state: "word", word: reading } as never;
  it("the same word from both is that word", () => {
    for (const value of ["subscription", "api_key", "cloud_or_gateway"]) expect(claudeMachineBilling(standing(value), kept(value), now)).toEqual({ billing: value });
  });
  it("no standing sign-in and a terminal word is that word: nothing else on the machine can pay", () => {
    for (const value of ["subscription", "api_key", "cloud_or_gateway"]) expect(claudeMachineBilling(standing("no_sign_in"), kept(value), now)).toEqual({ billing: value });
    expect(claudeMachineBilling(standing("no_sign_in"), kept("no_sign_in"), now)).toEqual({ billing: "not_known", why: "no_sign_in" });
  });
  it("daily sync believes `no sign-in` only where the terminal that read the word found none either", () => {
    expect(claudeMachineBilling(standing("no_sign_in"), kept("api_key"), now, { standingThen: "no_sign_in" })).toEqual({ billing: "api_key" });
    for (const then of ["subscription", "api_key", "cloud_or_gateway", undefined] as const)
      expect(claudeMachineBilling(standing("no_sign_in"), kept("api_key"), now, { standingThen: then })).toEqual({ billing: "not_known", why: "standing_lost" });
    // Where its own standing reading gives a word, what the terminal's push found then does not matter.
    expect(claudeMachineBilling(standing("subscription"), kept("subscription"), now, { standingThen: "no_sign_in" })).toEqual({ billing: "subscription" });
    expect(claudeMachineBilling(standing("subscription"), kept("api_key"), now, { standingThen: "subscription" })).toEqual({ billing: "not_known", why: "mixed" });
  });
  it("two different answers are a mixed machine, never one of them", () => {
    expect(claudeMachineBilling(standing("subscription"), kept("api_key"), now)).toEqual({ billing: "not_known", why: "mixed" });
    expect(claudeMachineBilling(standing("api_key"), kept("cloud_or_gateway"), now)).toEqual({ billing: "not_known", why: "mixed" });
    expect(claudeMachineBilling(standing("subscription"), kept("no_sign_in"), now)).toEqual({ billing: "not_known", why: "mixed" });
  });
  it("a standing reading that could not be taken is not known, whatever a terminal once read", () => {
    for (const why of ["claude_not_found", "no_answer", "not_recognized"]) expect(claudeMachineBilling(standing(why), kept("api_key"), now)).toEqual({ billing: "not_known", why });
  });
  it("a terminal reading is reused for 30 days and not a day more, and one never taken says so", () => {
    expect(CLAUDE_TERMINAL_READING_MAX_AGE_DAYS).toBe(30);
    expect(claudeMachineBilling(standing("no_sign_in"), kept("api_key", daysBefore(30)), now)).toEqual({ billing: "api_key" });
    expect(claudeMachineBilling(standing("no_sign_in"), kept("api_key", new Date(Date.parse(daysBefore(30)) - 1).toISOString()), now)).toEqual({ billing: "not_known", why: "terminal_stale" });
    expect(claudeMachineBilling(standing("subscription"), kept("subscription", daysBefore(45)), now)).toEqual({ billing: "not_known", why: "terminal_stale" });
    expect(claudeMachineBilling(standing("subscription"), undefined, now)).toEqual({ billing: "not_known", why: "terminal_never_read" });
    expect(claudeMachineBilling(standing("subscription"), kept("not_recognized"), now)).toEqual({ billing: "not_known", why: "not_recognized" });
  });
});

describe("the user's name", () => {
  it("is filled in where a job's environment lacks it, and left alone where it is there", () => {
    const filled = withUserName({ PATH: "/usr/bin", HOME: "/fixture/user-dir" });
    expect(filled.USER && filled.LOGNAME && filled.USER === filled.LOGNAME).toBeTruthy();
    expect(Object.keys(filled).sort()).toEqual(["HOME", "LOGNAME", "PATH", "USER"]);
    const given = { PATH: "/usr/bin", USER: "someone", LOGNAME: "someone" };
    expect(withUserName(given)).toBe(given);
    expect(withUserName({ USER: "someone" })).toMatchObject({ USER: "someone" });
  });
});

describe("the standing environment", () => {
  it("drops every name that picks or changes how Claude Code authenticates, and the config folder, and keeps the rest", () => {
    const env = { PATH: "/usr/bin", HOME: "/fixture/user-dir", ANTHROPIC_API_KEY: "dummy-not-a-key", ANTHROPIC_AUTH_TOKEN: "dummy", ANTHROPIC_BASE_URL: "https://gateway.invalid",
      CLAUDE_CODE_OAUTH_TOKEN: "dummy", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1", ANTHROPIC_PROFILE: "work", CLAUDECODE: "1",
      CLAUDE_CONFIG_DIR: "/fixture/other", AWS_REGION: "us-east-1", LANG: "en_US.UTF-8" };
    expect(standingClaudeEnvironment(env)).toEqual({ PATH: "/usr/bin", HOME: "/fixture/user-dir", AWS_REGION: "us-east-1", LANG: "en_US.UTF-8" });
  });
});

/** A machine in a throwaway folder: a home, and a folder on the path that may hold a stand-in `claude`. */
async function machine(options: { claude?: boolean; claudeConfig?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "aibill-sign-in-")), home = join(root, "home"), bin = join(root, "bin with a space; and $(a) dollar");
  await mkdir(join(home, ".claude"), { recursive: true });
  await mkdir(bin, { recursive: true });
  if (options.claude !== false) {
    // Never executed in the injected-runner tests: it only has to be a file this user may run.
    await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 3\n");
    await chmod(join(bin, "claude"), 0o755);
  }
  if (options.claudeConfig) await writeFile(join(home, ".claude.json"), JSON.stringify({ numStartups: 3 }));
  return { home, bin, claudePath: join(bin, "claude"), env: (extra: Record<string, string> = {}) => ({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, ...extra }) };
}
/** Stands in for `claude auth status` as Claude Code was seen to answer: by which names the run's environment holds, over a standing sign-in. */
function claudeAs(standing: unknown, calls: { claudePath: string; env: Record<string, string | undefined> }[] = []): ClaudeAuthStatusRunner {
  return async request => {
    calls.push(request);
    const has = (name: string) => Boolean(request.env[name]);
    if (has("CLAUDE_CODE_USE_BEDROCK")) return answers.bedrock;
    if (has("ANTHROPIC_AUTH_TOKEN")) return answers.token;
    if (has("ANTHROPIC_API_KEY")) return answers.environmentKey;
    if (has("CLAUDE_CODE_OAUTH_TOKEN")) return answers.token;
    return standing;
  };
}
const claudeFact = (billing: string) => ({ kind: "agent_billing", agent: "claude_code", billing, source: "claude_auth_status.authMethod", observedAt: now });

describe("reading Claude Code's sign-in, each route with dummy values", () => {
  const routes: Array<{ name: string; standing: unknown; env?: Record<string, string>; settings?: Record<string, unknown>; billing: string; why?: string }> = [
    { name: "a subscription sign-in and nothing else", standing: answers.subscription, billing: "subscription" },
    { name: "a subscription sign-in behind a base URL alone", standing: answers.subscription, env: { ANTHROPIC_BASE_URL: "https://gateway.invalid" }, billing: "subscription" },
    { name: "a key exported in the terminal, with no sign-in", standing: answers.none, env: { ANTHROPIC_API_KEY: "dummy-not-a-key" }, billing: "api_key" },
    { name: "a key exported in the terminal beside a subscription sign-in", standing: answers.subscription, env: { ANTHROPIC_API_KEY: "dummy-not-a-key" }, billing: "not_known", why: "mixed" },
    { name: "a key behind a gateway", standing: answers.none, env: { ANTHROPIC_API_KEY: "dummy-not-a-key", ANTHROPIC_BASE_URL: "https://gateway.invalid" }, billing: "cloud_or_gateway" },
    { name: "a gateway's bearer token", standing: answers.none, env: { ANTHROPIC_AUTH_TOKEN: "dummy-not-a-token" }, billing: "cloud_or_gateway" },
    { name: "a subscription's long-lived token", standing: answers.none, env: { CLAUDE_CODE_OAUTH_TOKEN: "dummy-not-a-token" }, billing: "subscription" },
    { name: "Bedrock", standing: answers.none, env: { CLAUDE_CODE_USE_BEDROCK: "1" }, billing: "cloud_or_gateway" },
    { name: "a key named in the settings file", standing: answers.environmentKey, settings: { env: { ANTHROPIC_API_KEY: "dummy-not-a-key" } }, billing: "api_key" },
    { name: "a helper", standing: answers.helper, settings: { apiKeyHelper: "/fixture/never-run" }, billing: "api_key" },
    { name: "a settings file that names a key and a gateway", standing: answers.environmentKey, settings: { env: { ANTHROPIC_API_KEY: "dummy-not-a-key", ANTHROPIC_BASE_URL: "https://gateway.invalid" } }, billing: "cloud_or_gateway" },
    { name: "a settings file that names a bearer token", standing: answers.token, settings: { env: { ANTHROPIC_AUTH_TOKEN: "dummy-not-a-token" } }, billing: "cloud_or_gateway" },
    { name: "a settings file that names the subscription token", standing: answers.token, settings: { env: { CLAUDE_CODE_OAUTH_TOKEN: "dummy-not-a-token" } }, billing: "subscription" },
    { name: "Bedrock for every session", standing: answers.bedrock, billing: "cloud_or_gateway" },
    { name: "no sign-in at all", standing: answers.none, billing: "not_known", why: "no_sign_in" },
    { name: "an answer nobody has seen", standing: { authMethod: "claude.ai", apiProvider: "firstParty", loggedIn: true }, billing: "not_known", why: "not_recognized" },
    { name: "no answer", standing: undefined, billing: "not_known", why: "no_answer" }
  ];
  for (const route of routes) it(`${route.name}: ${route.billing}${route.why ? ` (${route.why})` : ""}`, async () => {
    const m = await machine();
    if (route.settings) await writeFile(join(m.home, ".claude", "settings.json"), JSON.stringify(route.settings));
    const calls: { claudePath: string; env: Record<string, string | undefined> }[] = [];
    const read = await readAgentBillingFacts({ now, home: m.home, env: m.env(route.env), terminal: true, runClaudeAuthStatus: claudeAs(route.standing, calls) });
    expect(read.facts).toEqual([claudeFact(route.billing)]);
    expect(read.reports[0]).toMatchObject({ agent: "claude_code", billing: route.billing, at: now, ...(route.why ? { why: route.why } : {}) });
    expect("why" in read.reports[0]!).toBe(Boolean(route.why));
    // Two runs of the one file this terminal's path holds, never a shell: the first with every credential name gone, the second with the terminal's own environment.
    expect(calls.map(call => call.claudePath)).toEqual([m.claudePath, m.claudePath]);
    expect(Object.keys(calls[0]!.env).filter(name => /^(ANTHROPIC_|CLAUDE_CODE_)/.test(name))).toEqual([]);
    expect(calls[1]!.env).toMatchObject(m.env(route.env));
    // Both runs carry the user's name, which Claude Code needs to find its stored sign-in; nothing else is added.
    for (const call of calls) expect(call.env.USER && call.env.LOGNAME).toBeTruthy();
    expect(Object.keys(calls[1]!.env).sort()).toEqual([...new Set([...Object.keys(m.env(route.env)), "USER", "LOGNAME"])].sort());
    // What a person's terminal found is kept for daily sync: where `claude` is, and what that terminal gave.
    expect(read.kept?.path).toBe(m.claudePath);
    // Nothing but words and instants comes back: no value of any name, no identity, no path but the one kept locally.
    const out = JSON.stringify({ facts: read.facts, reports: read.reports, terminal: read.kept?.terminal });
    for (const secret of ["dummy", "gateway.invalid", "example.test", "org-fixture", "Fixture Org", "/fixture", m.home]) expect(out).not.toContain(secret);
    expect(Object.keys(read.facts[0]!).sort()).toEqual(["agent", "billing", "kind", "observedAt", "source"]);
  });
});

describe("daily sync has no terminal: it takes the standing reading and reuses what a terminal kept", () => {
  it("runs `claude` once, from the kept path, with no credential name, and forms the word with the kept terminal reading", async () => {
    const m = await machine();
    const kept: KeptClaudeSignIn = { path: m.claudePath, terminal: { state: "word", word: "api_key", at: daysBefore(3) }, standing: "no_sign_in" };
    const calls: { claudePath: string; env: Record<string, string | undefined> }[] = [];
    // A background job's path does not hold `claude`, and an exported key is not in its environment.
    const read = await readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: false, kept, runClaudeAuthStatus: claudeAs(answers.none, calls) });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.claudePath).toBe(m.claudePath);
    expect(read.facts).toEqual([claudeFact("api_key")]);
    expect(calls[0]!.env.USER).toBeTruthy();
    expect(read.reports[0]).toEqual({ agent: "claude_code", billing: "api_key", at: now, standing: "no_sign_in", terminal: { reading: "api_key", at: daysBefore(3) } });
    // It keeps what the terminal kept, unchanged: it has nothing newer to say about a terminal.
    expect(read.kept).toEqual(kept);
  });
  it("a standing sign-in that now disagrees with the kept terminal reading is not known at once", async () => {
    const m = await machine();
    const kept: KeptClaudeSignIn = { path: m.claudePath, terminal: { state: "word", word: "api_key", at: daysBefore(3) } };
    const read = await readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: false, kept, runClaudeAuthStatus: claudeAs(answers.subscription) });
    expect(read.facts).toEqual([claudeFact("not_known")]);
    expect(read.reports[0]).toMatchObject({ why: "mixed", standing: "subscription" });
  });
  it("finding no sign-in where a terminal last found one is not known: the terminal's word is never said of the whole machine on that", async () => {
    const m = await machine();
    // The terminal's push found a subscription both ways. A run with no terminal now finds nothing signed in.
    const kept: KeptClaudeSignIn = { path: m.claudePath, terminal: { state: "word", word: "subscription", at: daysBefore(2) }, standing: "subscription" };
    const lost = await readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: false, kept, runClaudeAuthStatus: claudeAs(answers.none) });
    expect(lost.facts).toEqual([claudeFact("not_known")]);
    expect(lost.reports[0]).toMatchObject({ why: "standing_lost", standing: "no_sign_in" });
    // A record kept before this check existed has no standing reading to hold against: the same answer.
    const { standing: _dropped, ...older } = kept;
    expect((await readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: false, kept: older, runClaudeAuthStatus: claudeAs(answers.none) })).reports[0])
      .toMatchObject({ billing: "not_known", why: "standing_lost" });
    // It keeps what the terminal found, so a later run that reaches the sign-in again reads the word again.
    expect(lost.kept).toEqual(kept);
    expect((await readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: false, kept, runClaudeAuthStatus: claudeAs(answers.subscription) })).facts)
      .toEqual([claudeFact("subscription")]);
  });
  it("a terminal reading older than 30 days is not known, and says so", async () => {
    const m = await machine();
    const kept: KeptClaudeSignIn = { path: m.claudePath, terminal: { state: "word", word: "subscription", at: daysBefore(31) } };
    const read = await readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: false, kept, runClaudeAuthStatus: claudeAs(answers.subscription) });
    expect(read.facts).toEqual([claudeFact("not_known")]);
    expect(read.reports[0]).toMatchObject({ why: "terminal_stale", terminal: { reading: "subscription", at: daysBefore(31) } });
  });
  it("with no `claude` to run it is not known, not an error; with no trace of Claude Code at all it sends nothing", async () => {
    const withConfig = await machine({ claude: false, claudeConfig: true }), calls: unknown[] = [];
    const read = await readAgentBillingFacts({ now, home: withConfig.home, env: { PATH: "/usr/bin:/bin", HOME: withConfig.home }, terminal: false, runClaudeAuthStatus: claudeAs(answers.subscription, calls as never) });
    expect(read.facts).toEqual([claudeFact("not_known")]);
    expect(read.reports[0]).toMatchObject({ why: "claude_not_found", standing: "claude_not_found" });
    expect(calls).toEqual([]);
    // A kept path whose file is gone is the same case.
    const gone = await readAgentBillingFacts({ now, home: withConfig.home, env: { PATH: "/usr/bin:/bin", HOME: withConfig.home }, terminal: false,
      kept: { path: join(withConfig.bin, "claude"), terminal: { state: "word", word: "subscription", at: daysBefore(1) } }, runClaudeAuthStatus: claudeAs(answers.subscription) });
    expect(gone.reports[0]).toMatchObject({ billing: "not_known", why: "claude_not_found" });
    const bare = await machine({ claude: false });
    expect(await readAgentBillingFacts({ now, home: bare.home, env: { PATH: "/usr/bin:/bin", HOME: bare.home }, terminal: false, runClaudeAuthStatus: claudeAs(answers.subscription) }))
      .toEqual({ facts: [], reports: [] });
  });
  it("never takes a terminal reading of its own, even when its environment holds a name", async () => {
    const m = await machine(), calls: { claudePath: string; env: Record<string, string | undefined> }[] = [];
    const read = await readAgentBillingFacts({ now, home: m.home, env: m.env({ ANTHROPIC_API_KEY: "dummy-not-a-key" }), terminal: false, runClaudeAuthStatus: claudeAs(answers.none, calls) });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(read.reports[0]).toMatchObject({ billing: "not_known", why: "terminal_never_read" });
    expect(read.kept?.terminal).toBeUndefined();
  });
});

describe("a terminal that gives no answer keeps what an earlier one read", () => {
  it("does not replace a kept reading with nothing", async () => {
    const m = await machine();
    const kept: KeptClaudeSignIn = { path: m.claudePath, terminal: { state: "word", word: "subscription", at: daysBefore(2) } };
    let run = 0;
    const read = await readAgentBillingFacts({ now, home: m.home, env: m.env(), terminal: true, kept, runClaudeAuthStatus: async () => (run++ === 0 ? answers.subscription : undefined) });
    expect(read.kept?.terminal).toEqual(kept.terminal);
    expect(read.facts).toEqual([claudeFact("subscription")]);
  });
});

describe("Codex is read from its sign-in file's mode", () => {
  const codexHome = async (auth: unknown) => {
    const m = await machine({ claude: false });
    await mkdir(join(m.home, ".codex"));
    if (auth !== undefined) await writeFile(join(m.home, ".codex", "auth.json"), JSON.stringify(auth));
    return m;
  };
  const read = async (auth: unknown) => {
    const m = await codexHome(auth);
    return readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: true, runClaudeAuthStatus: async () => { throw Error("never run"); } });
  };
  it("an API-key mode is an API key, a ChatGPT mode a subscription, and neither a key nor a token comes back", async () => {
    const key = await read({ auth_mode: "apikey", OPENAI_API_KEY: "dummy-not-a-key", tokens: null });
    expect(key).toEqual({ facts: [{ kind: "agent_billing", agent: "codex", billing: "api_key", source: "codex_auth.auth_mode", observedAt: now }],
      reports: [{ agent: "codex", billing: "api_key", at: now }] });
    const plan = await read({ auth_mode: "chatgpt", tokens: { id_token: "dummy.dummy.dummy", access_token: "dummy-access", refresh_token: "dummy-refresh" } });
    expect(plan.facts).toEqual([{ kind: "agent_billing", agent: "codex", billing: "subscription", source: "codex_auth.auth_mode", observedAt: now }]);
    for (const out of [key, plan]) expect(JSON.stringify(out)).not.toContain("dummy");
  });
  it("a mode this version has no word for is not known, an unreadable or corrupt sign-in file reports not_known instead of dropping, and no file is no fact", async () => {
    expect((await read({ auth_mode: "device" })).reports).toEqual([{ agent: "codex", billing: "not_known", at: now, why: "codex_mode_not_recognized" }]);
    expect((await read({ tokens: {} })).facts).toEqual([{ kind: "agent_billing", agent: "codex", billing: "not_known", source: "codex_auth.auth_mode", observedAt: now }]);
    expect(await read(undefined)).toEqual({ facts: [], reports: [] });
    // Existing sign-in file with non-object JSON must report not_known, never silently drop.
    expect(await read([1, 2])).toEqual({
      facts: [{ kind: "agent_billing", agent: "codex", billing: "not_known", source: "codex_auth.auth_mode", observedAt: now }],
      reports: [{ agent: "codex", billing: "not_known", at: now, why: "codex_auth_unreadable" }]
    });
    // Existing sign-in file with corrupt JSON must report not_known and leak nothing.
    const corrupt = await machine({ claude: false });
    await mkdir(join(corrupt.home, ".codex"));
    await writeFile(join(corrupt.home, ".codex", "auth.json"), '{"auth_mode":"apikey","OPENAI_API_KEY":"sk-secret-do-not-leak"');
    const corruptOut = await readAgentBillingFacts({ now, home: corrupt.home, env: { PATH: "/usr/bin:/bin", HOME: corrupt.home }, terminal: true, runClaudeAuthStatus: async () => { throw Error("never run"); } });
    expect(corruptOut).toEqual({
      facts: [{ kind: "agent_billing", agent: "codex", billing: "not_known", source: "codex_auth.auth_mode", observedAt: now }],
      reports: [{ agent: "codex", billing: "not_known", at: now, why: "codex_auth_unreadable" }]
    });
    expect(JSON.stringify(corruptOut)).not.toContain("sk-secret");
    // A directory standing at the sign-in file path is unreadable, not missing.
    const dirAuth = await machine({ claude: false });
    await mkdir(join(dirAuth.home, ".codex", "auth.json"), { recursive: true });
    expect((await readAgentBillingFacts({ now, home: dirAuth.home, env: { PATH: "/usr/bin:/bin", HOME: dirAuth.home }, terminal: true })).reports)
      .toEqual([{ agent: "codex", billing: "not_known", at: now, why: "codex_auth_unreadable" }]);
  });
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a permission-denied Codex sign-in file reports not_known instead of dropping", async () => {
    const m = await machine({ claude: false });
    const authPath = join(m.home, ".codex", "auth.json");
    await mkdir(join(m.home, ".codex"));
    await writeFile(authPath, JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-locked-secret" }), { mode: 0o000 });
    try {
      const readOut = await readAgentBillingFacts({ now, home: m.home, env: { PATH: "/usr/bin:/bin", HOME: m.home }, terminal: true });
      expect(readOut).toEqual({
        facts: [{ kind: "agent_billing", agent: "codex", billing: "not_known", source: "codex_auth.auth_mode", observedAt: now }],
        reports: [{ agent: "codex", billing: "not_known", at: now, why: "codex_auth_unreadable" }]
      });
      expect(JSON.stringify(readOut)).not.toContain("sk-locked");
    } finally {
      await chmod(authPath, 0o600);
    }
  });
  it("an existing unreadable ~/.claude.json or ~/.claude/settings.json reports not_known rather than dropping or misclassifying", async () => {
    // Corrupt ~/.claude.json without `claude` on PATH still surfaces Claude Code as not_known (claude_not_found).
    const corruptClaude = await machine({ claude: false });
    await writeFile(join(corruptClaude.home, ".claude.json"), "{broken-json");
    const claudeOut = await readAgentBillingFacts({ now, home: corruptClaude.home, env: { PATH: "/usr/bin:/bin", HOME: corruptClaude.home }, terminal: false });
    expect(claudeOut.facts).toEqual([claudeFact("not_known")]);
    expect(claudeOut.reports[0]).toMatchObject({ agent: "claude_code", billing: "not_known", why: "claude_not_found" });
    // Corrupt ~/.claude/settings.json prevents claiming first-party api_key when a hidden ANTHROPIC_BASE_URL could be present.
    const corruptSettings = await machine();
    await writeFile(join(corruptSettings.home, ".claude", "settings.json"), "{broken-settings");
    const settingsOut = await readAgentBillingFacts({ now, home: corruptSettings.home, env: corruptSettings.env(), terminal: true, runClaudeAuthStatus: claudeAs(answers.environmentKey) });
    expect(settingsOut.facts).toEqual([claudeFact("not_known")]);
    expect(settingsOut.reports[0]).toMatchObject({ agent: "claude_code", billing: "not_known", why: "not_recognized" });
  });
});

describe("the reader as a whole", () => {
  it("names four words and one source per agent", () => {
    expect(AGENT_BILLING_VALUES).toEqual(["subscription", "api_key", "cloud_or_gateway", "not_known"]);
    expect(AGENT_BILLING_SOURCES).toEqual({ claude_code: "claude_auth_status.authMethod", codex: "codex_auth.auth_mode" });
  });
  it("reads nothing and runs nothing under the tier's opt-out, or with a time that is not an instant", async () => {
    const m = await machine(), calls: unknown[] = [];
    const run = claudeAs(answers.subscription, calls as never);
    expect(await readAgentBillingFacts({ now, home: m.home, env: m.env({ AIBILL_NO_PLAN_TIER: "1" }), terminal: true, runClaudeAuthStatus: run })).toEqual({ facts: [], reports: [] });
    expect(await readAgentBillingFacts({ now: "today", home: m.home, env: m.env(), terminal: true, runClaudeAuthStatus: run })).toEqual({ facts: [], reports: [] });
    expect(calls).toEqual([]);
  });
  it("a runner that throws is no answer, never a thrown error", async () => {
    const m = await machine();
    const read = await readAgentBillingFacts({ now, home: m.home, env: m.env(), terminal: true, runClaudeAuthStatus: async () => { throw Error("spawn failed"); } });
    expect(read.reports[0]).toMatchObject({ billing: "not_known", why: "no_answer" });
  });
});

describe.skipIf(process.platform === "win32")("the real run: `claude auth status`, directly and with no shell", () => {
  /** A stand-in `claude` that answers as Claude Code does, from which names its own environment holds. It prints names it was run with, never a value. */
  const script = [
    "#!/bin/sh",
    "[ \"$1\" = auth ] && [ \"$2\" = status ] && [ $# -eq 2 ] || { echo '{\"authMethod\":\"wrong_arguments\"}'; exit 2; }",
    "if [ -n \"$ANTHROPIC_API_KEY\" ]; then echo '{\"loggedIn\":true,\"authMethod\":\"api_key\",\"apiKeySource\":\"ANTHROPIC_API_KEY\",\"apiProvider\":\"firstParty\"}'; exit 0; fi",
    "echo '{\"loggedIn\":false,\"authMethod\":\"none\",\"apiProvider\":\"firstParty\"}'",
    "exit 1", ""
  ].join("\n");
  it("finds `claude` on the path, runs that file whatever its folder is called, and reads a sign-out's answer though it exits 1", async () => {
    const m = await machine();
    await writeFile(m.claudePath, script);
    expect(await findClaudeOnPath(m.env())).toBe(m.claudePath);
    expect(await findClaudeOnPath({ PATH: "/usr/bin:/bin" })).toBeUndefined();
    // A relative path entry is never searched.
    expect(await findClaudeOnPath({ PATH: "bin:." })).toBeUndefined();
    expect(await runClaudeAuthStatus({ claudePath: m.claudePath, env: m.env() })).toEqual({ loggedIn: false, authMethod: "none", apiProvider: "firstParty" });
    expect(await runClaudeAuthStatus({ claudePath: m.claudePath, env: m.env({ ANTHROPIC_API_KEY: "dummy-not-a-key" }) })).toMatchObject({ authMethod: "api_key" });
    expect(await runClaudeAuthStatus({ claudePath: join(m.bin, "absent"), env: m.env() })).toBeUndefined();
  });
  it("end to end: a key exported in the terminal on a machine with no sign-in reads api_key, and the standing run never sees the name", async () => {
    const m = await machine();
    await writeFile(m.claudePath, script);
    const read = await readAgentBillingFacts({ now, home: m.home, env: m.env({ ANTHROPIC_API_KEY: "dummy-not-a-key" }), terminal: true });
    expect(read.facts).toEqual([claudeFact("api_key")]);
    expect(read.reports[0]).toEqual({ agent: "claude_code", billing: "api_key", at: now, standing: "no_sign_in", terminal: { reading: "api_key", at: now } });
    expect(JSON.stringify(read.facts)).not.toContain("dummy");
  });
  it("output that is not JSON is no answer", async () => {
    const m = await machine();
    await writeFile(m.claudePath, "#!/bin/sh\necho 'Not logged in'\n");
    expect(await runClaudeAuthStatus({ claudePath: m.claudePath, env: m.env() })).toBeUndefined();
  });
});
