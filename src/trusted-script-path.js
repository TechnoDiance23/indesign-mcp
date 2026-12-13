import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

function isWithinDirectory(directory, candidate) {
  const relative = path.relative(directory, candidate);
  return relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative);
}

/** Resolve a relative JSX path beneath the configured trusted directory. */
export async function resolveTrustedJsxPath(trustedDirectory, requestedPath) {
  if (typeof trustedDirectory !== "string" || !trustedDirectory.trim()) {
    throw new Error("Trusted JSX execution is disabled. Set INDESIGN_TRUSTED_SCRIPT_DIR to an approved folder first.");
  }
  if (typeof requestedPath !== "string" || !requestedPath.trim()) {
    throw new Error("Provide a relative .jsx path inside the configured trusted folder.");
  }

  const value = requestedPath.trim();
  if (path.isAbsolute(value) || path.win32.isAbsolute(value) || path.posix.isAbsolute(value)) {
    throw new Error("Absolute script paths are not allowed; provide a path relative to the trusted folder.");
  }
  if (/[\u0000-\u001f]/u.test(value)) {
    throw new Error("Control characters are not allowed in script paths.");
  }

  const segments = value.split(/[\\/]/u);
  if (segments.some(segment => !segment || segment === "." || segment === ".." || segment.includes(":"))) {
    throw new Error("Script path traversal or platform-specific path segments are not allowed.");
  }
  if (path.extname(segments.at(-1)).toLowerCase() !== ".jsx") {
    throw new Error("Only .jsx files can be run by this tool.");
  }

  let canonicalDirectory;
  try {
    canonicalDirectory = await realpath(path.resolve(trustedDirectory.trim()));
    const directoryInfo = await stat(canonicalDirectory);
    if (!directoryInfo.isDirectory()) throw new Error();
  } catch {
    throw new Error("INDESIGN_TRUSTED_SCRIPT_DIR must point to an existing folder.");
  }

  const candidate = path.resolve(canonicalDirectory, ...segments);
  if (!isWithinDirectory(canonicalDirectory, candidate)) {
    throw new Error("The requested script is outside the configured trusted folder.");
  }

  let canonicalFile;
  try {
    canonicalFile = await realpath(candidate);
  } catch {
    throw new Error("The requested .jsx file was not found inside the trusted folder.");
  }
  if (!isWithinDirectory(canonicalDirectory, canonicalFile)) {
    throw new Error("Scripts linked from outside the configured trusted folder are not allowed.");
  }

  let fileInfo;
  try {
    fileInfo = await stat(canonicalFile);
  } catch {
    throw new Error("The requested .jsx file could not be read.");
  }
  if (!fileInfo.isFile()) {
    throw new Error("The requested .jsx path must point to a file.");
  }

  return canonicalFile;
}

/** List only relative JSX paths that resolve back inside the trusted folder. */
export async function listTrustedJsxScripts(trustedDirectory, { maxScripts = 200, maxDepth = 8 } = {}) {
  if (typeof trustedDirectory !== "string" || !trustedDirectory.trim()) return [];

  let canonicalDirectory;
  try {
    canonicalDirectory = await realpath(path.resolve(trustedDirectory.trim()));
    const directoryInfo = await stat(canonicalDirectory);
    if (!directoryInfo.isDirectory()) throw new Error();
  } catch {
    throw new Error("INDESIGN_TRUSTED_SCRIPT_DIR must point to an existing folder.");
  }

  const scripts = new Set();
  let visitedEntries = 0;
  async function visit(currentDirectory, segments, depth) {
    if (depth > maxDepth || scripts.size >= maxScripts || visitedEntries >= 5000) return;
    let entries;
    try {
      entries = await readdir(currentDirectory, { withFileTypes: true });
    } catch (error) {
      // An unreadable subfolder must not hide every other script in the trusted folder.
      if (depth > 0) return;
      throw error;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (scripts.size >= maxScripts || visitedEntries >= 5000) break;
      visitedEntries++;
      const nextSegments = [...segments, entry.name];
      const relativePath = nextSegments.join("/");
      if (entry.isDirectory()) {
        await visit(path.join(currentDirectory, entry.name), nextSegments, depth + 1);
      } else if ((entry.isFile() || entry.isSymbolicLink()) && path.extname(entry.name).toLowerCase() === ".jsx") {
        try {
          await resolveTrustedJsxPath(canonicalDirectory, relativePath);
          scripts.add(relativePath);
        } catch {
          // Ignore missing and out-of-folder links; the run endpoint revalidates the path.
        }
      }
    }
  }

  await visit(canonicalDirectory, [], 0);
  return [...scripts].sort((left, right) => left.localeCompare(right));
}
