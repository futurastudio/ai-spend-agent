import { createHash } from "node:crypto";
import { redactNameSecrets } from "./discovery.js";

/**
 * Raise this whenever `createClaudeInvocationCollector` reads a transcript
 * differently or other names may be saved. What an older version saved is then
 * deleted. Versions 1 and 2 were never published.
 */
export const claudeInvocationEvidenceVersion = 3;

/**
 * What ONE Claude Code transcript says about tool use, before a window is
 * applied and before its copies of responses are compared with those in other
 * transcripts. An unchanged transcript therefore never has to be read again,
 * however far the window has moved and whatever was written elsewhere. This
 * holds what the summary itself holds: tool, skill, subagent and command
 * names, file basenames, session ids and times. A transcript can put anything
 * where a name belongs, also a key or pasted text: `maySaveClaudeInvocations`
 * says whether this may go to disk.
 */
export type ClaudeInvocationEvidence = {
  sessionId?: string;
  parentSessionId?: string;
  isSubagent: boolean;
  lastActivityAt?: string;
  /** The first dated line, for the cross-file owner rule. */
  startedAt?: number;
  /** Every distinct name once; the lists below point at them by position. */
  names: string[];
  compactions: LineTime[];
  commands: [at: LineTime, command: number][];
  responses: ClaudeEvidenceResponse[];
};

/** In milliseconds; null for an undated line. */
export type LineTime = number | null;

/** One response: its hashed native identity, the time of its counted line, and its blocks. */
export type ClaudeEvidenceResponse = [id: string | null, at: LineTime, toolUses: ClaudeEvidenceToolUse[]];

/**
 * One `tool_use` block: its hashed key, the tool's name, and the name of the
 * skill, subagent or file it used. NONE stands for a missing name.
 */
type ClaudeEvidenceToolUse = [key: string, tool: number, used: number];

export const NONE = -1;

export type ClaudeInvocationIndexKey = {
  /** SHA-256 of the transcript's path. */
  pathHash: string;
  fileIdentity: string;
};

export type ClaudeInvocationIndexAdapter = {
  read: (key: Readonly<ClaudeInvocationIndexKey>) => Promise<ClaudeInvocationEvidence | undefined>;
  write: (
    key: Readonly<ClaudeInvocationIndexKey>,
    evidence: Readonly<ClaudeInvocationEvidence>
  ) => Promise<void>;
  /** Forgets every transcript that isn't among these: it was deleted or moved. */
  keepOnly: (pathHashes: ReadonlySet<string>) => Promise<void>;
};

/** Stands for a provider's id in the evidence: the id itself is never saved. */
export function hashOfId(id: string): string {
  return createHash("sha256").update(id).digest("base64url").slice(0, 22);
}

/** The last moment a Date can hold. */
const LAST_TIME = 8.64e15;

/** Whether saved evidence is complete and only points at names that exist. */
export function isWholeClaudeInvocationEvidence(
  { startedAt, names, compactions, commands, responses }: Readonly<ClaudeInvocationEvidence>
): boolean {
  const isTime = (at: unknown): boolean => (
    at === null || (typeof at === "number" && Math.abs(at) <= LAST_TIME)
  );
  const isHash = (id: unknown): boolean => typeof id === "string" && /^[\w-]{22}$/.test(id);
  const isPosition = (position: unknown): boolean => (
    Number.isInteger(position) && Number(position) >= 0 && Number(position) < names.length
  );
  const isPositionOrNone = (position: unknown): boolean => position === NONE || isPosition(position);
  return (startedAt === undefined || isTime(startedAt)) &&
    compactions.every(isTime) &&
    commands.every((command) => (
      Array.isArray(command) && isTime(command[0]) && isPosition(command[1])
    )) &&
    responses.every((response) => (
      Array.isArray(response) && (response[0] === null || isHash(response[0])) &&
        isTime(response[1]) && Array.isArray(response[2]) &&
        response[2].every((toolUse) => (
          Array.isArray(toolUse) && isHash(toolUse[0]) &&
            isPositionOrNone(toolUse[1]) && isPositionOrNone(toolUse[2])
        ))
    ));
}

/**
 * A tool, skill, subagent, command or session id: "Bash", "plugin:skill",
 * "/compact", "mcp__github__create_issue". No spaces, so no pasted text.
 */
const PLAIN_NAME = /^\/?[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** A file name in any language. After one of these signs comes a path, an address or a value. */
const PLAIN_FILE_NAME = /^[^\u0000-\u001F\u007F\u2028\u2029\\/:*?"<>|#=]{1,128}$/;

/**
 * Whether 20 or more letters and digits in a row are no words: a key, a hash
 * or an id of a kind nobody listed. Words and one number are a name, such as
 * "OAuth2AuthenticationProvider".
 */
function holdsUnlistedKey(name: string): boolean {
  return (name.match(/[A-Za-z0-9]{20,}/g) ?? []).some((run) => {
    const words = run.match(/[A-Z]?[a-z]+|[A-Z]+/g)?.length ?? 0;
    const numbers = run.match(/[0-9]+/g)?.length ?? 0;
    return (words > 0 && numbers > 1) || words + numbers > run.length / 3;
  });
}

/**
 * Whether every name in here is only a name. If one isn't, nothing of the
 * transcript is saved and the next run reads it again: a name left out or
 * shortened would give another answer than the transcript does.
 */
export function maySaveClaudeInvocations(
  { sessionId, parentSessionId, names, responses }: Readonly<ClaudeInvocationEvidence>
): boolean {
  const files = new Set<number>();
  for (const [, , toolUses] of responses) {
    for (const [, tool, used] of toolUses) {
      if (!["Skill", "Task", "Agent"].includes(names[tool])) files.add(used);
    }
  }
  const isPlain = (name: string, shape: RegExp): boolean => (
    shape.test(name) && !holdsUnlistedKey(name) && redactNameSecrets(name) === name
  );
  return [sessionId, parentSessionId].every((id) => id === undefined || isPlain(id, PLAIN_NAME)) &&
    names.every((name, position) => (
      isPlain(name, files.has(position) ? PLAIN_FILE_NAME : PLAIN_NAME)
    ));
}
