/** Native Workspace pairing, transport, and retained facts. No implicit log scan. */
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { AGENT_BILLING_REASONS, AGENT_BILLING_SOURCES, AGENT_BILLING_VALUES, AGENT_PLAN_FACT_SOURCES, AGENT_PLAN_TIER_IDS, dedupeCumulativeSessionCalls,
  type AgentBillingFact, type AgentBillingReading, type AgentBillingReport, type AgentBillingValue, type AgentPlanFact, type KeptClaudeSignIn, type LocalAgentCall } from "@agent-finops/core";
import { previewWorkspaceEnrollmentProject, validateWorkspaceEnrollmentProject, WorkspaceEnrollmentProjectError, type WorkspaceEnrollmentProject, type WorkspaceEnrollmentProjectPreview } from "./workspaceEnrollmentProject.js";

export const WORKSPACE_ORIGIN = "https://app.asktilden.com";
export const WORKSPACE_FACTS_PATH = "/api/workspace/local-session-facts";
const MAX_BYTES = 262144;
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const MAX_FACTS = 256;
const STATE_FILE = "workspace-device.json";
const SIGN_IN_FILE = "workspace-sign-in.json";
const LOCK_FILE = ".workspace-device.lock";
const LOCK_RECLAIM_GATE = ".workspace-device.lock.reclaim";
const MAX_FACT_SESSIONS = 1024;
const REF = /^oref_[A-Za-z0-9_-]{43}$/;
const HASH = /^sha256_[a-f0-9]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,24})$/;
const DAY_FORMAT = new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type WorkspaceTokens = { uncachedInputTokens: string | null; cacheReadTokens: string | null; cacheWriteTokens: string | null; outputTokens: string | null };
export type WorkspaceFact = {
  day: string; agent: "claude-code" | "codex"; provider: "anthropic" | "openai";
  model: string; projectName: string | null; directoryRef: string; apiKeyRef: null; workspaceRef: null;
  sessionCount: string; sessionRefs: string[]; tokens: WorkspaceTokens; sessionsHash: string; factRevision: string;
};
/**
 * This machine's subscription tier for one agent, read by core's plan reader
 * and sent once the Workspace has announced it accepts the kind: beside changed
 * session facts, or alone when none changed and the tier is due. The Workspace
 * keys it `agent_plan:<device>:<agent>`; it has no revision and a later
 * observation replaces the earlier one.
 */
export type WorkspaceAgentPlanFact = AgentPlanFact;
/**
 * How one coding agent on this machine is signed in, read by core's sign-in reader: one of four words, where it was
 * read and when. Sent once the Workspace has announced it accepts the kind: beside session facts when the Workspace has
 * accepted that word from this machine before, and alone the first time, when it changed, or when it is due again. The
 * Workspace keys it `agent_billing:<device>:<agent>` and keeps runs of one reading with their first and latest instant.
 * It is not part of any session fact: `apiKeyRef` stays null on every one, so no session fact's key changes.
 */
export type WorkspaceAgentBillingFact = AgentBillingFact;
/** What the Workspace accepts, as the header on its last ACCEPT announced it; absent until the first accepted push. */
export type WorkspaceCapabilities = { agentPlanFacts: boolean };
/** What one ACCEPT's header announced: the tier, and beside it the sign-in observation when the Workspace takes it. */
export type WorkspaceAnnounced = WorkspaceCapabilities & { agentBillingFacts?: true };
/** What the Workspace last accepted for one agent's tier, and when. Written only on an ACCEPT; ids and an instant, no other data. */
export type WorkspaceAcceptedPlan = { tier: WorkspaceAgentPlanFact["tier"]; tierRaw: string; sentAt: string };
export type WorkspaceAcceptedPlans = Partial<Record<WorkspaceAgentPlanFact["agent"], WorkspaceAcceptedPlan>>;
/**
 * A tier the Workspace accepted is sent alone again once that ACCEPT is older than this.
 * Workspace reads it until that fact's retention ends or this machine disconnects; neither deletes the stored row or moves a seat plan set from it.
 * The device policy's retention runs longer than this, so a machine that keeps pushing keeps its tier readable.
 */
export const WORKSPACE_PLAN_REFRESH_DAYS = 14;
/**
 * What the Workspace last accepted for one agent's sign-in, when, and every word it has accepted from this machine for
 * that agent. A word it has accepted may ride beside session facts; a word it has not goes alone first, so a refusal can
 * never hold session facts back. Written only on an ACCEPT; words and an instant, no other data.
 */
export type WorkspaceAcceptedBilling = { billing: AgentBillingValue; sentAt: string; words: AgentBillingValue[] };
export type WorkspaceAcceptedBillings = Partial<Record<WorkspaceAgentBillingFact["agent"], WorkspaceAcceptedBilling>>;
/**
 * Everything this machine keeps about the sign-in observation, in `~/.aibill/workspace-sign-in.json`, a private file
 * of its own beside the pairing record. The pairing record gains no key for it, so a CLI before this one (the copy a
 * daily sync keeps, a stale npx cache) reads that record as before and simply sends no observation.
 *
 *  - `announced`: the last ACCEPT said the Workspace takes sign-in observations. Nothing is read or run without it.
 *  - `accepted`: what the Workspace last accepted for each agent.
 *  - `kept`: for Claude Code, what a person's terminal gave and where `claude` was found, which the daily sync reuses.
 *  - `reports`: what the last push read each agent as, for `workspace status`.
 *
 * Words, instants and one local path. It is bound to the device key, so a new pairing starts it again. It holds no
 * authority: an unreadable one is read as empty, never as an error. Stays on this machine and is never sent.
 */
export type WorkspaceSignIn = { announced: boolean; accepted?: WorkspaceAcceptedBillings; kept?: KeptClaudeSignIn; reports?: AgentBillingReport[] };
type WorkspaceSignInRecord = WorkspaceSignIn & { version: 1; deviceKeyId: string };
export type WorkspaceEnvelopeFact = WorkspaceFact | WorkspaceAgentPlanFact | WorkspaceAgentBillingFact;
export type WorkspaceFactState = Record<string, { revision: string; contentHash: string }>;
/**
 * The project names each folder's session facts went out under, last used last, keyed by directory ref. The ledger holds
 * keys and no names, and a fact's key holds its name, so this is what finds a fact's row again once the folder's checkout
 * has changed or gone. Stays on this machine and is never sent.
 */
export type WorkspaceFactNames = Record<string, (string | null)[]>;
/** The fields that form a fact's key. */
export type WorkspaceFactIdentity = Pick<WorkspaceFact, "day" | "agent" | "provider" | "model" | "projectName" | "directoryRef" | "apiKeyRef" | "workspaceRef">;
export type WorkspaceDevice = {
  origin: typeof WORKSPACE_ORIGIN; grantId: string; keyId: string; grantRevision: string;
  connectionEpoch: string; token: string; privateKeyPem: string; sequence: string;
  collectionNotBefore: string; authorityStartsAt: string; expiresAt: string;
};
export type WorkspaceEnvelope = {
  schemaVersion: "1"; deviceGrantId: string; grantRevision: string; deviceKeyId: string;
  sequence: string; nonce: string; batchId: string; idempotencyKey: string; generatedAt: string;
  facts: WorkspaceEnvelopeFact[]; manifestHash: string;
  signature: { algorithm: "ed25519"; canonicalization: "jcs-v1"; value: string };
};
export type WorkspacePending = {
  envelope: WorkspaceEnvelope; state: "ready" | "uncertain" | "refused";
  refusal: "invalid" | "conflict" | "stale" | "expired" | null;
};
export type WorkspaceState = {
  version: 1; device: WorkspaceDevice; facts: WorkspaceFactState;
  pending: WorkspacePending | null; lastAcceptedAt: string | null;
  disconnect: null | { state: "uncertain" | "revoked"; requestId: string; revokedAt: string | null };
  capabilities?: WorkspaceCapabilities;
  agentPlansAccepted?: WorkspaceAcceptedPlans;
  factNames?: WorkspaceFactNames;
  /**
   * The UTC days this release has placed Codex events on (`from` to `to`), and the places on them (day, model and the
   * session's first folder, hashed) that releases before this one sent: their events stay there. Present once this
   * release has saved a push that placed a Codex event. Stays on this machine and is never sent.
   */
  codexKeptPlaces?: WorkspaceCodexKeptPlaces;
};
export type WorkspaceCodexKeptPlaces = { from: string; to: string; places: string[] };
/**
 * A tier the Workspace accepted for an agent, with nothing on this machine to replace it: the agent
 * reports none now (a sign-out, an API key), or sits in an organization whose source the Workspace does
 * not accept yet; `held` says that organization is a Claude Team or Enterprise seat, the only kinds this
 * CLI can name. The Workspace hears nothing new about the old fact.
 * Workspace reads it until that fact's retention ends or this machine disconnects; neither deletes the stored row or moves a seat plan set from it.
 * That seat plan stays until the owner changes it. Ids and an instant only.
 */
export type WorkspaceUnreportedPlan = { agent: WorkspaceAgentPlanFact["agent"]; tier: WorkspaceAgentPlanFact["tier"]; sentAt: string; held: boolean };
export type WorkspaceAggregate = {
  facts: WorkspaceFact[]; excludedCalls: number;
  /**
   * Unknown token components. From `aggregateWorkspaceFacts`, across every fact the calls form; in a push's
   * preview, across the session facts of the batch it shows, the one a yes sends (see `missingTokenComponents`).
   */
  incompleteComponents: number; reasons: string[];
  /** Calls per reason code, beside `reasons`. Set only when a call was excluded. */
  excludedByReason?: Record<string, number>;
  /** Changed facts this batch has no room for; the next preview carries them. Absent when the batch holds them all. */
  factsWaiting?: number;
  /** With `factsWaiting`: the one day with more changed facts than this batch can carry, so it holds part of that day. Every other batch holds whole days. */
  partDay?: string;
  /** Plan facts prepared beside the session facts (or signed into a retained batch); absent from a bare aggregate. */
  agentPlanFacts?: WorkspaceAgentPlanFact[];
  /** Set when this push read the sign-in files; nothing is sent for these, so the push says so in words. */
  unreportedPlans?: WorkspaceUnreportedPlan[];
  /** A push with nothing to send, to a Workspace that has not announced plan facts: nothing else says the tier is off. Reads nothing, so it cannot know whether this machine has a tier to offer. */
  tierAwaitsAnnouncement?: true;
  /** Sign-in observations prepared beside the session facts or the tier (or signed into a retained batch). */
  agentBillingFacts?: WorkspaceAgentBillingFact[];
  /** A sign-in word the Workspace has not accepted from this machine yet was read: it goes in its own batch, after this one. */
  agentBillingAlone?: true;
  /** What this push read the sign-ins as, with why where one is not known; for the words the push prints. */
  agentBillingReports?: AgentBillingReport[];
};

export function workspaceCanonicalJson(value: Json): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw Error("Workspace JSON contains a non-finite number.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(workspaceCanonicalJson).join(",")}]`;
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    throw Error("Workspace JSON contains an unsupported value.");
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${workspaceCanonicalJson(value[key]!)}`).join(",")}}`;
}
const sha = (value: string) => `sha256_${createHash("sha256").update(value, "utf8").digest("hex")}`;
export const workspaceDomainHash = (domain: string, value: Json): string => {
  if (!/^[a-z][a-z0-9-]*(?::[a-z0-9-]+)+:v[1-9][0-9]*$/.test(domain)) throw Error("Workspace hash domain is invalid.");
  return sha(`${domain}\0${workspaceCanonicalJson(value)}`);
};
export function workspaceFactKey(fact: WorkspaceFactIdentity): string {
  const { day, agent, provider, model, projectName, directoryRef, apiKeyRef, workspaceRef } = fact;
  return workspaceDomainHash("tilden:local-session-fact-key:v1", { day, agent, provider, model, projectName, directoryRef, apiKeyRef, workspaceRef });
}
export function workspaceFactContentHash(fact: WorkspaceFact): string {
  const { factRevision: ignored, ...content } = fact;
  return workspaceDomainHash("tilden:local-session-fact-content:v1", content);
}
export function isWorkspaceAgentPlanFact(fact: WorkspaceEnvelopeFact): fact is WorkspaceAgentPlanFact {
  return "kind" in fact && fact.kind === "agent_plan";
}
export function isWorkspaceAgentBillingFact(fact: WorkspaceEnvelopeFact): fact is WorkspaceAgentBillingFact {
  return "kind" in fact && fact.kind === "agent_billing";
}
/** A session fact carries no `kind`: every fact of the machine's own does, and a later kind sits beside these. */
export function isWorkspaceSessionFact(fact: WorkspaceEnvelopeFact): fact is WorkspaceFact {
  return !("kind" in fact);
}
/** The key the Workspace stores a plan fact under; the device is the key the push already signs with. */
export function workspaceAgentPlanFactKey(fact: WorkspaceAgentPlanFact, deviceKeyId: string): string {
  return `agent_plan:${deviceKeyId}:${fact.agent}`;
}
/** The key the Workspace stores a sign-in observation under: the device key and the agent, as for the tier. */
export function workspaceAgentBillingFactKey(fact: WorkspaceAgentBillingFact, deviceKeyId: string): string {
  return `agent_billing:${deviceKeyId}:${fact.agent}`;
}
function envelopeFactKey(fact: WorkspaceEnvelopeFact, deviceKeyId: string): string {
  return isWorkspaceAgentPlanFact(fact) ? workspaceAgentPlanFactKey(fact, deviceKeyId)
    : isWorkspaceAgentBillingFact(fact) ? workspaceAgentBillingFactKey(fact, deviceKeyId) : workspaceFactKey(fact);
}
function utcDay(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw Error("Local call has no canonical UTC timestamp.");
  const day = DAY_FORMAT.format(Date.parse(value));
  if (day !== value.slice(0, 10)) throw Error("Local call calendar day is invalid.");
  return day;
}
function safeDirectoryRef(call: LocalAgentCall): string {
  let supplied: string | undefined;
  if (call.workingDirectoryRef) {
    if (/^avref_[a-f0-9]{64}$/.test(call.workingDirectoryRef)) supplied = `sha256_${call.workingDirectoryRef.slice(6)}`;
    else if (HASH.test(call.workingDirectoryRef)) supplied = call.workingDirectoryRef;
    else throw Error("directory_identity_invalid");
  }
  const derived = call.workingDirectory && isAbsolute(call.workingDirectory)
    ? sha(`project-working-directory\0${call.workingDirectory}`) : undefined;
  if (supplied && derived && supplied !== derived) throw Error("directory_identity_conflict");
  if (!supplied && !derived) throw Error("directory_identity_missing");
  return supplied ?? derived!;
}
function component(value: number | undefined, supported: boolean): bigint | null {
  return supported && Number.isSafeInteger(value) && value! >= 0 ? BigInt(value!) : null;
}
function tokenComponents(call: LocalAgentCall): Record<keyof WorkspaceTokens, bigint | null> {
  const supported = call.usageSupport !== "unsupported_token_shape";
  const evidence = call.tokenComponentEvidence;
  const cacheWrites = supported && evidence?.cacheWriteTokens === "observed"
    ? [component(call.usage.cacheWrite5mTokens ?? 0, true), component(call.usage.cacheWrite1hTokens ?? 0, true)] : [null, null];
  return {
    uncachedInputTokens: component(call.usage.inputTokens, supported && (call.agent !== "codex" || evidence?.cacheReadTokens === "observed")),
    outputTokens: component(call.usage.outputTokens, supported),
    cacheReadTokens: component(call.usage.cacheReadTokens, supported && evidence?.cacheReadTokens === "observed"),
    cacheWriteTokens: cacheWrites.every(value => value !== null) ? cacheWrites[0]! + cacheWrites[1]! : null,
  };
}

/**
 * What a project label becomes in a fact. A name no fact may carry goes as none. That includes text that is not well
 * formed (a lone surrogate, which only a hand-made log can hold): the contract passes it, the Workspace's database cannot
 * store it, and the batch would come back unknown on every retry.
 */
function factProjectName(project: string | undefined): string | null {
  const name = project && project !== "(home)" ? project : null;
  return name && (name.length > 120 || /[/\\\u0000-\u001f\u007f@]/.test(name) || [".", ".."].includes(name) || /[\uD800-\uDFFF]/u.test(name)) ? null : name;
}
/** The key-forming fields of a call's daily fact. Throws the reason the aggregate reports for an unusable call. */
function workspaceFactIdentity(call: LocalAgentCall): WorkspaceFactIdentity {
  if (call.agent !== "claude-code" && call.agent !== "codex") throw Error("agent_unsupported");
  const day = utcDay(call.timestamp);
  if (!call.sessionId) throw Error("session_identity_missing");
  if (call.usageScope === "session_cumulative") {
    if (!call.startedAt || utcDay(call.startedAt) !== day || Date.parse(call.startedAt) > Date.parse(call.timestamp))
      throw Error("cumulative_day_unresolved");
  } else if (call.usageScope !== "turn") throw Error("call_scope_unresolved");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(call.model)) throw Error("model_invalid");
  return { day, agent: call.agent, provider: call.agent === "claude-code" ? "anthropic" : "openai",
    model: call.model, projectName: factProjectName(call.project), directoryRef: safeDirectoryRef(call), apiKeyRef: null, workspaceRef: null };
}

/** The names of the folders above a directory, nearest first. */
function foldersAbove(directory: string | undefined): string[] {
  const above: string[] = [];
  if (!directory || !isAbsolute(directory)) return above;
  for (let current = dirname(resolve(directory)); basename(current); current = dirname(current)) above.push(basename(current));
  return above;
}
type LedgerNames = {
  repositoryName: (directory: string | undefined) => string | undefined;
  /** The name this place went out under, or undefined when the ledger holds it under none of the names it could have. */
  sentName: (call: LocalAgentCall, shape: WorkspaceFactIdentity) => string | null | undefined;
};
/**
 * The ledger holds keys and no names, so each name a place could have gone out under is tried against it: the folder's
 * own, those this machine remembers for the folder, its repository's, those of the folders above it and those used
 * elsewhere on this machine. A key covers day, agent, provider, model, name and folder, so a key found can only mean this
 * place went out under that name, and a wrong guess finds nothing.
 */
function ledgerNames(calls: readonly LocalAgentCall[], previous: WorkspaceFactState,
  resolveRoot: ((directory: string) => string | undefined) | undefined, remembered: WorkspaceFactNames): LedgerNames {
  const roots = new Map<string, string | undefined>(), home = resolve(homedir()), anySent = Object.keys(previous).length > 0;
  const repositoryName = (directory: string | undefined): string | undefined => {
    if (!resolveRoot || !directory || !isAbsolute(directory)) return undefined;
    if (!roots.has(directory)) roots.set(directory, resolveRoot(directory));
    const root = roots.get(directory);
    return root && resolve(root) !== home ? basename(root) || undefined : undefined;
  };
  let elsewhere: (string | null)[] | undefined;
  const namesElsewhere = () => elsewhere ??= [...new Set([...Object.values(remembered).flat(),
    ...calls.flatMap(call => [factProjectName(call.project), factProjectName(repositoryName(call.workingDirectory)),
      ...call.sessionPlace ? [factProjectName(call.sessionPlace.project), factProjectName(repositoryName(call.sessionPlace.workingDirectory))] : []])])];
  const sentName = (call: LocalAgentCall, shape: WorkspaceFactIdentity): string | null | undefined => {
    if (!anySent) return undefined;
    const repository = repositoryName(call.workingDirectory), kept = remembered[shape.directoryRef] ?? [];
    const inLedger = (name: string | null) => previous[workspaceFactKey({ ...shape, projectName: name })] !== undefined;
    const sent = [shape.projectName, ...[...kept].reverse(), ...(repository ? [factProjectName(repository)] : []),
      ...foldersAbove(call.workingDirectory).map(factProjectName)].find(inLedger);
    return sent !== undefined ? sent : namesElsewhere().find(inLedger);
  };
  return { repositoryName, sentName };
}
/** One Codex place an earlier release sent: day, agent, model and the session's folder. */
const keptPlaceId = (shape: WorkspaceFactIdentity) =>
  workspaceDomainHash("tilden:local-session-kept-place:v1", [shape.day, shape.agent, shape.provider, shape.model, shape.directoryRef]);
/**
 * Files each Codex event under the folder its turn ran in, unless an earlier release already sent it under its session's
 * first folder: then it stays there, so no fact that went out moves, shrinks or doubles. Releases before this one filed
 * every event of a session under that first folder, so a place they sent holds all of its session's events of that day.
 *
 * The ledger cannot say which release sent a key: once this release has sent a day, a turn that never moved puts the
 * session's folder in the ledger too. So a day is decided once, the first time a push of this release places a Codex
 * event on it, against the ledger as it is then: this release has sent nothing for that day yet, so what the ledger holds
 * for it is what earlier releases sent. `kept` holds the days decided so far (`from` to `to`) and the places kept on
 * them, and every later push follows it there. A day outside them, which a clock set wrong on an earlier push can bring
 * into the window, is decided the same way when it comes. The result goes into the state with whatever the push saves
 * next; a push that saves nothing has sent nothing, so the next one decides the same days the same way.
 */
function placeCodexEvents(calls: readonly LocalAgentCall[], kept: WorkspaceCodexKeptPlaces | undefined, ledger: LedgerNames):
  { calls: LocalAgentCall[]; keptPlaces: WorkspaceCodexKeptPlaces | undefined } {
  const known = new Set(kept?.places), places = new Set(kept?.places);
  const decided = (day: string) => kept !== undefined && day >= kept.from && day <= kept.to;
  let from = kept?.from, to = kept?.to;
  const placed = calls.map(call => {
    if (call.agent !== "codex") return call;
    const { sessionPlace, ...turn } = call;
    const { project: _turnProject, ...unnamed } = turn;
    const asBefore: LocalAgentCall = sessionPlace ? { ...unnamed, workingDirectory: sessionPlace.workingDirectory,
      ...(sessionPlace.project === undefined ? {} : { project: sessionPlace.project }) } : call;
    let shape: WorkspaceFactIdentity;
    try { shape = workspaceFactIdentity(asBefore); } catch { return sessionPlace ? turn : call; } // the aggregate reports unusable calls
    // Every Codex day this push can send is decided here, before the batch that could send it exists.
    if (from === undefined || shape.day < from) from = shape.day;
    if (to === undefined || shape.day > to) to = shape.day;
    if (!sessionPlace) return call;
    const place = keptPlaceId(shape);
    if (!(decided(shape.day) ? known.has(place) : ledger.sentName(asBefore, shape) !== undefined)) return turn;
    places.add(place);
    return asBefore;
  });
  return { calls: placed, keptPlaces: from === undefined || to === undefined ? kept : { from, to, places: [...places].sort() } };
}
/** C's placement alone, for a push that names facts after their folders. */
export function placeCodexEventsWithoutCheckouts(calls: readonly LocalAgentCall[], previous: WorkspaceFactState,
  remembered: WorkspaceFactNames = {}, keptPlaces?: WorkspaceCodexKeptPlaces): { calls: LocalAgentCall[]; keptPlaces: WorkspaceCodexKeptPlaces | undefined } {
  return placeCodexEvents(calls, keptPlaces, ledgerNames(calls, previous, undefined, remembered));
}
/**
 * Names each call's fact. One day, agent, model and folder is one place, and a fact's key also holds its name. The server
 * keys on that and never deletes, so a second name for one place is a second row that counts the same sessions twice. So
 * a place the ledger already holds keeps the name it went out under, whatever the folder's checkout says now (see
 * `ledgerNames`).
 *
 * Any other place names the repository (the main checkout, found from the session folder), so worktrees, sub-folders and
 * clones land in one project. With no checkout to find, it takes the name the folder last went out under, or its own.
 * `names` is `remembered` plus any name the ledger proved here that the folder's own name would not have told. Codex
 * events are placed first (`placeCodexEvents`), and `keptPlaces` is what that placement decided.
 */
export function collapseRepositoryProjects(calls: readonly LocalAgentCall[], previous: WorkspaceFactState,
  resolveRoot: (directory: string) => string | undefined, remembered: WorkspaceFactNames = {}, keptPlaces?: WorkspaceCodexKeptPlaces):
  { calls: LocalAgentCall[]; names: WorkspaceFactNames; keptPlaces: WorkspaceCodexKeptPlaces | undefined } {
  const ledger = ledgerNames(calls, previous, resolveRoot, remembered), names = { ...remembered };
  const placement = placeCodexEvents(calls, keptPlaces, ledger), decided = new Map<string, string | null>();
  const nameFor = (call: LocalAgentCall, shape: WorkspaceFactIdentity): string | null => {
    const sent = ledger.sentName(call, shape);
    if (sent !== undefined) {
      // Older than anything an ACCEPT wrote, so the name last used stays last.
      if (sent !== shape.projectName && !names[shape.directoryRef]?.includes(sent)) names[shape.directoryRef] = [sent, ...names[shape.directoryRef] ?? []];
      return sent;
    }
    const repository = ledger.repositoryName(call.workingDirectory), kept = remembered[shape.directoryRef] ?? [];
    return repository ? factProjectName(repository) : kept.length ? kept.at(-1)! : shape.projectName;
  };
  const named = placement.calls.map(call => {
    let shape: WorkspaceFactIdentity;
    try { shape = workspaceFactIdentity(call); } catch { return call; } // the aggregate reports unusable calls
    const place = JSON.stringify([shape.day, shape.agent, shape.model, shape.directoryRef, shape.projectName]);
    let name = decided.get(place);
    if (name === undefined) decided.set(place, name = nameFor(call, shape));
    return name === shape.projectName ? call : { ...call, project: name ?? undefined };
  });
  return { calls: named, names, keptPlaces: placement.keptPlaces };
}

/**
 * Facts over the contract's bound on session identities: one day, one model, one folder, more identities than a
 * fact may carry. A fact has no way to split: its key is that day, model and folder. Days and counts only.
 */
export class WorkspaceFactsOverSessionBound extends Error {
  readonly bound = MAX_FACT_SESSIONS;
  constructor(readonly facts: readonly { day: string; sessions: number }[]) { super("A local fact exceeds the session identity bound."); }
}
/** Calls that form no fact's identity, so a daily fact built without them could undercount its day. Counts per reason code only. */
export class WorkspaceCallsExcluded extends Error {
  constructor(readonly excludedCalls: number, readonly byReason: Readonly<Record<string, number>>) { super("Incomplete source identities cannot replace complete daily facts."); }
}

/** Caller supplies approved numeric-only calls; this function never opens local logs. */
export function aggregateWorkspaceFacts(calls: readonly LocalAgentCall[], previous: WorkspaceFactState = {}, deviceKeyId?: string): WorkspaceAggregate {
  if (!deviceKeyId || !REF.test(deviceKeyId)) throw Error("A retained device key is required for private session identities.");
  type Group = { fact: WorkspaceFact; sessions: Set<string>; tokens: Record<keyof WorkspaceTokens, bigint | null> };
  const groups = new Map<string, Group>(), reasons = new Map<string, number>();
  let excludedCalls = 0, incompleteComponents = 0;
  for (const call of dedupeCumulativeSessionCalls([...calls])) {
    if (call.agent !== "claude-code" && call.agent !== "codex") continue;
    try {
      const fact: WorkspaceFact = { ...workspaceFactIdentity(call),
        sessionCount: "1", sessionRefs: [], tokens: { uncachedInputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, outputTokens: null },
        sessionsHash: sha(""), factRevision: "1" };
      const key = workspaceFactKey(fact), tokens = tokenComponents(call), group = groups.get(key);
      if (!call.sessionId) throw Error("session_identity_missing");
      const identity = workspaceDomainHash("tilden:local-session-identity:v1", [deviceKeyId, call.agent, call.sessionId, call.subagentId ?? null]);
      if (group) {
        group.sessions.add(identity);
        for (const name of Object.keys(tokens) as (keyof WorkspaceTokens)[])
          group.tokens[name] = group.tokens[name] === null || tokens[name] === null ? null : group.tokens[name]! + tokens[name]!;
      } else groups.set(key, { fact, sessions: new Set([identity]), tokens });
    } catch (error) {
      excludedCalls++;
      const message = error instanceof Error ? error.message : "call_invalid", reason = /^[a-z_]+$/.test(message) ? message : "timestamp_invalid";
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }
  const overBound = [...groups.values()].filter(group => group.sessions.size > MAX_FACT_SESSIONS)
    .map(group => ({ day: group.fact.day, sessions: group.sessions.size })).sort((a, b) => a.day.localeCompare(b.day) || b.sessions - a.sessions);
  if (overBound.length) throw new WorkspaceFactsOverSessionBound(overBound);
  const facts: WorkspaceFact[] = [];
  for (const [key, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const fact = group.fact;
    fact.sessionCount = String(group.sessions.size);
    fact.sessionRefs = [...group.sessions].sort();
    fact.sessionsHash = workspaceDomainHash("tilden:local-session-identities:v1", fact.sessionRefs);
    for (const name of Object.keys(group.tokens) as (keyof WorkspaceTokens)[]) {
      fact.tokens[name] = group.tokens[name]?.toString() ?? null;
      if (fact.tokens[name] === null) incompleteComponents++;
    }
    const prior = previous[key];
    if (prior && prior.contentHash === workspaceFactContentHash(fact)) continue;
    if (prior && !UINT.test(prior.revision)) throw Error("Local fact revision is invalid.");
    fact.factRevision = prior ? String(BigInt(prior.revision) + 1n) : "1";
    if (!UINT.test(fact.factRevision)) throw Error("Local fact revision exceeds its bound.");
    facts.push(fact);
  }
  return { facts, excludedCalls, incompleteComponents, reasons: [...reasons.keys()].sort(),
    ...(excludedCalls ? { excludedByReason: Object.fromEntries([...reasons].sort(([a], [b]) => a.localeCompare(b))) } : {}) };
}

/** A key this version does not know. Refused like any other bad shape; named apart so a state file can say a newer aibill wrote it. */
class WorkspaceUnknownKey extends Error {}
function exactKeys(value: unknown, keys: string[], optional: string[] = []): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Workspace state or receipt has an invalid shape.");
  const present = Object.keys(value), allowed = new Set([...keys, ...optional]);
  if (present.some(key => !allowed.has(key))) throw new WorkspaceUnknownKey("Workspace state or receipt has an invalid shape.");
  if (keys.some(key => !present.includes(key))) throw Error("Workspace state or receipt has an invalid shape.");
}
function bytes(value: unknown, count: number): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value) && Buffer.from(value, "base64url").length === count
    && Buffer.from(value, "base64url").toString("base64url") === value;
}
function validateFact(fact: WorkspaceFact): void {
  exactKeys(fact, ["day", "agent", "provider", "model", "projectName", "directoryRef", "apiKeyRef", "workspaceRef", "sessionCount", "sessionRefs", "tokens", "sessionsHash", "factRevision"]);
  exactKeys(fact.tokens, ["uncachedInputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"]);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fact.day) || utcDay(`${fact.day}T00:00:00.000Z`) !== fact.day
    || !["claude-code", "codex"].includes(fact.agent) || fact.provider !== (fact.agent === "claude-code" ? "anthropic" : "openai")
    || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(fact.model) || !HASH.test(fact.directoryRef)
    || fact.apiKeyRef !== null || fact.workspaceRef !== null || !UINT.test(fact.sessionCount) || fact.sessionCount === "0"
    || !Array.isArray(fact.sessionRefs) || fact.sessionRefs.length < 1 || fact.sessionRefs.length > MAX_FACT_SESSIONS
    || fact.sessionRefs.some((value, index) => !HASH.test(value) || index > 0 && value <= fact.sessionRefs[index - 1]!)
    || fact.sessionCount !== String(fact.sessionRefs.length)
    || workspaceDomainHash("tilden:local-session-identities:v1", fact.sessionRefs) !== fact.sessionsHash
    || !HASH.test(fact.sessionsHash) || !UINT.test(fact.factRevision)
    || Object.values(fact.tokens).some(value => value !== null && (typeof value !== "string" || !UINT.test(value)))
    || fact.projectName !== null && (typeof fact.projectName !== "string" || !fact.projectName.length || fact.projectName.length > 120
      || /[/\\\u0000-\u001f\u007f@]/.test(fact.projectName) || [".", ".."].includes(fact.projectName)))
    throw Error("Workspace fact shape is invalid.");
}
const PLAN_TIER_IDS = new Set<string>(AGENT_PLAN_TIER_IDS), PLAN_SOURCES = new Set<string>(AGENT_PLAN_FACT_SOURCES);
function validateAgentPlanFact(fact: WorkspaceAgentPlanFact): void {
  exactKeys(fact, ["kind", "agent", "tier", "tierRaw", "source", "observedAt", "activeUntil"]);
  const family = fact.agent === "claude_code" ? "claude_" : "chatgpt_", file = fact.agent === "claude_code" ? "claude_json." : "codex_auth.";
  if (fact.kind !== "agent_plan" || !["claude_code", "codex"].includes(fact.agent)
    || typeof fact.tier !== "string" || !PLAN_TIER_IDS.has(fact.tier) || fact.tier !== "unknown" && !fact.tier.startsWith(family)
    || typeof fact.tierRaw !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(fact.tierRaw)
    || typeof fact.source !== "string" || !PLAN_SOURCES.has(fact.source) || !fact.source.startsWith(file)
    || typeof fact.observedAt !== "string"
    || fact.activeUntil !== null && (typeof fact.activeUntil !== "string" || !/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(fact.activeUntil)))
    throw Error("Workspace agent plan fact shape is invalid.");
  utcDay(fact.observedAt);
  if (fact.activeUntil !== null) utcDay(fact.activeUntil);
}
const BILLING_VALUES = new Set<string>(AGENT_BILLING_VALUES), BILLING_REASONS = new Set<string>(AGENT_BILLING_REASONS);
const BILLING_READINGS = new Set<string>([...AGENT_BILLING_VALUES.filter(value => value !== "not_known"), "no_sign_in", "not_recognized", "no_answer", "claude_not_found"]);
/** Exactly the five keys, one of four words, and the one source this CLI reads that agent from: never free text. */
function validateAgentBillingFact(fact: WorkspaceAgentBillingFact): void {
  exactKeys(fact, ["kind", "agent", "billing", "source", "observedAt"]);
  if (fact.kind !== "agent_billing" || !["claude_code", "codex"].includes(fact.agent)
    || typeof fact.billing !== "string" || !BILLING_VALUES.has(fact.billing)
    || fact.source !== AGENT_BILLING_SOURCES[fact.agent] || typeof fact.observedAt !== "string"
    // The Workspace takes a cloud provider or a gateway from Claude Code's own answer only: no Codex source shows one.
    || fact.agent === "codex" && fact.billing === "cloud_or_gateway")
    throw Error("Workspace sign-in observation shape is invalid.");
  utcDay(fact.observedAt);
}
function validateEnvelopeFact(fact: WorkspaceEnvelopeFact): void {
  if (isWorkspaceAgentPlanFact(fact)) validateAgentPlanFact(fact);
  else if (isWorkspaceAgentBillingFact(fact)) validateAgentBillingFact(fact);
  else validateFact(fact);
}
function validateAcceptedBillings(accepted: WorkspaceAcceptedBillings): void {
  exactKeys(accepted, [], ["claude_code", "codex"]);
  for (const last of Object.values(accepted)) {
    exactKeys(last, ["billing", "sentAt", "words"]);
    if (typeof last.billing !== "string" || !BILLING_VALUES.has(last.billing) || typeof last.sentAt !== "string" || !Array.isArray(last.words)
      || last.words.length > BILLING_VALUES.size || new Set(last.words).size !== last.words.length
      || last.words.some(word => typeof word !== "string" || !BILLING_VALUES.has(word)) || !last.words.includes(last.billing))
      throw Error("Workspace accepted sign-in state is invalid.");
    utcDay(last.sentAt);
  }
}
function validateSignIn(signIn: WorkspaceSignInRecord): void {
  exactKeys(signIn, ["version", "deviceKeyId", "announced"], ["accepted", "kept", "reports"]);
  const invalid = () => Error("Workspace sign-in state is invalid.");
  if (signIn.version !== 1 || !REF.test(String(signIn.deviceKeyId)) || typeof signIn.announced !== "boolean") throw invalid();
  if (signIn.accepted !== undefined) validateAcceptedBillings(signIn.accepted);
  const word = (value: unknown) => typeof value === "string" && value !== "not_known" && BILLING_VALUES.has(value);
  if (signIn.kept !== undefined) {
    exactKeys(signIn.kept, [], ["path", "terminal", "standing"]);
    if (signIn.kept.standing !== undefined && signIn.kept.standing !== "no_sign_in" && !word(signIn.kept.standing)) throw invalid();
    if (signIn.kept.path !== undefined && (typeof signIn.kept.path !== "string" || !isAbsolute(signIn.kept.path) || signIn.kept.path.length > 4096)) throw invalid();
    const terminal = signIn.kept.terminal;
    if (terminal !== undefined) {
      exactKeys(terminal, ["state", "at"], ["word"]);
      if (terminal.state === "word" ? !word(terminal.word) : !["no_sign_in", "not_recognized"].includes(String(terminal.state)) || "word" in terminal) throw invalid();
      if (typeof terminal.at !== "string") throw invalid();
      utcDay(terminal.at);
    }
  }
  if (signIn.reports !== undefined) {
    if (!Array.isArray(signIn.reports) || signIn.reports.length > 2 || new Set(signIn.reports.map(report => report?.agent)).size !== signIn.reports.length) throw invalid();
    for (const report of signIn.reports) {
      exactKeys(report, ["agent", "billing", "at"], ["why", "standing", "terminal"]);
      if (!["claude_code", "codex"].includes(report.agent) || typeof report.billing !== "string" || !BILLING_VALUES.has(report.billing) || typeof report.at !== "string"
        || (report.why !== undefined) !== (report.billing === "not_known") || report.why !== undefined && !BILLING_REASONS.has(String(report.why))
        || report.standing !== undefined && !BILLING_READINGS.has(String(report.standing))) throw invalid();
      utcDay(report.at);
      if (report.terminal !== undefined) {
        exactKeys(report.terminal, ["reading", "at"]);
        if (!BILLING_READINGS.has(String(report.terminal.reading)) || typeof report.terminal.at !== "string") throw invalid();
        utcDay(report.terminal.at);
      }
    }
  }
}
function validateAcceptedPlans(plans: WorkspaceAcceptedPlans): void {
  exactKeys(plans, [], ["claude_code", "codex"]);
  for (const plan of Object.values(plans)) {
    exactKeys(plan, ["tier", "tierRaw", "sentAt"]);
    if (typeof plan.tier !== "string" || !PLAN_TIER_IDS.has(plan.tier) || typeof plan.tierRaw !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(plan.tierRaw) || typeof plan.sentAt !== "string")
      throw Error("Workspace accepted plan state is invalid.");
    utcDay(plan.sentAt);
  }
}
function validateFactNames(names: WorkspaceFactNames): void {
  if (!names || typeof names !== "object" || Array.isArray(names)) throw Error("Workspace fact name state is invalid.");
  for (const [directoryRef, used] of Object.entries(names))
    if (!HASH.test(directoryRef) || !Array.isArray(used) || !used.length
      || used.some(name => name !== null && (typeof name !== "string" || factProjectName(name) !== name))) throw Error("Workspace fact name state is invalid.");
}
function validateKeptPlaces(kept: WorkspaceCodexKeptPlaces): void {
  exactKeys(kept, ["from", "to", "places"]);
  const day = (value: unknown) => {
    try { return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && utcDay(`${value}T00:00:00.000Z`) === value; } catch { return false; }
  };
  if (!day(kept.from) || !day(kept.to) || kept.from > kept.to || !Array.isArray(kept.places)
    || kept.places.some(place => typeof place !== "string" || !HASH.test(place)) || new Set(kept.places).size !== kept.places.length)
    throw Error("Workspace kept place state is invalid.");
}
/**
 * The tier sources the Workspace accepts today. Core also reads a Claude Team
 * or Enterprise organization's type, a source the Workspace still refuses as
 * `invalid`. Beside session facts that refusal would retain the whole batch and
 * halt this machine's pushes, so such a fact stays on the machine until the
 * Workspace accepts the source; the other agent's tier is unaffected.
 */
const WORKSPACE_ACCEPTED_PLAN_SOURCES = new Set<string>(["claude_json.oauthAccount.organizationRateLimitTier", "codex_auth.id_token.chatgpt_plan_type"]);
/** Of the organizations that source reports, the ones this CLI can call a seat; any other type normalizes to `unknown` and names none. */
const CLAUDE_ORGANIZATION_SEAT_TIERS = new Set<string>(["claude_team", "claude_enterprise"]);
function validateEnvelope(envelope: WorkspaceEnvelope, device: WorkspaceDevice): void {
  exactKeys(envelope, ["schemaVersion", "deviceGrantId", "grantRevision", "deviceKeyId", "sequence", "nonce", "batchId", "idempotencyKey", "generatedAt", "facts", "manifestHash", "signature"]);
  exactKeys(envelope.signature, ["algorithm", "canonicalization", "value"]);
  utcDay(envelope.generatedAt);
  if (envelope.schemaVersion !== "1" || envelope.deviceGrantId !== device.grantId || envelope.deviceKeyId !== device.keyId
    || envelope.grantRevision !== device.grantRevision || !UINT.test(envelope.sequence)
    || envelope.sequence !== String(BigInt(device.sequence) + 1n) || !bytes(envelope.nonce, 16)
    || !REF.test(envelope.batchId) || !REF.test(envelope.idempotencyKey) || !HASH.test(envelope.manifestHash)
    || !Array.isArray(envelope.facts) || envelope.facts.length < 1 || envelope.facts.length > MAX_FACTS
    || envelope.signature.algorithm !== "ed25519" || envelope.signature.canonicalization !== "jcs-v1" || !bytes(envelope.signature.value, 64))
    throw Error("Workspace envelope shape is invalid.");
  envelope.facts.forEach(validateEnvelopeFact);
  if (new Set(envelope.facts.map(fact => envelopeFactKey(fact, envelope.deviceKeyId))).size !== envelope.facts.length) throw Error("Duplicate Workspace fact key.");
  const { signature, manifestHash, ...body } = envelope;
  if (workspaceDomainHash("tilden:local-session-facts-manifest:v1", body) !== manifestHash
    || !verify(null, Buffer.from(workspaceCanonicalJson({ ...body, manifestHash })), createPublicKey(device.privateKeyPem), Buffer.from(signature.value, "base64url"))
    || Buffer.byteLength(workspaceCanonicalJson(envelope)) > MAX_BYTES) throw Error("Workspace envelope binding is invalid.");
}
function validateDevice(device: WorkspaceDevice): void {
  exactKeys(device, ["origin", "grantId", "keyId", "grantRevision", "connectionEpoch", "token", "privateKeyPem", "sequence", "collectionNotBefore", "authorityStartsAt", "expiresAt"]);
  [device.collectionNotBefore, device.authorityStartsAt, device.expiresAt].forEach(utcDay);
  if (device.origin !== WORKSPACE_ORIGIN || !REF.test(device.grantId) || !REF.test(device.keyId)
    || !UINT.test(device.grantRevision) || !UINT.test(device.connectionEpoch) || !UINT.test(device.sequence)
    || !bytes(device.token, 32) || typeof device.privateKeyPem !== "string" || device.privateKeyPem.length > 2048
    || device.authorityStartsAt > device.collectionNotBefore || device.collectionNotBefore >= device.expiresAt
    || createPrivateKey(device.privateKeyPem).asymmetricKeyType !== "ed25519") throw Error("Workspace device state is invalid.");
}
function signWorkspaceEnvelope(device: WorkspaceDevice, facts: WorkspaceEnvelopeFact[], generatedAt: string): WorkspaceEnvelope {
  const sequence = String(BigInt(device.sequence) + 1n);
  if (!UINT.test(sequence)) throw Error("Workspace sequence exceeds its bound.");
  const body = { schemaVersion: "1" as const, deviceGrantId: device.grantId, grantRevision: device.grantRevision, deviceKeyId: device.keyId,
    sequence, nonce: randomBytes(16).toString("base64url"), batchId: `oref_${randomBytes(32).toString("base64url")}`,
    idempotencyKey: `oref_${randomBytes(32).toString("base64url")}`, generatedAt, facts };
  const unsigned = { ...body, manifestHash: workspaceDomainHash("tilden:local-session-facts-manifest:v1", body) };
  return { ...unsigned, signature: { algorithm: "ed25519", canonicalization: "jcs-v1",
    value: sign(null, Buffer.from(workspaceCanonicalJson(unsigned)), device.privateKeyPem).toString("base64url") } };
}
/** Session facts, plan facts, or both; signed and bound the same way whichever it holds. */
export function buildWorkspaceEnvelope(device: WorkspaceDevice, facts: WorkspaceEnvelopeFact[], generatedAt: string): WorkspaceEnvelope {
  validateDevice(device); utcDay(generatedAt); facts.forEach(validateEnvelopeFact);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(generatedAt) || facts.length < 1 || facts.length > MAX_FACTS)
    throw Error("Workspace envelope bounds are invalid.");
  const envelope = signWorkspaceEnvelope(device, facts, generatedAt);
  if (Buffer.byteLength(workspaceCanonicalJson(envelope)) > MAX_BYTES) throw Error("Workspace envelope exceeds its byte bound.");
  validateEnvelope(envelope, device);
  return envelope;
}
/**
 * The session facts one batch has room for, beside the tier facts: at most MAX_FACTS of them, and at most MAX_BYTES once
 * signed, the bound the Workspace also holds a batch to. Whole days, oldest first. Workspace reads what it holds of a day
 * as that day, with nothing to mark a part, so a batch stops at the last day it can carry whole: the days that wait are
 * absent, not short, and fewer leave the window while they wait. A first day with more than the batch can carry goes in part,
 * and `partDay` names it. The rest wait for the next preview: the ledger moves on the ACCEPT, so each accepted batch leaves less.
 * A batch's ids and signature have fixed lengths, so the bytes counted here are the bytes sent, and any one fact fits: a
 * fact's session identities are bounded far below this.
 */
function sessionFactsThatFit(device: WorkspaceDevice, facts: readonly WorkspaceFact[], plans: (WorkspaceAgentPlanFact | WorkspaceAgentBillingFact)[], generatedAt: string): { fitted: WorkspaceFact[]; partDay?: string } {
  const ordered = [...facts].sort((a, b) => a.day.localeCompare(b.day));
  let size = Buffer.byteLength(workspaceCanonicalJson(signWorkspaceEnvelope(device, plans, generatedAt)));
  const room: WorkspaceFact[] = [];
  for (const fact of ordered) {
    const grown = size + Buffer.byteLength(workspaceCanonicalJson(fact)) + (room.length + plans.length > 0 ? 1 : 0);
    if (room.length + plans.length >= MAX_FACTS || grown > MAX_BYTES) break;
    room.push(fact);
    size = grown;
  }
  if (room.length === ordered.length) return { fitted: room };
  const cut = ordered[room.length]!.day, whole = room.filter(fact => fact.day !== cut);
  return whole.length ? { fitted: whole } : { fitted: room, partDay: cut };
}

const noFollow = constants.O_NOFOLLOW ?? 0;
const missing = (error: unknown) => error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT";
async function privateDirectory(home: string, create: boolean): Promise<string> {
  const canonicalHome = await realpath(resolve(home)), path = join(canonicalHome, ".aibill");
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || process.getuid && info.uid !== process.getuid())
    throw Error("Workspace private directory is unavailable.");
  return path;
}
/**
 * A private state file that carries keys this version does not know: a newer aibill wrote it, and a stale
 * npx cache is the usual way to meet this. It is refused as any unknown key is, and left exactly as it is.
 */
export class WorkspaceStateFromNewerCli extends Error {
  constructor() { super("Workspace state was written by a newer aibill; it was not changed."); }
}
async function readState(path: string): Promise<WorkspaceState | null> {
  let file;
  try { file = await open(join(path, STATE_FILE), constants.O_RDONLY | noFollow); }
  catch (error) { if (missing(error)) return null; throw Error("Workspace state could not be opened safely."); }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077 || info.size > MAX_STATE_BYTES || process.getuid && info.uid !== process.getuid())
      throw Error("Workspace state is not a private regular file.");
    const state = JSON.parse(await file.readFile("utf8")) as WorkspaceState;
    exactKeys(state, ["version", "device", "facts", "pending", "lastAcceptedAt", "disconnect"], ["capabilities", "agentPlansAccepted", "factNames", "codexKeptPlaces"]);
    if (state.version !== 1 || !state.facts || typeof state.facts !== "object" || Array.isArray(state.facts)) throw Error("Workspace state is invalid.");
    validateDevice(state.device);
    if (state.capabilities !== undefined) {
      exactKeys(state.capabilities, ["agentPlanFacts"]);
      if (typeof state.capabilities.agentPlanFacts !== "boolean") throw Error("Workspace capability state is invalid.");
    }
    if (state.agentPlansAccepted !== undefined) validateAcceptedPlans(state.agentPlansAccepted);
    if (state.factNames !== undefined) validateFactNames(state.factNames);
    if (state.codexKeptPlaces !== undefined) validateKeptPlaces(state.codexKeptPlaces);
    if (state.lastAcceptedAt !== null) utcDay(state.lastAcceptedAt);
    for (const [key, value] of Object.entries(state.facts)) {
      exactKeys(value, ["revision", "contentHash"]);
      if (!HASH.test(key) || !UINT.test(value.revision) || !HASH.test(value.contentHash)) throw Error("Workspace fact state is invalid.");
    }
    if (state.pending) {
      exactKeys(state.pending, ["envelope", "state", "refusal"]);
      if (!["ready", "uncertain", "refused"].includes(state.pending.state)) throw Error("Workspace pending state is invalid.");
      if (state.pending.state === "refused" ? !["invalid", "conflict", "stale", "expired"].includes(String(state.pending.refusal)) : state.pending.refusal !== null)
        throw Error("Workspace refusal state is invalid.");
      validateEnvelope(state.pending.envelope, state.device);
    }
    if (state.disconnect !== null) {
      exactKeys(state.disconnect, ["state", "requestId", "revokedAt"]);
      if (!["uncertain", "revoked"].includes(state.disconnect.state) || !REF.test(state.disconnect.requestId)
        || (state.disconnect.state === "uncertain" ? state.disconnect.revokedAt !== null : typeof state.disconnect.revokedAt !== "string"))
        throw Error("Workspace disconnect state is invalid.");
      if (state.disconnect.revokedAt !== null) utcDay(state.disconnect.revokedAt);
    }
    return state;
  } catch (error) {
    if (error instanceof WorkspaceUnknownKey) throw new WorkspaceStateFromNewerCli();
    throw Error("Workspace state is unreadable or invalid; it was not reset.");
  }
  finally { await file.close(); }
}
async function atomicState(path: string, state: WorkspaceState): Promise<void> {
  return atomicPrivateJson(path, STATE_FILE, state as unknown as Json);
}
/**
 * The sign-in record for this pairing. A file that is absent, not private, not this CLI's shape, or written for
 * another device key reads as empty: nothing was announced, nothing accepted, nothing kept. It is never an error,
 * because nothing rests on it but whether an observation is offered.
 */
async function readSignIn(path: string, deviceKeyId: string): Promise<WorkspaceSignIn> {
  const empty: WorkspaceSignIn = { announced: false };
  let file;
  try { file = await open(join(path, SIGN_IN_FILE), constants.O_RDONLY | noFollow); } catch { return empty; }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077 || info.size > 65536 || process.getuid && info.uid !== process.getuid()) return empty;
    const record = JSON.parse(await file.readFile("utf8")) as WorkspaceSignInRecord;
    validateSignIn(record);
    if (record.deviceKeyId !== deviceKeyId) return empty;
    const { version: _version, deviceKeyId: _device, ...signIn } = record;
    return signIn;
  } catch { return empty; }
  finally { await file.close(); }
}
/** Written under the pairing record's lock. A record that would not read back is not written. */
async function saveSignIn(path: string, deviceKeyId: string, signIn: WorkspaceSignIn): Promise<void> {
  const record: WorkspaceSignInRecord = { version: 1, deviceKeyId, announced: signIn.announced,
    ...(signIn.accepted && Object.keys(signIn.accepted).length ? { accepted: signIn.accepted } : {}),
    ...(signIn.kept && Object.keys(signIn.kept).length ? { kept: signIn.kept } : {}), ...(signIn.reports?.length ? { reports: signIn.reports } : {}) };
  validateSignIn(record);
  await atomicPrivateJson(path, SIGN_IN_FILE, record as unknown as Json);
}
async function atomicPrivateJson(path: string, name: string, value: Json): Promise<void> {
  const serialized = `${workspaceCanonicalJson(value)}\n`;
  if (Buffer.byteLength(serialized) > MAX_STATE_BYTES) throw Error("Workspace state exceeds its byte bound.");
  const temporary = join(path, `.workspace-device-${randomBytes(16).toString("hex")}.tmp`);
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
  try {
    await handle.writeFile(serialized); await handle.sync(); await handle.close();
    await rename(temporary, join(path, name));
    const directory = await open(path, constants.O_RDONLY | noFollow);
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await handle.close().catch(() => undefined); await unlink(temporary).catch(error => { if (!missing(error)) throw error; }); }
}
/**
 * Another Workspace command holds the lock, or one left it and this command cannot tell that its process is gone: a
 * lock with no owner written (a CLI before this one, or a kill before the write), another host, or a pid now in use.
 */
export class WorkspaceStateLocked extends Error {
  constructor() { super("Workspace state is locked. Do not remove a lock while another Workspace command is running."); }
}
const lockHost = () => hostname().replace(/\s+/g, "-");
/** What a lock names as its holder, or null if it names none this CLI can trust. */
async function lockOwner(path: string): Promise<{ pid: number; host: string } | null> {
  let handle: FileHandle;
  try { handle = await open(join(path, LOCK_FILE), constants.O_RDONLY | noFollow); } catch { return null; }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077 || info.size > 512 || process.getuid && info.uid !== process.getuid()) return null;
    const match = /^([1-9][0-9]{0,9}) ([^\n]{1,255})\n$/.exec(await handle.readFile("utf8"));
    return match ? { pid: Number(match[1]), host: match[2]! } : null;
  } catch { return null; }
  finally { await handle.close(); }
}
/** Only an answer that no such process exists on this host counts: a pid in use by anything, or owned by anyone, keeps the lock. */
function lockAbandoned(owner: { pid: number; host: string } | null): boolean {
  if (!owner || owner.host !== lockHost()) return false;
  try { process.kill(owner.pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}
/**
 * Removes a lock whose holder is gone. A kill leaves its lock behind: a closed terminal or a dropped SSH session is
 * enough, and what it left in the state file is safe, because a batch is marked uncertain before it is sent. The gate
 * is why two commands reclaiming at once cannot each remove the lock the other just took: only its holder checks and
 * removes. A command killed inside the gate leaves it, and reclaiming stops until the person deletes the lock by hand; the
 * next command to take a free lock then clears the gate.
 */
async function reclaimAbandonedLock(path: string): Promise<boolean> {
  if (!lockAbandoned(await lockOwner(path))) return false;
  const gate = join(path, LOCK_RECLAIM_GATE);
  try { await mkdir(gate, { mode: 0o700 }); } catch { return false; }
  try {
    if (!lockAbandoned(await lockOwner(path))) return false;
    await unlink(join(path, LOCK_FILE));
    return true;
  } catch { return false; }
  finally { await rmdir(gate).catch(() => undefined); }
}
async function takeLock(path: string): Promise<FileHandle> {
  const create = () => open(join(path, LOCK_FILE), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
  const held = (error: unknown) => (error as NodeJS.ErrnoException).code === "EEXIST";
  try {
    const lock = await create();
    // With the lock absent, no reclaim can be between its check and its removal, so a gate here is one a kill left shut.
    await rmdir(join(path, LOCK_RECLAIM_GATE)).catch(() => undefined);
    return lock;
  } catch (error) { if (!held(error)) throw Error("Workspace lock could not be created."); }
  if (!await reclaimAbandonedLock(path)) throw new WorkspaceStateLocked();
  try { return await create(); }
  catch (error) { if (held(error)) throw new WorkspaceStateLocked(); throw Error("Workspace lock could not be created."); }
}
/**
 * Whether a command other than status would stop on the lock now. A lock whose process is gone is not reported: the
 * next command reclaims it. Reads the lock only.
 */
export async function workspaceLockBlocks(home = homedir()): Promise<boolean> {
  let path: string;
  try { path = await privateDirectory(home, false); } catch { return false; }
  const present = (name: string) => lstat(join(path, name)).then(() => true, () => false);
  return await present(LOCK_FILE) && (!lockAbandoned(await lockOwner(path)) || await present(LOCK_RECLAIM_GATE));
}
async function withState<T>(home: string, callback: (state: WorkspaceState | null, save: (state: WorkspaceState) => Promise<void>, path: string) => Promise<T>): Promise<T> {
  const path = await privateDirectory(home, true), directory = await lstat(path);
  const lock = await takeLock(path);
  const identity = await lock.stat();
  try {
    await lock.writeFile(`${process.pid} ${lockHost()}\n`);
    return await callback(await readState(path), async state => {
      const current = await lstat(path);
      if (current.dev !== directory.dev || current.ino !== directory.ino || current.isSymbolicLink()) throw Error("Workspace state directory changed.");
      await atomicState(path, state);
    }, path);
  } finally {
    await lock.close();
    const current = await lstat(join(path, LOCK_FILE)).catch(() => null);
    if (current?.dev === identity.dev && current.ino === identity.ino) await unlink(join(path, LOCK_FILE));
  }
}

export type WorkspaceStatus = { state: "not_connected" } | {
  state: "enrollment_pending"; enrollment: "prepared" | "exchange_uncertain"; requestId: string;
  /** "1" is the administrator-prepared kind: only `connect --prepared --restart` replaces it with a request of the same kind. */
  schemaVersion: WorkspaceEnrollmentRequest["schemaVersion"];
} | {
  state: "connected"; origin: string; collectionNotBefore: string; authorityStartsAt: string; expiresAt: string; lastAcceptedAt: string | null; acknowledgedFacts: number;
  disconnect: "uncertain" | "revoked" | null; capabilities: WorkspaceCapabilities; agentPlansAccepted: WorkspaceAcceptedPlans;
  /** What this machine keeps about the sign-in observation; `announced` is false until an accepted push says the Workspace takes it. */
  signIn: WorkspaceSignIn;
  pending: null | { state: WorkspacePending["state"]; factCount: number; generatedAt: string; refusal: WorkspacePending["refusal"]; sessionFactDays: string[] };
};
/**
 * Start of the UTC lookback window a workspace push reads: the first day of the previous
 * UTC calendar month (up to 62 days), clamped forward to the grant's authorized start when
 * that start is more recent so a push never scans days the grant cannot accept.
 */
export function workspacePushWindowStart(nowIso: string, grant?: { collectionNotBefore?: string; authorityStartsAt?: string }): string {
  const date = new Date(nowIso);
  const priorMonthStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1)).toISOString();
  const bounds = [priorMonthStart, grant?.collectionNotBefore, grant?.authorityStartsAt]
    .filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)));
  return bounds.reduce((latest, candidate) => Date.parse(candidate) > Date.parse(latest) ? candidate : latest);
}
/** First UTC date (`YYYY-MM-DD`) on which `day` has left the current-and-previous-month push window. */
export function workspacePushDayClearsAt(day: string): string {
  const [year, month] = day.split("-").map(Number);
  return new Date(Date.UTC(year!, month! + 1, 1)).toISOString().slice(0, 10);
}
function sessionFactDays(envelope: WorkspaceEnvelope): string[] {
  return [...new Set(envelope.facts.filter(isWorkspaceSessionFact).map(fact => fact.day))].sort();
}
/**
 * The unknown token components in these session facts. The consent preview counts the batch it shows: a fact the
 * Workspace already holds unchanged, or one waiting for a later batch, is not part of what a yes sends.
 */
function missingTokenComponents(facts: readonly WorkspaceFact[]): number {
  return facts.reduce((count, fact) => count + Object.values(fact.tokens).filter(value => value === null).length, 0);
}
/** Reads only the private pairing record; never logs, a provider, or the Workspace. */
export async function workspaceStatus(home = homedir()): Promise<WorkspaceStatus> {
  let path: string;
  try { path = await privateDirectory(home, false); } catch (error) { if (missing(error)) return { state: "not_connected" }; throw error; }
  const state = await readState(path);
  if (!state) {
    const enrollment = await readEnrollment(path);
    return enrollment ? { state: "enrollment_pending", enrollment: enrollment.state, requestId: enrollment.request.requestId,
      schemaVersion: enrollment.request.schemaVersion }
      : { state: "not_connected" };
  }
  return { state: "connected", origin: state.device.origin, collectionNotBefore: state.device.collectionNotBefore,
    authorityStartsAt: state.device.authorityStartsAt, expiresAt: state.device.expiresAt, lastAcceptedAt: state.lastAcceptedAt,
    acknowledgedFacts: Object.keys(state.facts).length, disconnect: state.disconnect?.state ?? null,
    capabilities: state.capabilities ?? { agentPlanFacts: false }, agentPlansAccepted: state.agentPlansAccepted ?? {},
    signIn: await readSignIn(path, state.device.keyId),
    pending: state.pending ? { state: state.pending.state,
      factCount: state.pending.envelope.facts.length, generatedAt: state.pending.envelope.generatedAt, refusal: state.pending.refusal,
      sessionFactDays: sessionFactDays(state.pending.envelope) } : null };
}

/** Non-secret identity for local standing consent; replacing/revising a grant invalidates it. */
export async function workspaceScheduleBinding(home = homedir()): Promise<string | null> {
  const path = await privateDirectory(home, false);
  const state = await readState(path);
  if (!state || state.disconnect) return null;
  const { origin, grantId, keyId, grantRevision, connectionEpoch, collectionNotBefore, authorityStartsAt, expiresAt } = state.device;
  return workspaceDomainHash("tilden:workspace-schedule:v1", { origin, grantId, keyId, grantRevision, connectionEpoch, collectionNotBefore, authorityStartsAt, expiresAt });
}

/** SQL's age limit: a batch signed longer ago than this is refused as `expired` unless the Workspace already holds it. */
export const WORKSPACE_BATCH_MAX_AGE_MS = 10 * 60 * 1000;
/** Response headers travel lower-cased, as Node delivers them; tests may omit them. */
export type WorkspaceTransportResult = { status: number; body: unknown; headers?: Record<string, string | string[] | undefined> };
/** The Workspace advertises what it accepts on every ACCEPT in this header, never in the receipt body a released CLI checks strictly. */
export const WORKSPACE_PUSH_CAPABILITIES_HEADER = "x-tilden-push-capabilities";
export type WorkspaceTransport = (path: typeof WORKSPACE_FACTS_PATH, payload: string, token: string) => Promise<WorkspaceTransportResult>;
/** HTTPS native transport avoids browser Origin/Sec-Fetch headers and never follows redirects. */
export const workspaceTransport: WorkspaceTransport = (path, payload, token) => workspaceNativeRequest(path, payload, token);
export const WORKSPACE_DISCONNECT_PATH = "/api/workspace/machines/disconnect";
export type WorkspaceDisconnectTransport = (payload: string, token: string) => Promise<WorkspaceTransportResult>;
export const workspaceDisconnectTransport: WorkspaceDisconnectTransport = (payload, token) => workspaceNativeRequest(WORKSPACE_DISCONNECT_PATH, payload, token);
export const WORKSPACE_EXCHANGE_PATH = "/api/workspace/device-enrollment/exchange";
export type WorkspaceExchangeTransport = (payload: string) => Promise<WorkspaceTransportResult>;
export const workspaceExchangeTransport: WorkspaceExchangeTransport = payload => workspaceNativeRequest(WORKSPACE_EXCHANGE_PATH, payload);
function workspaceNativeRequest(path: string, payload: string, token?: string): Promise<WorkspaceTransportResult> {
 return new Promise((resolveResult, reject) => {
  if (![WORKSPACE_FACTS_PATH, WORKSPACE_EXCHANGE_PATH, WORKSPACE_DISCONNECT_PATH].includes(path) || Buffer.byteLength(payload) > MAX_BYTES
    || (path !== WORKSPACE_EXCHANGE_PATH ? !bytes(token, 32) : token !== undefined)) {
    reject(Error("Workspace request is invalid.")); return;
  }
  let settled = false;
  const finish = (error?: Error, result?: WorkspaceTransportResult) => {
    if (settled) return; settled = true; clearTimeout(timer);
    if (error) reject(error); else resolveResult(result!);
  };
  const request = httpsRequest(`${WORKSPACE_ORIGIN}${path}`, { method: "POST", headers: {
    "content-type": "application/json", "content-length": Buffer.byteLength(payload), ...(token ? { authorization: `Device ${token}` } : {}),
  } }, response => {
    const parts: Buffer[] = []; let size = 0;
    response.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) { response.destroy(); request.destroy(); finish(Error("Workspace response exceeded its bound.")); }
      else parts.push(chunk);
    });
    response.on("error", () => finish(Error("Workspace response was interrupted.")));
    response.on("end", () => {
      if (settled) return;
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) { finish(Error("Workspace redirect refused.")); return; }
      try { finish(undefined, { status, body: JSON.parse(Buffer.concat(parts).toString("utf8")), headers: response.headers }); }
      catch { finish(Error("Workspace response was not valid JSON.")); }
    });
  });
  const timer = setTimeout(() => { request.destroy(); finish(Error("Workspace request timed out; its outcome is unknown.")); }, 30000);
  request.on("error", () => finish(Error("Workspace request failed; its outcome is unknown.")));
  request.end(payload);
 });
}

type WorkspacePlanFactOptions = {
  generatedAt: string;
  confirm: (exactPayload: string, coverage: WorkspaceAggregate) => Promise<boolean>;
  /**
   * Reads this machine's subscription tier per agent. Called only when the
   * Workspace announced `agentPlanFacts` on its last ACCEPT, the opt-out is not
   * set, and no batch is retained. Fails open: a reader that throws, or a fact
   * this CLI would refuse to sign, leaves that tier out of the batch.
   */
  readAgentPlanFacts?: () => Promise<readonly WorkspaceAgentPlanFact[]>;
  /**
   * AIBILL_NO_PLAN_TIER: read no plan facts into a new envelope, and drop a retained
   * batch of tier facts alone without asking. A retained batch that holds session
   * facts is never rebuilt: it was dispatched once, the Workspace may hold it, and
   * only the identical resend reconciles through the replay receipt.
   */
  planFactsOptOut?: boolean;
  /**
   * Reads how each coding agent on this machine is signed in, given what an earlier push from a terminal kept. Called
   * only when the Workspace announced `agentBillingFacts` on its last ACCEPT, the opt-out is not set, and no batch is
   * retained. Fails open: a reader that throws, or an observation this CLI would refuse to sign, sends none.
   */
  readAgentBillingFacts?: (kept: KeptClaudeSignIn | undefined) => Promise<AgentBillingReading>;
};
/**
 * The sign-in observations this push may offer, and what Workspace has accepted of them. What a terminal read stays on
 * this machine whatever becomes of the batch: the daily sync has no terminal to read it from, so it is saved at once.
 */
async function offerableBillingFacts(path: string, state: WorkspaceState, options: WorkspacePlanFactOptions):
  Promise<{ facts: WorkspaceAgentBillingFact[]; reports: AgentBillingReport[]; accepted: WorkspaceAcceptedBillings | undefined }> {
  const none = { facts: [], reports: [], accepted: undefined };
  if (options.planFactsOptOut || !options.readAgentBillingFacts) return none;
  const signIn = await readSignIn(path, state.device.keyId);
  // Capability gating, as for the tier: a Workspace that has not announced agentBillingFacts gets none, and nothing is read or run for it.
  if (!signIn.announced) return none;
  let read: AgentBillingReading;
  try { read = await options.readAgentBillingFacts(signIn.kept); } catch { return none; }
  const facts = (["claude_code", "codex"] as const).flatMap(agent => read.facts.filter(fact => fact.agent === agent).slice(0, 1)).filter(fact => {
    try { validateAgentBillingFact(fact); return true; } catch { return false; }
  });
  const next: WorkspaceSignIn = { ...signIn, kept: read.kept ?? signIn.kept, reports: [...read.reports] };
  // A reading this CLI would not write is not kept, and what it read is still offered.
  try { await saveSignIn(path, state.device.keyId, next); } catch { return { facts, reports: [], accepted: signIn.accepted }; }
  return { facts, reports: next.reports ?? [], accepted: signIn.accepted };
}
/** A word the Workspace has accepted from this machine for that agent rides beside session facts; any other goes alone first. */
function billingFactsThatRide(facts: readonly WorkspaceAgentBillingFact[], accepted: WorkspaceAcceptedBillings | undefined): WorkspaceAgentBillingFact[] {
  return facts.filter(fact => accepted?.[fact.agent]?.words.includes(fact.billing));
}
/** Alone when never accepted, changed, or due again: a change is dated when it is seen, and a run of one reading stays inside the Workspace's retention. */
function agentBillingFactsDue(facts: readonly WorkspaceAgentBillingFact[], accepted: WorkspaceAcceptedBillings | undefined, now: string): WorkspaceAgentBillingFact[] {
  return facts.filter(fact => {
    const last = accepted?.[fact.agent];
    return !last || last.billing !== fact.billing || Date.parse(now) - Date.parse(last.sentAt) > WORKSPACE_PLAN_REFRESH_DAYS * 86400000;
  });
}
/** A reader that threw says nothing about the seat, so it names no tier as no longer reported. */
async function offerablePlanFacts(state: WorkspaceState, options: WorkspacePlanFactOptions): Promise<{ facts: WorkspaceAgentPlanFact[]; unreported: WorkspaceUnreportedPlan[] }> {
  // Capability gating: a Workspace that has not announced agentPlanFacts on an ACCEPT gets none, and no sign-in file is read for it.
  if (state.capabilities?.agentPlanFacts !== true || options.planFactsOptOut || !options.readAgentPlanFacts) return { facts: [], unreported: [] };
  let read: readonly WorkspaceAgentPlanFact[];
  try { read = await options.readAgentPlanFacts(); } catch { return { facts: [], unreported: [] }; }
  const wellFormed = read.filter(fact => {
    try { validateAgentPlanFact(fact); return true; } catch { return false; }
  });
  const facts = wellFormed.filter(fact => WORKSPACE_ACCEPTED_PLAN_SOURCES.has(fact.source));
  const unreported = (["claude_code", "codex"] as const).flatMap(agent => {
    const last = state.agentPlansAccepted?.[agent];
    return last && !facts.some(fact => fact.agent === agent)
      ? [{ agent, tier: last.tier, sentAt: last.sentAt, held: wellFormed.some(fact => fact.agent === agent && CLAUDE_ORGANIZATION_SEAT_TIERS.has(fact.tier)) }] : [];
  });
  return { facts, unreported };
}
/**
 * A batch no longer retained: tier facts alone, or a batch refused as `expired`. The
 * local sequence moves past it. For tier facts alone, whatever answer this machine
 * saw, the Workspace may hold that batch, and a machine one sequence behind would have
 * its next batch refused and retained. The Workspace admits the gap this leaves when it
 * does not hold the batch. The fact ledger does not move, so session facts in a dropped
 * batch are rebuilt into the next one, under a new preview and a new consent.
 */
function withoutBatch(state: WorkspaceState, envelope: WorkspaceEnvelope): WorkspaceState {
  return { ...state, device: { ...state.device, sequence: envelope.sequence }, pending: null };
}
function agentPlanFactsDue(facts: readonly WorkspaceAgentPlanFact[], accepted: WorkspaceAcceptedPlans | undefined, now: string): boolean {
  return facts.some(fact => {
    const last = accepted?.[fact.agent];
    return !last || last.tier !== fact.tier || last.tierRaw !== fact.tierRaw
      || Date.parse(now) - Date.parse(last.sentAt) > WORKSPACE_PLAN_REFRESH_DAYS * 86400000;
  });
}
/**
 * A batch of tier facts and nothing else, offered only when the tier was never
 * accepted, changed, or is due a refresh. The same consent path as any batch,
 * and durable only after consent. Past the grant's end the Workspace answers
 * with no refusal a batch could be dropped on, so none is built: the push stops
 * before this at that point, and this holds for a follow-up that crosses the end.
 */
async function offerPlanOnlyBatch(path: string, state: WorkspaceState, save: (state: WorkspaceState) => Promise<void>, coverage: WorkspaceAggregate,
  options: WorkspacePlanFactOptions): Promise<{ state: "prepared" | "unchanged" | "cancelled"; coverage: WorkspaceAggregate }> {
  if (Date.parse(options.generatedAt) >= Date.parse(state.device.expiresAt)) return { state: "unchanged", coverage };
  if (state.capabilities?.agentPlanFacts !== true && !options.planFactsOptOut) coverage.tierAwaitsAnnouncement = true;
  const { facts: read, unreported } = await offerablePlanFacts(state, options);
  coverage.unreportedPlans = unreported;
  const plans = read.length && agentPlanFactsDue(read, state.agentPlansAccepted, options.generatedAt) ? read : [];
  const signIn = await offerableBillingFacts(path, state, options);
  if (signIn.reports.length) coverage.agentBillingReports = signIn.reports;
  const billing = agentBillingFactsDue(signIn.facts, signIn.accepted, options.generatedAt);
  if (!plans.length && !billing.length) return { state: "unchanged", coverage };
  if (plans.length) coverage.agentPlanFacts = plans;
  if (billing.length) coverage.agentBillingFacts = billing;
  const envelope = buildWorkspaceEnvelope(state.device, [...plans, ...billing], options.generatedAt);
  if (!await options.confirm(workspaceCanonicalJson(envelope), coverage)) return { state: "cancelled", coverage };
  await save({ ...state, pending: { envelope, state: "ready", refusal: null } });
  return { state: "prepared", coverage };
}
/**
 * The tier in the same command whose ACCEPT first announced the capability:
 * reads no local logs, and leaves the state as it found it unless consent is given.
 */
export async function prepareWorkspacePlanFacts(options: WorkspacePlanFactOptions & { home?: string }): Promise<{ state: "prepared" | "unchanged" | "cancelled"; coverage?: WorkspaceAggregate }> {
  return withState(options.home ?? homedir(), async (state, save, path) => {
    if (!state || state.disconnect || state.pending) return { state: "unchanged" };
    return offerPlanOnlyBatch(path, state, save, { facts: [], excludedCalls: 0, incompleteComponents: 0, reasons: [] }, options);
  });
}

/** Consent precedes durable preparation. A pending batch is never replaced with a fresh nonce. */
export async function prepareWorkspacePush(options: WorkspacePlanFactOptions & {
  home?: string; calls: readonly LocalAgentCall[];
  /** Finds a session folder's checkout; absent, facts keep the folder name. */
  resolveRepositoryRoot?: (directory: string) => string | undefined;
}): Promise<{ state: "prepared" | "pending" | "unchanged" | "cancelled" | "dropped"; coverage?: WorkspaceAggregate }> {
  return withState(options.home ?? homedir(), async (held, save, path) => {
    if (!held) throw Error("This machine is not connected to a Workspace.");
    if (held.disconnect) throw Error("Disconnect is pending or complete; no facts may be sent.");
    const heldExpired = held.pending?.state === "refused" && held.pending.refusal === "expired" ? held.pending.envelope : null;
    if (held.pending && !heldExpired) {
      const state = held, pending = held.pending;
      if (pending.state === "refused") return { state: "pending" };
      // A retained batch is resent exactly as signed, plan facts included: it may already
      // sit on the Workspace with its sequence, and only the identical envelope can be
      // reconciled by the replay receipt. It is never rebuilt. Beside session facts the
      // opt-out applies from the next new batch and a no leaves it retained, because the
      // session facts must reconcile. Tier facts alone have nothing to reconcile, so no
      // session fact waits on a yes: the opt-out and a no both drop them.
      const envelope = pending.envelope;
      const retainedFacts = envelope.facts.filter(isWorkspaceSessionFact);
      const coverage: WorkspaceAggregate = { facts: retainedFacts,
        excludedCalls: 0, incompleteComponents: missingTokenComponents(retainedFacts), reasons: ["retained_pending_batch"],
        agentPlanFacts: envelope.facts.filter(isWorkspaceAgentPlanFact),
        ...(envelope.facts.some(isWorkspaceAgentBillingFact) ? { agentBillingFacts: envelope.facts.filter(isWorkspaceAgentBillingFact) } : {}) };
      const planOnly = !envelope.facts.some(isWorkspaceSessionFact);
      if (!(planOnly && options.planFactsOptOut) && await options.confirm(workspaceCanonicalJson(envelope), coverage)) {
        // Explicit consent permits only the identical retained envelope to be attempted again.
        if (pending.state === "uncertain") await save({ ...state, pending: { ...pending, state: "ready" } });
        return { state: "prepared", coverage };
      }
      if (!planOnly) return { state: "cancelled", coverage };
      await save(withoutBatch(state, envelope));
      return { state: "dropped", coverage };
    }
    const naming = options.resolveRepositoryRoot
      ? collapseRepositoryProjects(options.calls, held.facts, options.resolveRepositoryRoot, held.factNames, held.codexKeptPlaces)
      : { ...placeCodexEventsWithoutCheckouts(options.calls, held.facts, held.factNames, held.codexKeptPlaces), names: held.factNames ?? {} };
    const coverage = aggregateWorkspaceFacts(naming.calls, held.facts, held.device.keyId);
    if (coverage.excludedCalls) throw new WorkspaceCallsExcluded(coverage.excludedCalls, coverage.excludedByReason ?? {});
    // A CLI before this one kept a batch refused as `expired` and stopped every later push on it. The Workspace
    // answered `expired` only after its replay lookup found nothing, so it does not hold that batch: it goes now,
    // durably, whatever the person answers below, and the same facts are rebuilt under a new preview.
    // A name the ledger proved stays with whatever is saved next, so it outlives the checkout that told it. So do the
    // Codex days this push decided, each against a ledger that held nothing this release sent for it. A push with
    // nothing to save leaves the file as it is, and the next one decides the same days from the same ledger.
    const state = { ...(heldExpired ? withoutBatch(held, heldExpired) : held), ...(Object.keys(naming.names).length ? { factNames: naming.names } : {}),
      ...(naming.keptPlaces ? { codexKeptPlaces: naming.keptPlaces } : {}) };
    if (heldExpired) await save(state);
    const today = utcDay(options.generatedAt), authority = Math.max(Date.parse(state.device.collectionNotBefore), Date.parse(state.device.authorityStartsAt));
    const eligible = coverage.facts.filter(fact => fact.day < today && Date.parse(`${fact.day}T00:00:00.000Z`) >= authority
      && Date.parse(`${fact.day}T00:00:00.000Z`) + 86400000 <= Date.parse(state.device.expiresAt));
    if (eligible.length !== coverage.facts.length) coverage.reasons.push("outside_closed_authorized_days");
    coverage.facts = eligible;
    if (!coverage.facts.length) return offerPlanOnlyBatch(path, state, save, coverage, options);
    const plans = await offerablePlanFacts(state, options);
    coverage.agentPlanFacts = plans.facts;
    coverage.unreportedPlans = plans.unreported;
    const signIn = await offerableBillingFacts(path, state, options);
    const riding = billingFactsThatRide(signIn.facts, signIn.accepted);
    if (riding.length) coverage.agentBillingFacts = riding;
    if (riding.length < signIn.facts.length) coverage.agentBillingAlone = true;
    if (signIn.reports.length) coverage.agentBillingReports = signIn.reports;
    const own = [...coverage.agentPlanFacts, ...riding];
    const { fitted, partDay } = sessionFactsThatFit(state.device, coverage.facts, own, options.generatedAt);
    if (fitted.length < coverage.facts.length) coverage.factsWaiting = coverage.facts.length - fitted.length;
    if (partDay) coverage.partDay = partDay;
    coverage.incompleteComponents = missingTokenComponents(fitted);
    const envelope = buildWorkspaceEnvelope(state.device, [...fitted, ...own], options.generatedAt);
    if (!await options.confirm(workspaceCanonicalJson(envelope), coverage)) return { state: "cancelled", coverage };
    await save({ ...state, pending: { envelope, state: "ready", refusal: null } });
    return { state: "prepared", coverage };
  });
}

/**
 * The capabilities an ACCEPT announces in `x-tilden-push-capabilities`
 * (`agentPlanFacts=0|1`, and `agentBillingFacts=1` beside it when the Workspace
 * takes sign-in observations). Each is its own pair, and a pair this CLI does
 * not know is skipped, so a later one sits beside these. Advisory: an absent,
 * malformed or `0` header leaves the Workspace at none; it never turns an
 * accepted push into an uncertain one. The receipt body itself stays the strict
 * eight keys 0.9.15 checks.
 */
export function workspacePushCapabilities(headers: WorkspaceTransportResult["headers"]): WorkspaceAnnounced {
  const raw = headers?.[WORKSPACE_PUSH_CAPABILITIES_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || value.length > 256) return { agentPlanFacts: false };
  const pairs = value.split(/[;,\s]+/).filter(Boolean).map(pair => pair.split("="));
  const on = (name: string) => pairs.some(([key, flag, ...rest]) => key === name && flag === "1" && rest.length === 0);
  return { agentPlanFacts: on("agentPlanFacts"), ...(on("agentBillingFacts") ? { agentBillingFacts: true as const } : {}) };
}
/**
 * One attempt. Uncertain session batches, and those refused as `invalid`, `conflict`
 * or `stale`, remain retained and cannot silently be resubmitted. A batch of tier facts
 * alone must never strand a machine: no session fact waits behind it, so any refusal
 * drops it, and unless the refusal is `expired` the capability goes false until a later
 * ACCEPT announces it again. A
 * refusal does not prove the Workspace never stored the batch: a reply lost earlier
 * leaves it stored, and a resend the Workspace's shape check turns away never reaches
 * its replay lookup. So the drop moves the local sequence past the batch, as any drop does.
 *
 * `expired` is the one refusal that does prove it, so it drops a batch with session
 * facts too. SQL decides `expired` only after its replay lookup found no such batch and
 * its sequence is above the high water, and writes nothing on the way to it, so a batch
 * the Workspace holds gets its receipt and never this. Past the grant's end the handler
 * answers 403 before any of that, which stays an unknown outcome. Nothing is resent here,
 * so a clock that keeps being refused cannot loop: each new batch takes a new command and a yes.
 */
export async function sendWorkspacePending(options: { home?: string; transport?: WorkspaceTransport;
  /**
   * Set only for a batch this command built and has never dispatched. A 403 is then the answer to this batch's one
   * dispatch, given before the Workspace wrote anything, so the batch is dropped like an `expired` one instead of being
   * retained as an unknown outcome. Without it a 403 may meet a batch an earlier dispatch already stored, and it stays retained.
   */
  firstSend?: boolean;
}): Promise<{
  state: "accepted" | "refused" | "unconfirmed";
  /** The session facts in the accepted batch. Tier facts are not session facts: they are named, never counted here. */
  sessionFactCount?: number;
  /** This ACCEPT turned the stored capability from false to true. */
  capabilityAnnounced?: boolean;
  /** This ACCEPT announced, for the first time, that the Workspace takes sign-in observations. */
  billingAnnounced?: boolean;
  /** The refused batch held tier facts alone and was dropped, not retained. Also set for sign-in observations alone, or both. */
  planOnlyDropped?: boolean;
  /** With `planOnlyDropped`: the dropped batch held a sign-in observation. */
  billingDropped?: true;
  /** The refused batch was too old or too far ahead for the Workspace, so it was dropped; this is when it was signed, by this machine's clock. */
  expiredSignedAt?: string;
  /** With `expiredSignedAt`: the days of the session facts that left with it. */
  expiredSessionDays?: string[];
  /**
   * The Workspace answered 403, its answer when a machine's grant, consent or policy does not let it push. With
   * `unconfirmed` the batch stays retained; with `refused` it was a first send, so nothing was stored and it was dropped.
   */
  authorityRefused?: true;
}> {
  return withState(options.home ?? homedir(), async (state, save, path) => {
    if (!state?.pending) throw Error("No prepared Workspace batch exists.");
    if (state.disconnect) throw Error("Disconnect is pending or complete; no facts may be sent.");
    if (state.pending.state !== "ready") throw Error("This batch already has a result or an uncertain outcome; reconcile it before another push.");
    const envelope = state.pending.envelope;
    const dispatched: WorkspaceState = { ...state, pending: { ...state.pending, state: "uncertain" } };
    await save(dispatched);
    let result: WorkspaceTransportResult;
    try { result = await (options.transport ?? workspaceTransport)(WORKSPACE_FACTS_PATH, workspaceCanonicalJson(envelope), state.device.token); }
    catch { return { state: "unconfirmed" }; }
    try {
      const receipt = result.body;
      if (result.status === 200) {
        exactKeys(receipt, ["state", "batchId", "manifestHash", "factCount", "introduced", "replaced", "unchanged", "acceptedAt"]);
        if (receipt.state !== "accepted" || receipt.batchId !== envelope.batchId || receipt.manifestHash !== envelope.manifestHash
          || receipt.factCount !== envelope.facts.length || typeof receipt.acceptedAt !== "string") throw Error("receipt_mismatch");
        utcDay(receipt.acceptedAt);
        const counts = [receipt.introduced, receipt.replaced, receipt.unchanged];
        if (counts.some(value => !Number.isSafeInteger(value) || (value as number) < 0)
          || (counts as number[]).reduce((sum, value) => sum + value, 0) !== envelope.facts.length) throw Error("receipt_counts");
        const { agentBillingFacts: billingAnnounced, ...capabilities } = workspacePushCapabilities(result.headers);
        const facts = { ...state.facts }, agentPlansAccepted = { ...state.agentPlansAccepted }, factNames = { ...state.factNames };
        const signIn = await readSignIn(path, state.device.keyId), agentBillingAccepted = { ...signIn.accepted };
        for (const fact of envelope.facts)
          if (isWorkspaceAgentPlanFact(fact)) agentPlansAccepted[fact.agent] = { tier: fact.tier, tierRaw: fact.tierRaw, sentAt: receipt.acceptedAt };
          else if (isWorkspaceAgentBillingFact(fact)) agentBillingAccepted[fact.agent] = { billing: fact.billing, sentAt: receipt.acceptedAt,
            words: [...new Set([...(agentBillingAccepted[fact.agent]?.words ?? []), fact.billing])] };
          else {
            facts[workspaceFactKey(fact)] = { revision: fact.factRevision, contentHash: workspaceFactContentHash(fact) };
            const used = factNames[fact.directoryRef] ?? [];
            if (used.at(-1) !== fact.projectName) factNames[fact.directoryRef] = [...used.filter(name => name !== fact.projectName), fact.projectName];
          }
        await save({ ...state, device: { ...state.device, sequence: envelope.sequence }, facts, pending: null, lastAcceptedAt: receipt.acceptedAt, capabilities,
          ...(Object.keys(agentPlansAccepted).length ? { agentPlansAccepted } : {}), ...(Object.keys(factNames).length ? { factNames } : {}) });
        // The pairing record is saved: the batch is settled whatever becomes of this. The sign-in record follows it, and is
        // written only when it says something: a Workspace that never announced the kind leaves no such file.
        const announced = billingAnnounced === true;
        if (announced || signIn.announced || Object.keys(agentBillingAccepted).length)
          await saveSignIn(path, state.device.keyId, { ...signIn, announced, accepted: agentBillingAccepted }).catch(() => undefined);
        return { state: "accepted", sessionFactCount: envelope.facts.filter(isWorkspaceSessionFact).length, capabilityAnnounced: capabilities.agentPlanFacts && state.capabilities?.agentPlanFacts !== true,
          ...(announced && !signIn.announced ? { billingAnnounced: true } : {}) };
      }
      if (result.status === 409) {
        exactKeys(receipt, ["state", "reason"]);
        if (receipt.state === "refused" && typeof receipt.reason === "string" && !envelope.facts.some(isWorkspaceSessionFact)) {
          const billing = envelope.facts.some(isWorkspaceAgentBillingFact) ? { billingDropped: true as const } : {};
          // `expired` speaks of this batch's age or this machine's clock, never of what the Workspace accepts, so what it announced stands.
          if (receipt.reason === "expired") {
            await save(withoutBatch(dispatched, envelope));
            return { state: "refused", planOnlyDropped: true, ...billing, expiredSignedAt: envelope.generatedAt };
          }
          // Only the kinds this batch held go quiet until an ACCEPT announces them again; the other stands.
          await save({ ...withoutBatch(dispatched, envelope), ...(envelope.facts.some(isWorkspaceAgentPlanFact) ? { capabilities: { agentPlanFacts: false } } : {}) });
          if (billing.billingDropped) {
            const signIn = await readSignIn(path, state.device.keyId);
            await saveSignIn(path, state.device.keyId, { ...signIn, announced: false }).catch(() => undefined);
          }
          return { state: "refused", planOnlyDropped: true, ...billing };
        }
        if (receipt.state !== "refused" || !["invalid", "conflict", "stale", "expired"].includes(String(receipt.reason))) throw Error("receipt_refusal");
        if (receipt.reason === "expired") {
          await save(withoutBatch(dispatched, envelope));
          return { state: "refused", expiredSignedAt: envelope.generatedAt, expiredSessionDays: sessionFactDays(envelope) };
        }
        await save({ ...dispatched, pending: { envelope, state: "refused", refusal: receipt.reason as WorkspacePending["refusal"] } });
        return { state: "refused" };
      }
    } catch { return { state: "unconfirmed" }; }
    if (result.status === 403 && options.firstSend) {
      await save(withoutBatch(dispatched, envelope));
      return { state: "refused", authorityRefused: true };
    }
    return { state: "unconfirmed", ...(result.status === 403 ? { authorityRefused: true as const } : {}) };
  });
}

type WorkspaceEnrollmentRequestV1 = {
  schemaVersion: "1"; kind: "tilden_machine_enrollment_request"; origin: typeof WORKSPACE_ORIGIN;
  publicKey: string; keyId: string; requestId: string;
};
export type WorkspaceEnrollmentRequestV2 = Omit<WorkspaceEnrollmentRequestV1, "schemaVersion"> & {
  schemaVersion: "2"; project: WorkspaceEnrollmentProject;
  signature: { algorithm: "ed25519"; canonicalization: "jcs-v1"; value: string };
};
export type WorkspaceEnrollmentRequest = WorkspaceEnrollmentRequestV1 | WorkspaceEnrollmentRequestV2;
export type WorkspaceEnrollmentIntent = {
  publicKey: string; keyId: string; requestId: string; localSourceInstanceRef: string;
  policyRevision: string; readerRevision: string; projectAdmissionRevision: string;
  collectionNotBefore: string; authorityStartsAt: string; grantExpiresAt: string;
};
type WorkspaceEnrollmentResponseBody = {
  kind: "tilden_machine_enrollment_response"; origin: typeof WORKSPACE_ORIGIN;
  intent: WorkspaceEnrollmentIntent;
  binding: { tenantId: string; policy: Record<string, Json>; projectId: string; sourceProjectRef: string };
  receipt: { state: "prepared"; challengeId: string; requestHash: string; grantId: string; deviceId: string;
    policy: Record<string, Json>; projectId: string; projectRevision: string; sourceProjectRef: string;
    collectionNotBefore: string; authorityStartsAt: string; grantExpiresAt: string; nonce: string; pairingCode: string };
  confirmation: { state: "confirmed"; challengeId: string };
};
export type WorkspaceEnrollmentResponse = WorkspaceEnrollmentResponseBody & ({ schemaVersion: "1" }
  | { schemaVersion: "2"; project: WorkspaceEnrollmentProject; nativeRequestHash: string });
type WorkspaceEnrollmentState = { version: 1; request: WorkspaceEnrollmentRequest; privateKeyPem: string; state: "prepared" | "exchange_uncertain" };
const ENROLLMENT_FILE = "workspace-enrollment.json";
export function workspaceEnrollmentRequestProof(request: Omit<WorkspaceEnrollmentRequestV2, "signature">): string {
  return workspaceCanonicalJson({ purpose: "tilden_machine_enrollment_request_v2", ...request });
}
export function workspaceEnrollmentRequestHash(request: WorkspaceEnrollmentRequestV2): string {
  return workspaceDomainHash("tilden:machine-bootstrap-request:v2", request);
}
export function validateWorkspaceEnrollmentRequest(value: unknown): asserts value is WorkspaceEnrollmentRequest {
  const version = value && typeof value === "object" && "schemaVersion" in value ? value.schemaVersion : undefined;
  exactKeys(value, ["schemaVersion", "kind", "origin", "publicKey", "keyId", "requestId", ...(version === "2" ? ["project", "signature"] : [])]);
  if (version !== "1" && version !== "2" || value.kind !== "tilden_machine_enrollment_request" || value.origin !== WORKSPACE_ORIGIN
    || !bytes(value.publicKey, 32) || typeof value.keyId !== "string" || !REF.test(value.keyId)
    || typeof value.requestId !== "string" || !REF.test(value.requestId)) throw Error("The native enrollment request is invalid.");
  if (version === "2") {
    validateWorkspaceEnrollmentProject(value.project);
    exactKeys(value.signature, ["algorithm", "canonicalization", "value"]);
    if (value.signature.algorithm !== "ed25519" || value.signature.canonicalization !== "jcs-v1" || !bytes(value.signature.value, 64))
      throw Error("The native repository confirmation is invalid.");
    const { signature, ...unsigned } = value as unknown as WorkspaceEnrollmentRequestV2;
    if (!verify(null, Buffer.from(workspaceEnrollmentRequestProof(unsigned)),
      createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: value.publicKey }, format: "jwk" }), Buffer.from(signature.value, "base64url")))
      throw Error("The native repository confirmation is invalid.");
  }
}
export function encodeWorkspaceBundle(value: WorkspaceEnrollmentRequest | WorkspaceEnrollmentResponse): string {
  return Buffer.from(workspaceCanonicalJson(value), "utf8").toString("base64url");
}
function parseWorkspaceResponseBundle(code: string): WorkspaceEnrollmentResponse {
  if (code.length > 32768 || !/^[A-Za-z0-9_-]+$/.test(code)) throw Error("The Workspace response bundle is invalid.");
  const decoded = Buffer.from(code, "base64url");
  if (decoded.toString("base64url") !== code) throw Error("The Workspace response bundle is not canonical.");
  let value: unknown;
  try { value = JSON.parse(decoded.toString("utf8")); } catch { throw Error("The Workspace response bundle is invalid."); }
  if (Buffer.from(workspaceCanonicalJson(value as Json)).toString("base64url") !== code) throw Error("The Workspace response bundle is not canonical.");
  validateWorkspaceResponseShape(value);
  return value as WorkspaceEnrollmentResponse;
}
function validateWorkspaceResponseShape(value: unknown): asserts value is WorkspaceEnrollmentResponse {
  const version = value && typeof value === "object" && "schemaVersion" in value ? value.schemaVersion : undefined;
  exactKeys(value, ["schemaVersion", "kind", "origin", "intent", "binding", "receipt", "confirmation", ...(version === "2" ? ["project", "nativeRequestHash"] : [])]);
  if (version !== "1" && version !== "2" || value.kind !== "tilden_machine_enrollment_response" || value.origin !== WORKSPACE_ORIGIN)
    throw Error("The Workspace response bundle has a different origin or purpose.");
  if (version === "2") {
    validateWorkspaceEnrollmentProject(value.project);
    if (typeof value.nativeRequestHash !== "string" || !HASH.test(value.nativeRequestHash)) throw Error("The native request commitment is invalid.");
  }
}
async function readEnrollment(path: string): Promise<WorkspaceEnrollmentState | null> {
  let handle;
  try { handle = await open(join(path, ENROLLMENT_FILE), constants.O_RDONLY | noFollow); }
  catch (error) { if (missing(error)) return null; throw Error("Workspace enrollment could not be opened safely."); }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077 || info.size > 16384 || process.getuid && info.uid !== process.getuid())
      throw Error("Workspace enrollment is not a private regular file.");
    const state = JSON.parse(await handle.readFile("utf8")) as WorkspaceEnrollmentState;
    exactKeys(state, ["version", "request", "privateKeyPem", "state"]);
    validateWorkspaceEnrollmentRequest(state.request);
    if (state.version !== 1 || !["prepared", "exchange_uncertain"].includes(state.state)
      || createPublicKey(state.privateKeyPem).export({ format: "jwk" }).x !== state.request.publicKey)
      throw Error("Workspace enrollment state is invalid.");
    return state;
  } catch (error) {
    if (error instanceof WorkspaceUnknownKey) throw new WorkspaceStateFromNewerCli();
    throw Error("Workspace enrollment state is unreadable or invalid; it was not reset.");
  }
  finally { await handle.close(); }
}
export class WorkspaceEnrollmentRefusal extends Error {
  constructor(readonly reason: "connected" | "exchange_uncertain") { super("Workspace enrollment unavailable"); }
}
/** Generates native custody before displaying public enrollment material. No network call. */
export async function beginWorkspaceEnrollment(home = homedir(), options: { restart?: boolean;
  projectDirectory?: string; confirmProject?: (project: WorkspaceEnrollmentProjectPreview) => Promise<boolean>;
} = {}): Promise<{
  request: WorkspaceEnrollmentRequest; bundle: string; disposition: "created" | "reused" | "restarted";
}> {
  return withState(home, async (device, _save, path) => {
    if (device) throw new WorkspaceEnrollmentRefusal("connected");
    const retained = await readEnrollment(path);
    if (retained?.state === "exchange_uncertain") throw new WorkspaceEnrollmentRefusal("exchange_uncertain");
    if (retained && !options.restart) return { request: retained.request, bundle: encodeWorkspaceBundle(retained.request), disposition: "reused" };
    let project: WorkspaceEnrollmentProject | undefined;
    if (options.projectDirectory !== undefined || options.confirmProject !== undefined) {
      if (options.projectDirectory === undefined || !options.confirmProject) throw new WorkspaceEnrollmentProjectError("confirmation");
      const preview = await previewWorkspaceEnrollmentProject(options.projectDirectory);
      if (!await options.confirmProject(preview)) throw new WorkspaceEnrollmentProjectError("declined");
      const after = await previewWorkspaceEnrollmentProject(options.projectDirectory);
      if (workspaceCanonicalJson(preview) !== workspaceCanonicalJson(after)) throw new WorkspaceEnrollmentProjectError("changed");
      project = { displayName: preview.displayName, directoryRef: preview.directoryRef, confirmation: "CONFIRM_REPOSITORY" };
    }
    const pair = generateKeyPairSync("ed25519"), ref = () => `oref_${randomBytes(32).toString("base64url")}`;
    let request: WorkspaceEnrollmentRequest = { schemaVersion: "1", kind: "tilden_machine_enrollment_request", origin: WORKSPACE_ORIGIN,
      publicKey: pair.publicKey.export({ format: "jwk" }).x!, keyId: ref(), requestId: ref() };
    if (project) {
      const unsigned = { ...request, schemaVersion: "2" as const, project };
      request = { ...unsigned, signature: { algorithm: "ed25519", canonicalization: "jcs-v1",
        value: sign(null, Buffer.from(workspaceEnrollmentRequestProof(unsigned)), pair.privateKey).toString("base64url") } };
    }
    await atomicPrivateJson(path, ENROLLMENT_FILE, { version: 1, request,
      privateKeyPem: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(), state: "prepared" });
    return { request, bundle: encodeWorkspaceBundle(request), disposition: retained ? "restarted" : "created" };
  });
}
export function validateWorkspaceEnrollmentResponse(request: WorkspaceEnrollmentRequest, response: WorkspaceEnrollmentResponse, now: string): string {
  utcDay(now);
  validateWorkspaceEnrollmentRequest(request);
  validateWorkspaceResponseShape(response);
  if (request.schemaVersion !== response.schemaVersion) throw Error("The response version does not match this native request. No downgrade is allowed.");
  if (request.schemaVersion === "2" && (response.schemaVersion !== "2"
    || workspaceCanonicalJson(response.project) !== workspaceCanonicalJson(request.project)
    || response.nativeRequestHash !== workspaceEnrollmentRequestHash(request))) throw Error("The response does not match the reported repository and native request.");
  const { intent, binding, receipt, confirmation } = response;
  exactKeys(intent, ["publicKey", "keyId", "requestId", "localSourceInstanceRef", "policyRevision", "readerRevision", "projectAdmissionRevision", "collectionNotBefore", "authorityStartsAt", "grantExpiresAt"]);
  exactKeys(binding, ["tenantId", "policy", "projectId", "sourceProjectRef"]);
  if (typeof binding.tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/.test(binding.tenantId)) throw Error("The selected tenant reference is invalid.");
  exactKeys(receipt, ["state", "challengeId", "requestHash", "grantId", "deviceId", "policy", "projectId", "projectRevision", "sourceProjectRef", "collectionNotBefore", "authorityStartsAt", "grantExpiresAt", "nonce", "pairingCode"]);
  exactKeys(confirmation, ["state", "challengeId"]);
  for (const key of ["publicKey", "keyId", "requestId"] as const)
    if (intent[key] !== request[key]) throw Error("The response belongs to a different native enrollment request.");
  const refs = [intent.keyId, intent.requestId, intent.localSourceInstanceRef, intent.policyRevision, intent.readerRevision,
    intent.projectAdmissionRevision, receipt.grantId, receipt.deviceId, receipt.projectId, receipt.projectRevision, receipt.sourceProjectRef];
  if (!refs.every(value => REF.test(value)) || !bytes(receipt.nonce, 32) || !bytes(receipt.pairingCode, 16)) throw Error("Enrollment receipt contains invalid references.");
  for (const value of [intent.collectionNotBefore, intent.authorityStartsAt, intent.grantExpiresAt]) utcDay(value);
  const requestHash = workspaceDomainHash("tilden:device-enrollment-request:v1", { ...intent, challengeId: intent.requestId,
    deviceId: receipt.deviceId, grantId: receipt.grantId, nonceHash: sha(receipt.nonce), pairingCodeHash: sha(receipt.pairingCode) });
  if (receipt.state !== "prepared" || confirmation.state !== "confirmed" || receipt.challengeId !== intent.requestId
    || confirmation.challengeId !== receipt.challengeId || receipt.requestHash !== requestHash
    || receipt.policy.active !== true || receipt.policy.consentRevisionRef !== intent.policyRevision
    || workspaceCanonicalJson(receipt.policy) !== workspaceCanonicalJson(binding.policy)
    || receipt.projectId !== binding.projectId || receipt.sourceProjectRef !== binding.sourceProjectRef
    || receipt.projectRevision !== intent.projectAdmissionRevision || receipt.collectionNotBefore !== intent.collectionNotBefore
    || receipt.authorityStartsAt !== intent.authorityStartsAt || receipt.grantExpiresAt !== intent.grantExpiresAt
    || intent.authorityStartsAt > intent.collectionNotBefore || intent.collectionNotBefore >= intent.grantExpiresAt
    || intent.grantExpiresAt <= now) throw Error("The prepared enrollment does not match its native request and browser confirmation.");
  return workspaceCanonicalJson({ purpose: "device_enrollment_v1", challengeId: receipt.challengeId,
    nonce: receipt.nonce, keyId: intent.keyId, requestHash });
}
/** Exchange is marked uncertain durably before dispatch and is never retried implicitly. */
export async function finishWorkspaceEnrollment(options: { home?: string; bundle: string; now: string;
  confirm: (details: { origin: string; collectionNotBefore: string; grantExpiresAt: string;
    localSourceInstanceRef: string; tenantId: string; projectId: string; sourceProjectRef: string; policy: Record<string, Json>;
    project?: WorkspaceEnrollmentProject }) => Promise<boolean>;
  transport?: WorkspaceExchangeTransport;
}): Promise<{ state: "connected" | "cancelled" | "unconfirmed" }> {
  return withState(options.home ?? homedir(), async (device, save, path) => {
    if (device) throw Error("This machine is already connected.");
    const retained = await readEnrollment(path);
    if (!retained || retained.state !== "prepared") throw Error("No unused native enrollment exists. Do not replay a completed or uncertain exchange.");
    const response = parseWorkspaceResponseBundle(options.bundle);
    const proof = validateWorkspaceEnrollmentResponse(retained.request, response, options.now);
    if (!await options.confirm({ origin: WORKSPACE_ORIGIN, collectionNotBefore: response.intent.collectionNotBefore,
      grantExpiresAt: response.intent.grantExpiresAt, localSourceInstanceRef: response.intent.localSourceInstanceRef,
      tenantId: response.binding.tenantId, projectId: response.binding.projectId, sourceProjectRef: response.binding.sourceProjectRef, policy: response.binding.policy,
      ...(response.schemaVersion === "2" ? { project: response.project } : {}) })) return { state: "cancelled" };
    const body = workspaceCanonicalJson({ challengeId: response.receipt.challengeId, nonce: response.receipt.nonce,
      signature: sign(null, Buffer.from(proof), retained.privateKeyPem).toString("base64url") });
    await atomicPrivateJson(path, ENROLLMENT_FILE, { ...retained, state: "exchange_uncertain" });
    try {
      const result = await (options.transport ?? workspaceExchangeTransport)(body), receipt = result.body;
      exactKeys(receipt, ["state", "deviceGrantId", "grantRevision", "deviceKeyId", "connectionEpoch", "expiresAt", "token", "tokenHashKeyVersion"]);
      if (result.status !== 200 || receipt.state !== "enrolled" || receipt.deviceGrantId !== response.receipt.grantId
        || receipt.deviceKeyId !== retained.request.keyId || receipt.expiresAt !== response.intent.grantExpiresAt
        || typeof receipt.grantRevision !== "string" || !UINT.test(receipt.grantRevision)
        || typeof receipt.connectionEpoch !== "string" || !UINT.test(receipt.connectionEpoch) || !bytes(receipt.token, 32))
        return { state: "unconfirmed" };
      const enrolled: WorkspaceDevice = { origin: WORKSPACE_ORIGIN, grantId: receipt.deviceGrantId,
        keyId: receipt.deviceKeyId, grantRevision: receipt.grantRevision, connectionEpoch: receipt.connectionEpoch,
        token: receipt.token, privateKeyPem: retained.privateKeyPem, sequence: "0",
        collectionNotBefore: response.intent.collectionNotBefore, authorityStartsAt: response.intent.authorityStartsAt, expiresAt: response.intent.grantExpiresAt };
      validateDevice(enrolled);
      await save({ version: 1, device: enrolled, facts: {}, pending: null, lastAcceptedAt: null, disconnect: null });
      await unlink(join(path, ENROLLMENT_FILE));
      return { state: "connected" };
    } catch { return { state: "unconfirmed" }; }
  });
}

/** One native attempt per confirmation. Explicit recovery repeats the retained proof; unknown outcomes keep writes blocked. */
export async function disconnectWorkspace(options: { home?: string; retry?: boolean; confirm: (action: "revoke" | "retry_revoke" | "abandon_unexchanged") => Promise<boolean>;
  transport?: WorkspaceDisconnectTransport;
}): Promise<{ state: "revoked" | "abandoned" | "cancelled" | "unconfirmed" | "not_paired" | "retry_not_pending" }> {
  return withState(options.home ?? homedir(), async (state, save, path) => {
    if (options.retry && state?.disconnect?.state !== "uncertain")
      return { state: "retry_not_pending" };
    if (!state) {
      const enrollment = await readEnrollment(path);
      if (!enrollment) return { state: "not_paired" };
      // No exchange can have been dispatched while this state is prepared:
      // finishWorkspaceEnrollment persists exchange_uncertain before transport.
      // An unsigned pasted browser receipt never overrides uncertain custody.
      if (enrollment.state !== "prepared") return { state: "unconfirmed" };
      if (!await options.confirm("abandon_unexchanged")) return { state: "cancelled" };
      await unlink(join(path, ENROLLMENT_FILE));
      const directory = await open(path, constants.O_RDONLY | noFollow);
      try { await directory.sync(); } finally { await directory.close(); }
      return { state: "abandoned" };
    }
    if (state.disconnect?.state === "uncertain" && !options.retry) return { state: "unconfirmed" };
    if (!await options.confirm(state.disconnect?.state === "uncertain" ? "retry_revoke" : "revoke")) return { state: "cancelled" };
    if (state.disconnect?.state !== "revoked") {
      const proof = { purpose: "machine_disconnect_v1", grantId: state.device.grantId,
        grantRevision: state.device.grantRevision, connectionEpoch: state.device.connectionEpoch,
        requestId: state.disconnect?.requestId ?? `oref_${randomBytes(32).toString("base64url")}` };
      const body = { ...proof, publicKey: createPublicKey(state.device.privateKeyPem).export({ format: "jwk" }).x!,
        signature: sign(null, Buffer.from(workspaceCanonicalJson(proof)), state.device.privateKeyPem).toString("base64url") };
      const uncertain: WorkspaceState = { ...state, disconnect: { state: "uncertain", requestId: proof.requestId, revokedAt: null } };
      await save(uncertain);
      try {
        const result = await (options.transport ?? workspaceDisconnectTransport)(workspaceCanonicalJson(body), state.device.token);
        const receipt = result.body;
        exactKeys(receipt, ["state", "grantId", "connectionEpoch", "revokedAt"]);
        if (result.status !== 200 || receipt.state !== "revoked" || receipt.grantId !== proof.grantId
          || receipt.connectionEpoch !== String(BigInt(proof.connectionEpoch) + 1n) || typeof receipt.revokedAt !== "string")
          return { state: "unconfirmed" };
        utcDay(receipt.revokedAt);
        await save({ ...uncertain, disconnect: { state: "revoked", requestId: proof.requestId, revokedAt: receipt.revokedAt } });
      } catch { return { state: "unconfirmed" }; }
    }
    // A durable accepted receipt precedes removal, so a crash cannot authorize another request.
    for (const name of [ENROLLMENT_FILE, STATE_FILE, SIGN_IN_FILE]) {
      const target = join(path, name), info = await lstat(target).catch(error => { if (missing(error)) return null; throw error; });
      if (info) {
        if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.mode & 0o077 || process.getuid && info.uid !== process.getuid())
          throw Error("Workspace pairing file is not private; no link target was removed.");
        await unlink(target);
      }
    }
    const directory = await open(path, constants.O_RDONLY | noFollow);
    try { await directory.sync(); } finally { await directory.close(); }
    return { state: "revoked" };
  });
}
