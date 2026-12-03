import assert from "node:assert";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { OrganizerResult } from "./commit-events.js";
import { appendOrganiseTrace, TRACE_FILE_NAME } from "./trace.js";

function result(over: Partial<OrganizerResult> = {}): OrganizerResult {
  return {
    organised: true,
    events: [
      { type: "organised", checkpointCount: 4, commitCount: 2 },
      { type: "stage-changed", hasChanges: false },
    ],
    ...over,
  };
}

void describe("appendOrganiseTrace", () => {
  void it("appends one JSON line with the counts and the shown messages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-autocommit-trace-"));
    try {
      await appendOrganiseTrace(dir, {
        mode: "auto",
        session: "sess-1",
        result: result({
          events: [
            { type: "organised", checkpointCount: 3, commitCount: 1 },
            { type: "fallback", message: "fell back (split failed — boom)" },
            { type: "stage-changed", hasChanges: false },
          ],
        }),
      });

      const raw = await readFile(join(dir, TRACE_FILE_NAME), "utf8");
      const line = JSON.parse(raw.trim());
      assert.strictEqual(line.mode, "auto");
      assert.strictEqual(line.session, "sess-1");
      assert.strictEqual(line.checkpoints, 3);
      assert.strictEqual(line.commits, 1);
      assert.deepStrictEqual(line.notes, ["fell back (split failed — boom)"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  void it("keeps one line per run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-autocommit-trace-"));
    try {
      const record = { mode: "auto", session: null, result: result() };
      await appendOrganiseTrace(dir, record);
      await appendOrganiseTrace(dir, record);
      const lines = (await readFile(join(dir, TRACE_FILE_NAME), "utf8"))
        .trim()
        .split("\n");
      assert.strictEqual(lines.length, 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  void it("rotates once past the size limit instead of growing forever", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-autocommit-trace-"));
    try {
      const path = join(dir, TRACE_FILE_NAME);
      await writeFile(path, "x".repeat(1_000_001));
      await appendOrganiseTrace(dir, {
        mode: "auto",
        session: null,
        result: result(),
      });
      const kept = await readFile(path, "utf8");
      assert.strictEqual(kept.trim().split("\n").length, 1);
      const rotated = await readFile(`${path}.1`, "utf8");
      assert.strictEqual(rotated.length, 1_000_001);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  void it("never throws when the directory does not exist", async () => {
    await appendOrganiseTrace("/nonexistent/pi-autocommit", {
      mode: "auto",
      session: null,
      result: result(),
    });
  });
});
