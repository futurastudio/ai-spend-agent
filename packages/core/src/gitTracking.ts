import { execFile as execFileCallback } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);

/**
 * What Git tracks in `directory`, a path relative to a folder that holds a
 * ".git". Undefined when Git finds no repository there and that ".git" holds
 * no index, so it has never tracked anything. Any other failure is thrown.
 * Git also says "not a git repository" of one it can't read at the moment.
 */
export async function trackedByGit(gitRoot: string, directory: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFile("git", ["-C", gitRoot, "ls-files", "--", directory], {
      encoding: "utf8",
      maxBuffer: 64 * 1024,
      env: { ...process.env, LC_ALL: "C" }
    });
    return stdout.trim();
  } catch (error) {
    if (/not a git repository \(or any/.test(String((error as { stderr?: unknown }).stderr)) &&
        await hasNoIndex(join(gitRoot, ".git"))) return undefined;
    throw error;
  }
}

/** Whether this is a real folder that can be read and holds no index. */
async function hasNoIndex(gitDirectory: string): Promise<boolean> {
  try {
    return (await lstat(gitDirectory)).isDirectory() &&
      !(await readdir(gitDirectory)).includes("index");
  } catch {
    return false;
  }
}
