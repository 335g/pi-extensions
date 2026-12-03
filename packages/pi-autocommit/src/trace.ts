import { appendFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import type { OrganizerResult } from "./commit-events.js";

/** Bytes after which the log is rotated to a single `.1` backup. */
const MAX_TRACE_BYTES = 1_000_000;

/** Name of the log file inside the git directory. */
export const TRACE_FILE_NAME = "pi-autocommit.log";

/**
 * Append one reorganisation record as a JSON line to `<gitdir>/pi-autocommit.log`.
 *
 * A reorganisation decides how a whole agent run is split, and every outcome —
 * a fallback, a merge with the previous commit group, a skipped run — is
 * reported once through a notification that scrolls away with the turn. When
 * the history looks wrong an hour later, this line is the only record of what
 * actually happened, so each record keeps the counts and every message that was
 * shown.
 *
 * Best-effort: logging never breaks a reorganisation.
 */
export async function appendOrganiseTrace(
  gitDir: string,
  record: { mode: string; session: string | null; result: OrganizerResult },
): Promise<void> {
  const path = join(gitDir, TRACE_FILE_NAME);

  let checkpoints = 0;
  let commits = 0;
  const notes: string[] = [];
  for (const event of record.result.events) {
    if (event.type === "organised") {
      checkpoints = event.checkpointCount;
      commits = event.commitCount;
    } else if (event.type !== "stage-changed") {
      notes.push(event.message.replace(/\s+/g, " "));
    }
  }

  const line = JSON.stringify({
    at: new Date().toISOString(),
    mode: record.mode,
    session: record.session,
    organised: record.result.organised,
    checkpoints,
    commits,
    notes,
  });

  try {
    const info = await stat(path).catch(() => null);
    if (info && info.size > MAX_TRACE_BYTES) {
      await rename(path, `${path}.1`).catch(() => {});
    }
    await appendFile(path, `${line}\n`, "utf8");
  } catch {
    // Logging must never break a reorganisation.
  }
}
