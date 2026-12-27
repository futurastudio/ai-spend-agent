import { basename } from "node:path";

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
