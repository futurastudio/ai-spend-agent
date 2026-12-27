import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);

/**
 * What Git tracks in `directory`, a path relative to a folder that holds a
 * ".git". Undefined when Git itself finds no repository there: a ".git" that
 * is damaged or left over tracks nothing. Any other failure is thrown, so a
 * repository that is out of reach, or not trusted, is never taken for none.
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
    if (/not a git repository \(or any/.test(String((error as { stderr?: unknown }).stderr))) return undefined;
    throw error;
  }
}
