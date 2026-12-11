import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { AGENT_PLAN_TIER_OPT_OUT } from "./planDetection.js";

/**
 * How a coding agent on this machine is signed in, as one word per agent: the
 * observation `workspace push` sends beside the session facts once the
 * Workspace has announced it accepts the kind.
 *
 * It is a statement about the machine at one instant, never about a session.
 * Four words:
 *
 *  - `subscription`: a plan sign-in.
 *  - `api_key`: a first-party API key.
 *  - `cloud_or_gateway`: metered per token, not on a first-party key: a cloud
 *    provider (Bedrock, Vertex, Foundry) or a gateway.
 *  - `not_known`: the machine gives no sign this reader can stand on.
 *
 * Codex is read from `~/.codex/auth.json` `auth_mode`. Claude Code is asked:
 * `claude auth status` is its documented, non-interactive answer, and three of
 * its closed-set words are kept (`authMethod`, `apiProvider`, whether a
 * `subscriptionType` is there).
 *
 * Privacy contract: no key, token, email, name, account id or path is ever
 * returned, logged or sent. Of an environment or a settings file only whether
 * a NAME is present is used, never a value. No shell is started: `claude` is
 * run directly, with no arguments but `auth status`. Nothing here talks to a
 * network.
 */
export const AGENT_BILLING_VALUES = ["subscription", "api_key", "cloud_or_gateway", "not_known"] as const;
export type AgentBillingValue = typeof AGENT_BILLING_VALUES[number];
/** A reading that says something: every value but `not_known`. */
export type AgentBillingWord = Exclude<AgentBillingValue, "not_known">;
/** One source per agent, always: the Workspace ends a run of readings when the source name changes. */
export const AGENT_BILLING_SOURCES = { claude_code: "claude_auth_status.authMethod", codex: "codex_auth.auth_mode" } as const;
export type AgentBillingAgent = keyof typeof AGENT_BILLING_SOURCES;
export type AgentBillingSource = typeof AGENT_BILLING_SOURCES[AgentBillingAgent];

/**
 * One observation per machine and agent. Exactly these five fields: never a
 * key, a token, a hash of either, an email, a name or an account id.
 */
export type AgentBillingFact = {
  kind: "agent_billing";
  agent: AgentBillingAgent;
  billing: AgentBillingValue;
  source: AgentBillingSource;
  /** When this machine was read (an ISO instant supplied by the caller). */
  observedAt: string;
};

/** What one `claude auth status` answer comes to. */
export type ClaudeSignInReading =
  | { state: "word"; word: AgentBillingWord }
  /** Claude Code answered that nothing is signed in. */
  | { state: "no_sign_in" }
  /** It answered, with something this rule has no word for: an answer nobody has yet seen on a real machine reads as nothing. */
  | { state: "not_recognized" }
  /** It ran and gave no JSON answer in time. */
  | { state: "no_answer" }
  /** There was no `claude` to run. */
  | { state: "claude_not_found" };

/** Why a machine's reading is `not_known`. A closed set, so `workspace status` can say it in words. */
export const AGENT_BILLING_REASONS = [
  "claude_not_found", "no_answer", "not_recognized", "no_sign_in", "mixed", "terminal_never_read", "terminal_stale", "standing_lost",
  "codex_mode_not_recognized", "codex_auth_unreadable"
] as const;
export type AgentBillingReason = typeof AGENT_BILLING_REASONS[number];

/**
 * What a push the person ran in a terminal read there, kept on this machine
 * for the daily sync, which has no terminal of its own. Never sent.
 */
export type KeptClaudeTerminalReading =
  | { state: "word"; word: AgentBillingWord; at: string }
  | { state: "no_sign_in" | "not_recognized"; at: string };
export type KeptClaudeSignIn = {
  /** Where `claude` was found when a person last pushed from a terminal; the daily sync runs that file. */
  path?: string;
  terminal?: KeptClaudeTerminalReading;
  /**
   * What the reading with no credential name gave in that same push from a terminal: a word, or no sign-in. The daily
   * sync holds its own standing reading against it before it believes that nothing is signed in.
   */
  standing?: AgentBillingWord | "no_sign_in";
};

/** What one push read for one agent: enough for `workspace status` to say what was read and why a part is not known. */
export type AgentBillingReport = {
  agent: AgentBillingAgent;
  billing: AgentBillingValue;
  at: string;
  /** Set only with `not_known`. */
  why?: AgentBillingReason;
  /** Claude Code only: what the reading with no credential name in the environment gave. */
  standing?: ClaudeSignInReading["state"] | AgentBillingWord;
  /** Claude Code only: the terminal reading this push used, and when it was taken. */
  terminal?: { reading: KeptClaudeTerminalReading["state"] | AgentBillingWord; at: string };
};

/**
 * A terminal reading is reused by the daily sync for at most this long. A
 * terminal's credentials change when a person edits a shell profile, which is
 * rare; the reading with no terminal is taken fresh on every push, and any
 * disagreement with the kept one reads `not_known` at once. So the only stale
 * case is a terminal that changed while the standing reading did not, and it
 * can last at most this many days.
 */
export const CLAUDE_TERMINAL_READING_MAX_AGE_DAYS = 30;

/** The three names whose presence changes what an answer means. Presence only: a value is never read. */
export type ClaudeCredentialNames = { baseUrl: boolean; authToken: boolean; oauthToken: boolean; unreadable?: boolean };
const NAME_OF = { baseUrl: "ANTHROPIC_BASE_URL", authToken: "ANTHROPIC_AUTH_TOKEN", oauthToken: "CLAUDE_CODE_OAUTH_TOKEN" } as const;
const NO_NAMES: ClaudeCredentialNames = { baseUrl: false, authToken: false, oauthToken: false };

/** The six words the documentation gives `authMethod`. */
const CLAUDE_AUTH_METHODS = new Set(["none", "claude.ai", "oauth_token", "api_key", "api_key_helper", "third_party"]);

/**
 * One answer gives one word.
 *
 *  - `claude.ai` with a `subscriptionType`: a subscription. A gateway set by a
 *    base URL alone does not replace it.
 *  - `api_key` or `api_key_helper` on Anthropic's own API with no base URL
 *    set: an API key. With a base URL set the key is a gateway's.
 *  - `oauth_token`: a gateway's bearer token and a subscription's long-lived
 *    token both answer this, so the names decide. A bearer token is a
 *    gateway; the subscription token alone is a subscription.
 *  - `third_party`: a cloud provider.
 *  - `none`: no sign-in.
 *
 * Anything else, a seventh word included, is not recognized.
 */
export function claudeSignInReadingOf(answer: unknown, names: ClaudeCredentialNames): ClaudeSignInReading {
  if (!isRecord(answer)) return { state: "no_answer" };
  const method = answer.authMethod;
  if (typeof method !== "string" || !CLAUDE_AUTH_METHODS.has(method)) return { state: "not_recognized" };
  const word = (value: AgentBillingWord): ClaudeSignInReading => ({ state: "word", word: value });
  switch (method) {
    case "none": return { state: "no_sign_in" };
    case "third_party": return word("cloud_or_gateway");
    case "claude.ai":
      return typeof answer.subscriptionType === "string" && answer.subscriptionType.length > 0 ? word("subscription") : { state: "not_recognized" };
    case "oauth_token":
      if (names.authToken) return word("cloud_or_gateway");
      if (names.unreadable) return { state: "not_recognized" };
      return names.oauthToken ? word("subscription") : { state: "not_recognized" };
    default:
      if (names.baseUrl) return word("cloud_or_gateway");
      if (names.unreadable) return { state: "not_recognized" };
      return answer.apiProvider === "firstParty" ? word("api_key") : { state: "not_recognized" };
  }
}

/**
 * Two readings give the machine's word.
 *
 * The standing reading is what a session started with no terminal gets (the
 * desktop app, the daily sync). The terminal reading is what a person's own
 * terminal gets. Both the same word: that word. No standing sign-in and a
 * terminal word: that word, since nothing else on the machine can pay.
 * Anything else is `not_known`, with why.
 *
 * `daily` is passed by a run with no terminal, with what the standing reading
 * gave when a terminal last read. There, "no standing sign-in" is believed
 * only if that terminal found none either. A sign-in that was there and is not
 * now may be one a background run cannot reach, and the terminal's word alone
 * would then be said of the whole machine.
 */
export function claudeMachineBilling(standing: ClaudeSignInReading, terminal: KeptClaudeTerminalReading | undefined, now: string,
  daily?: { standingThen: KeptClaudeSignIn["standing"] }): { billing: AgentBillingValue; why?: AgentBillingReason } {
  if (standing.state === "claude_not_found" || standing.state === "no_answer" || standing.state === "not_recognized")
    return { billing: "not_known", why: standing.state };
  if (!terminal) return { billing: "not_known", why: "terminal_never_read" };
  const age = Date.parse(now) - Date.parse(terminal.at);
  if (!Number.isFinite(age) || age > CLAUDE_TERMINAL_READING_MAX_AGE_DAYS * 86400000) return { billing: "not_known", why: "terminal_stale" };
  if (terminal.state === "not_recognized") return { billing: "not_known", why: "not_recognized" };
  if (standing.state === "no_sign_in") {
    if (terminal.state !== "word") return { billing: "not_known", why: "no_sign_in" };
    return daily && daily.standingThen !== "no_sign_in" ? { billing: "not_known", why: "standing_lost" } : { billing: terminal.word };
  }
  return terminal.state === "word" && terminal.word === standing.word ? { billing: standing.word } : { billing: "not_known", why: "mixed" };
}

/** Runs `claude auth status` and returns its parsed answer, or undefined. Tests and embeddings supply their own. */
export type ClaudeAuthStatusRunner = (request: { claudePath: string; env: Record<string, string | undefined> }) => Promise<unknown>;

const CLAUDE_AUTH_STATUS_TIMEOUT_MS = 10000;
/**
 * The documented command, run directly: no shell, no arguments but `auth
 * status`, nothing on stdin, at most ten seconds and 64 KiB. A sign-out exits
 * 1 with the same JSON, so the exit code is not read. The answer also holds
 * an email and an organization; the caller keeps three closed-set words.
 */
export const runClaudeAuthStatus: ClaudeAuthStatusRunner = ({ claudePath, env }) => new Promise(resolve => {
  let child;
  try {
    child = execFile(claudePath, ["auth", "status"], { env: env as NodeJS.ProcessEnv, timeout: CLAUDE_AUTH_STATUS_TIMEOUT_MS,
      maxBuffer: 65536, windowsHide: true, encoding: "utf8" }, (_error, stdout) => {
      try { resolve(JSON.parse(String(stdout)) as unknown); } catch { resolve(undefined); }
    });
  } catch { resolve(undefined); return; }
  child.on("error", () => resolve(undefined));
  child.stdin?.end();
});

/** Every name that picks or changes how Claude Code authenticates is removed, and the config folder with them: what is left is what a process with no terminal gets. */
export function standingClaudeEnvironment(env: Record<string, string | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !name.startsWith("ANTHROPIC_") && !name.startsWith("CLAUDE_CODE_") && name !== "CLAUDECODE" && name !== "CLAUDE_CONFIG_DIR"));
}

/**
 * Claude Code finds its stored sign-in by the user's name: on macOS, asked with no `USER` in the environment, it
 * answers that nothing is signed in. A scheduled job's environment may lack the name, so it is filled in from the
 * operating system for every run. A name, never a credential.
 */
export function withUserName(env: Record<string, string | undefined>): Record<string, string | undefined> {
  if (env.USER && env.LOGNAME) return env;
  let name: string;
  try { name = userInfo().username; } catch { return env; }
  return name ? { ...env, USER: env.USER || name, LOGNAME: env.LOGNAME || name } : env;
}

/** The first `claude` on the path that is a file this user may run. Absolute path entries only. */
export async function findClaudeOnPath(env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  const names = platform === "win32" ? ["claude.exe"] : ["claude"];
  for (const directory of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    for (const name of names) {
      const candidate = join(directory, name);
      if (await runnableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

async function runnableFile(path: string): Promise<boolean> {
  try {
    if (!isAbsolute(path) || !(await stat(path)).isFile()) return false;
    await access(path, fsConstants.X_OK);
    return true;
  } catch { return false; }
}

const MAX_SIGN_IN_FILE_BYTES = 64 * 1024 * 1024;
type JsonFileStatus =
  | { state: "missing" }
  | { state: "ok"; value: unknown }
  | { state: "unreadable" };

/**
 * Distinguishes an absent sign-in file (`ENOENT`/`ENOTDIR`) from one that exists
 * on disk but cannot be read, exceeds the size bound, or is not valid JSON.
 */
async function readJsonStatus(path: string): Promise<JsonFileStatus> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_SIGN_IN_FILE_BYTES) return { state: "unreadable" };
    return { state: "ok", value: JSON.parse(await readFile(path, "utf8")) as unknown };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") return { state: "missing" };
    return { state: "unreadable" };
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Where an administrator's settings sit, per the documentation; none on a platform it names no path for. */
function managedClaudeSettingsPath(platform: NodeJS.Platform): string | undefined {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-settings.json";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-settings.json";
  return "/etc/claude-code/managed-settings.json";
}

/** Which of the three names a settings file's `env` block sets. Names only: the block's values are never looked at. */
async function namesInClaudeSettings(paths: readonly (string | undefined)[]): Promise<ClaudeCredentialNames> {
  const found: ClaudeCredentialNames = { ...NO_NAMES };
  for (const path of paths) {
    if (!path) continue;
    const status = await readJsonStatus(path);
    if (status.state === "missing") continue;
    if (status.state === "unreadable" || !isRecord(status.value)) {
      found.unreadable = true;
      continue;
    }
    const env = isRecord(status.value.env) ? status.value.env : undefined;
    if (!env) continue;
    for (const key of Object.keys(NAME_OF) as (keyof typeof NAME_OF)[]) if (Object.hasOwn(env, NAME_OF[key])) found[key] = true;
  }
  return found;
}
function namesInEnvironment(env: Record<string, string | undefined>): ClaudeCredentialNames {
  const present = (name: string) => typeof env[name] === "string" && env[name]!.length > 0;
  return { baseUrl: present(NAME_OF.baseUrl), authToken: present(NAME_OF.authToken), oauthToken: present(NAME_OF.oauthToken) };
}
const either = (a: ClaudeCredentialNames, b: ClaudeCredentialNames): ClaudeCredentialNames =>
  ({ baseUrl: a.baseUrl || b.baseUrl, authToken: a.authToken || b.authToken, oauthToken: a.oauthToken || b.oauthToken,
    ...(a.unreadable || b.unreadable ? { unreadable: true } : {}) });

export type AgentBillingOptions = {
  /** The instant the machine is read; `workspace push` passes its batch time. */
  now: string;
  /** Default: the OS home directory. */
  home?: string;
  /** Default: `process.env`. Read for the opt-out, the path, and which of three names are present; never for a value. */
  env?: Record<string, string | undefined>;
  /** Default: ~/.codex/auth.json. */
  codexAuthPath?: string;
  /**
   * True only when a person runs this push in their own terminal. The terminal
   * reading is then taken from this process's environment, as it is. The daily
   * sync passes false and reuses what `kept` holds.
   */
  terminal: boolean;
  /** What an earlier push from a terminal kept on this machine. */
  kept?: KeptClaudeSignIn;
  /** Default: the real `claude auth status`. */
  runClaudeAuthStatus?: ClaudeAuthStatusRunner;
  platform?: NodeJS.Platform;
};

export type AgentBillingReading = {
  facts: AgentBillingFact[];
  /** What to keep on this machine for the next push; absent when Claude Code was not read. */
  kept?: KeptClaudeSignIn;
  reports: AgentBillingReport[];
};

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * Read how each coding agent on this machine is signed in. Fails open: an
 * agent with nothing to read yields no fact, and nothing here throws. An agent
 * that is there and cannot be read yields `not_known`, with why in its report.
 * The same opt-out as the subscription tier keeps it out of every push.
 */
export async function readAgentBillingFacts(options: AgentBillingOptions): Promise<AgentBillingReading> {
  const env = options.env ?? process.env;
  if (env[AGENT_PLAN_TIER_OPT_OUT]) return { facts: [], reports: [] };
  if (!ISO_INSTANT.test(options.now) || !Number.isFinite(Date.parse(options.now))) return { facts: [], reports: [] };
  const home = options.home ?? homedir();
  const facts: AgentBillingFact[] = [], reports: AgentBillingReport[] = [];
  const claude = await readClaudeBilling({ ...options, env, home }).catch(() => undefined);
  if (claude?.report) {
    facts.push({ kind: "agent_billing", agent: "claude_code", billing: claude.report.billing, source: AGENT_BILLING_SOURCES.claude_code, observedAt: options.now });
    reports.push(claude.report);
  }
  const codex = await readCodexBilling(options.codexAuthPath ?? join(home, ".codex", "auth.json"), options.now).catch(() => undefined);
  if (codex) {
    facts.push({ kind: "agent_billing", agent: "codex", billing: codex.billing, source: AGENT_BILLING_SOURCES.codex, observedAt: options.now });
    reports.push(codex);
  }
  return { facts, reports, ...(claude?.kept ? { kept: claude.kept } : {}) };
}

async function readCodexBilling(authPath: string, now: string): Promise<AgentBillingReport | undefined> {
  const status = await readJsonStatus(authPath);
  if (status.state === "missing") return undefined;
  if (status.state === "unreadable" || !isRecord(status.value)) {
    return { agent: "codex", billing: "not_known", at: now, why: "codex_auth_unreadable" };
  }
  const mode = status.value.auth_mode;
  if (mode === "apikey") return { agent: "codex", billing: "api_key", at: now };
  if (mode === "chatgpt") return { agent: "codex", billing: "subscription", at: now };
  return { agent: "codex", billing: "not_known", at: now, why: "codex_mode_not_recognized" };
}

async function readClaudeBilling(options: AgentBillingOptions & { env: Record<string, string | undefined>; home: string }):
  Promise<{ report?: AgentBillingReport; kept?: KeptClaudeSignIn }> {
  const platform = options.platform ?? process.platform, run = options.runClaudeAuthStatus ?? runClaudeAuthStatus;
  const onPath = await findClaudeOnPath(options.env, platform);
  const keptPath = options.kept?.path && await runnableFile(options.kept.path) ? options.kept.path : undefined;
  // A terminal knows where its own `claude` is; the daily sync has no path that holds it, so it runs the one a terminal found.
  const claudePath = options.terminal ? onPath ?? keptPath : keptPath ?? onPath;
  // No `claude` to ask and no trace of Claude Code: this machine has nothing to say about it, so nothing is sent.
  // An existing `~/.claude.json` that cannot be read still signals Claude Code is present, so it yields `not_known` rather than dropping.
  if (!claudePath && !options.kept?.terminal && (await readJsonStatus(join(options.home, ".claude.json"))).state === "missing") return {};

  const managed = managedClaudeSettingsPath(platform), environment = withUserName(options.env);
  const standingNames = await namesInClaudeSettings([join(options.home, ".claude", "settings.json"), managed]);
  const standing: ClaudeSignInReading = claudePath
    ? claudeSignInReadingOf(await run({ claudePath, env: standingClaudeEnvironment(environment) }).catch(() => undefined), standingNames)
    : { state: "claude_not_found" };

  let terminal = options.kept?.terminal;
  if (options.terminal && claudePath) {
    const configDirectory = options.env.CLAUDE_CONFIG_DIR;
    const terminalNames = either(namesInEnvironment(options.env), configDirectory && isAbsolute(configDirectory)
      ? await namesInClaudeSettings([join(configDirectory, "settings.json"), managed]) : standingNames);
    const read = claudeSignInReadingOf(await run({ claudePath, env: { ...environment } }).catch(() => undefined), terminalNames);
    // A terminal run that gave no answer keeps what an earlier one read: it says nothing new.
    if (read.state === "word") terminal = { state: "word", word: read.word, at: options.now };
    else if (read.state === "no_sign_in" || read.state === "not_recognized") terminal = { state: read.state, at: options.now };
  }

  const { billing, why } = claudeMachineBilling(standing, terminal, options.now, options.terminal ? undefined : { standingThen: options.kept?.standing });
  // The path a terminal found is kept for the daily sync, and so is what the standing reading gave in that terminal's
  // push; a run with no terminal never replaces either.
  const path = options.terminal ? onPath ?? options.kept?.path : options.kept?.path;
  const standingThen = !options.terminal ? options.kept?.standing : standing.state === "word" ? standing.word : standing.state === "no_sign_in" ? "no_sign_in" : undefined;
  const kept: KeptClaudeSignIn = { ...(path ? { path } : {}), ...(terminal ? { terminal } : {}), ...(standingThen ? { standing: standingThen } : {}) };
  return {
    kept,
    report: { agent: "claude_code", billing, at: options.now, ...(why ? { why } : {}),
      standing: standing.state === "word" ? standing.word : standing.state,
      ...(terminal ? { terminal: { reading: terminal.state === "word" ? terminal.word : terminal.state, at: terminal.at } } : {}) }
  };
}
