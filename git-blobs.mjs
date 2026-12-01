import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_CSV_BYTES = 2 * 1024 * 1024;
const CONTROL_CHARACTER = /[\x00-\x1f\x7f]/;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

async function runGit(args, cwd, errorMessage, maxBuffer = 4096) {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "buffer",
      maxBuffer,
      env: {
        ...process.env,
        // Deny transport even in Git versions without the lazy-fetch setting.
        GIT_ALLOW_PROTOCOL: "",
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_GLOB_PATHSPECS: "0",
        GIT_ICASE_PATHSPECS: "0",
        GIT_NOGLOB_PATHSPECS: "0",
      },
    });
    return stdout;
  } catch {
    throw new Error(errorMessage);
  }
}

export async function readRevisionCSV(ref, path, cwd = process.cwd()) {
  if (typeof ref !== "string" || !ref.trim() || CONTROL_CHARACTER.test(ref)) {
    throw new Error("A Git revision is required.");
  }
  if (
    typeof path !== "string" ||
    !path.isWellFormed() ||
    CONTROL_CHARACTER.test(path) ||
    path.includes("\\") ||
    /^[a-z]:/i.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Use a repository-relative Git path without traversal.");
  }

  const revisionError = "Could not resolve the Git revision to a local commit.";
  const resolved = await runGit(
    ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    cwd,
    revisionError,
  );
  const commit = resolved.toString("ascii").trim();
  if (!OBJECT_ID.test(commit)) throw new Error(revisionError);

  const readError = "Could not read the Git file from the local revision.";
  const entry = await runGit(
    [
      "-c", "core.precomposeUnicode=false", // Preserve the path bytes on macOS.
      "--literal-pathspecs", "ls-tree", "--full-tree", "-z", "-l", commit, "--", path,
    ],
    cwd,
    readError,
    Buffer.byteLength(path) + 128,
  );
  const tab = entry.indexOf(0x09);
  if (tab === -1 || !entry.subarray(tab + 1).equals(Buffer.from(`${path}\0`))) {
    throw new Error(readError);
  }

  const header = entry.subarray(0, tab).toString("ascii");
  const [mode, entryType, object, lengthText] = header.split(/ +/);
  const regularFileError = "The Git path must identify a regular file.";
  if ((mode !== "100644" && mode !== "100755") || entryType !== "blob") {
    throw new Error(regularFileError);
  }
  if (!OBJECT_ID.test(object) || !/^\d+$/.test(lengthText)) throw new Error(readError);
  const length = Number(lengthText);
  if (length > MAX_CSV_BYTES) throw new Error("The Git CSV exceeds 2 MiB.");

  const type = await runGit(["cat-file", "-t", object], cwd, readError);
  if (type.toString("ascii").trim() !== "blob") {
    throw new Error(regularFileError);
  }

  const bytes = await runGit(["cat-file", "blob", object], cwd, readError, MAX_CSV_BYTES);
  if (bytes.length !== length) throw new Error(readError);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("The Git CSV must be valid UTF-8.");
  }
}
