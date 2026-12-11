# pi-timeline

Keeps the agent's task plan on one line above the prompt, and opens the full list on `alt+t`. A minimal take on DSH's official timeline plugin.

```
timeline  3/7  ████░░░░░░  ▶ write widget 1m20s  !1
```

## Install

```sh
pi install @335g/pi-timeline
```

## Commands

| Command | Action |
|---|---|
| `/timeline` | Open the full task view (same as `alt+t`) |
| `/timeline-reset` | Clear the plan and the footer line |
| `alt+t` | Open the full task view (shortcut) |

## What you see

- One line: progress bar, done/total, the running task with elapsed time, how many tasks are blocked.
- `alt+t` (or `/timeline`): a full screen with the task tree, statuses, durations and total active time. Notes and results open under a task with `enter`.
- The screen repaints once a second only while it is open; nothing ticks in the background.

## The `timeline` tool

The model publishes the plan with one tool. Tasks are matched by id: an existing id updates that task, a new id appends it, and tasks not mentioned stay. Reusing an id keeps its timings.

When the previous plan is all `done` and a new id arrives, the finished list is cleared automatically and replaced by the new plan.

```json
{ "tasks": [
  { "id": "1", "title": "Plan the change", "status": "done", "result": "Broke it into 3 tasks" },
  { "id": "2", "title": "Write the widget", "status": "active" },
  { "id": "2.1", "title": "Truncate the lines", "parent": "2" },
  { "id": "3", "title": "Run the tests", "status": "blocked", "note": "waiting on typecheck" }
] }
```

- `status`: `pending` (default), `active`, `done`, `blocked`.
- `result`: a one-line conclusion when a task is done (in `/timeline`, select the task and press `enter` to expand it as `→ ...`).
- Only the moment a task becomes `active` and the moment it becomes `done` are stored; the duration is the difference.
- Empty ids, empty titles and duplicate ids are dropped. A parent that does not exist is treated as a root.
- When new work arrives mid-plan, send only the new tasks; the existing ones stay.

## State and persistence

The plan is stored with `pi.appendEntry("pi-timeline", ...)` in the session JSONL, and restored from the latest entry on the current branch after a resume, a fork or `/reload`.

The same plan is mirrored to `~/.pi/agent/timeline/<folder>.json` (the working folder mirrored under the agent directory, `PI_CODING_AGENT_DIR` honored) so a Herdr pane can read it without touching your repo.

`/timeline-reset` clears the plan, the footer line and the Herdr copy by hand (it persists the empty state, so it is
not restored). The mirror file is removed rather than emptied, so a Herdr Timeline pane falls back to its "no timeline
yet" state instead of showing a stale, empty plan.

## Settings

In `~/.pi/agent/settings.json` (or a project's `.pi/settings.json`):

```json
{ "piTimeline": { "footer": "plain" } }
```

`bar` (the default) puts `done/total` and the bar in the footer row. `plain` keeps the label, the running task and its time, and drops the ratio and the bar — for when [pi-timeline-herdr-view](../pi-timeline-herdr-view) already shows them. Read at `session_start`, so `/reload` picks up a change.

## Keys

| Key | Action |
|---|---|
| `alt+t` | Open the timeline |
| `esc` / `q` / `ctrl+c` | Close |
| `↑` `↓` | Move the selection (the view follows) |
| `enter` | Expand / collapse the selected task's note and result |
| `pageUp` `pageDown` | Move the selection a page at a time |

## Limits

- There is no persistent pane. It adds one row below Pi's built-in footer, so detail lives behind the shortcut.
- No periodic reports: nothing is injected into the model. Open the view when you want it.
- Subagent progress is not tracked. Add a row for it by hand.

## Development

```sh
npm test           # logic in src/timeline.ts
node selfcheck.ts  # wiring: tool, footer row, full view, restore (stub API)
```
