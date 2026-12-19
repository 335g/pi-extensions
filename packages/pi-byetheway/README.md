# pi-byetheway

[日本語](./README.ja.md)

A side conversation space that reads the session context and never writes to it.
Run `/btw` mid-session, ask about what you have done so far, and close it without
leaving a trace in the session or in the agent's context. When you *do* want the
conclusion to survive, `ctrl+n` reformats the exchange into one message and sends
that to the main session.

## Install

```sh
pi install npm:@335g/pi-byetheway
```

`pi install` writes to the user settings (`~/.pi/agent/settings.json`). Add `-l` to write to the project settings
(`.pi/settings.json`) instead.

## Usage

- `/btw` — open the space

Keys:

| Key | Action |
|-----|--------|
| `Enter` | send the question |
| `Shift+Enter` | newline |
| `Esc` | stash the space and return to the main editor (state is kept) |
| `ctrl+d` | close and discard (asks first when there is anything to lose) |
| `ctrl+n` | hand the exchange to the main session (see below); text in the input becomes your own view |
| `ctrl+e` | toggle between full screen and the bottom half |
| `ctrl+t` | rewind: pick an earlier turn and go back to before it (see below) |
| `ctrl+g` | in the preview with text: write the message in `$VISUAL`/`$EDITOR` and send it when you save and quit (quitting without changes cancels; nowhere else) |
| `PageUp`, `PageDown`, `ctrl+f`, `ctrl+b` | scroll the history by one page |
| `Up` / `Down` | scroll the history by one line (cursor movement while the input is multi-line) |
| `ctrl+u` | scroll the history by five lines |
| mouse wheel | scroll the history (fullscreen mode only) |

`ctrl+g` is btw's own binding, so it keeps working if you disable pi's built-in one. To make the editor open only
here, put `{"app.editor.external": []}` in `~/.pi/agent/keybindings.json` (the main editor's `ctrl+g` and the
`ctx.ui.editor()` dialogs then stop opening `$EDITOR`).

These keys only apply while the btw panel has focus. The hand-off key is `ctrl+n` rather than the more obvious
`ctrl+p` because **`ctrl+p` cycles the model** in pi's main editor; pressing it there expecting a hand-off would
silently switch the model. `ctrl+n` is unbound in the main editor, so a stray press does nothing.

While a question is in flight the answer streams in, and the question you sent is already on screen. You can keep typing; `Enter` is ignored until it finishes.
A failed question is put back into the input so you do not retype it, and the reason
(provider error, empty answer, interrupted) is shown in the body above the input, not only in the footer.

While the newest line is in view, the panel follows the end as tokens arrive. Once you scroll back, the top line
stays put and the new lines grow below it, so reading back is not interrupted; scrolling down to the end resumes
the follow.

## Going back (`ctrl+t`)

`ctrl+t` lists the turns of the side conversation, opening on the newest one. `Up`/`Down` (or `k`/`j`) pick an
earlier turn, `Enter` drops that turn and everything after it, and puts its question back in the input so you can
edit it and ask again. `Esc` cancels and keeps the history. Like `/tree` in the main session, a question goes back
to the editor rather than being re-sent on its own; unlike `/tree`, the dropped turns are not kept as a branch to
return to.

`ctrl+t` only works in the chat, not while an answer or the rewrite is running, and it is btw's own binding: in the
main editor `ctrl+t` still collapses or expands thinking blocks.

## Handing the exchange to the session (`ctrl+n`)

The point of the space is that nothing leaks into the main session by accident, so the hand-off is explicit:

1. To add your own conclusion after a reply, type it in the input and press `ctrl+n` instead of `Enter`. It is not
   sent to the side model but recorded as your own view (labelled `your own view` in the history), and the rewrite
   builds on it while the AI's replies become evidence or alternatives. Where they disagree, your view wins.
1. `ctrl+n` asks for a focus.
2. `1`-`4` insert a preset (`Conclusion and evidence`, `Decision and reason`, `Open questions`, `Rejected options`).
   You can edit the text or type any other focus instead. Empty means the default focus.
3. `Enter` rewrites the whole exchange into one message and shows it.
4. The preview is editable. `Enter` sends it to the session and the agent starts answering; `ctrl+g` writes it in
   `$VISUAL`/`$EDITOR` and sends what you saved on quit (quitting without changes returns to the preview without
   sending); `Esc` cancels and drops the generated message, back to the chat; `ctrl+r` reformats. Deciding the message is
   the work, so there is no second Enter in the main editor. While the session is streaming the message is queued
   (`followUp`) instead of interrupting.

`5` skips the rewrite and previews the raw transcript, which is the escape hatch for when the rewrite misses.
The rewrite prompt says: write in the first person, keep attribution for the other side's proposals
("an alternative was ..."), build on your own view, and output only the message body. Attribution matters — without it the main agent
reads someone else's suggestion as your own decision.

## How the side answers differ from the session's

The side request uses the session's own system prompt so the answer knows the project (guidelines, project context,
cwd), but it is rewritten for a side conversation (`sideSystemPrompt` in `messages.ts`):

- The identity line is replaced: a thinking partner that never acts, not a coding agent that reads and edits files.
- `Available tools` is reduced to `read`, `grep`, `find`, `ls` and an allowlisted `bash`, and the guidelines that only
  make sense with the other tools ("Use bash for file operations…", "Show file paths clearly…") are removed.
- Pi's own documentation pointers are dropped; they are about pi, not about the user's work.

On top of that the btw suffix states what this space is for: sort out the thought and decide the one message to hand
to the session. Answers are meant to be concrete and long enough to be useful — name the object, the condition, the
reason and the consequence, quote file names, commands and log lines from the record, and say what breaks for each
option. Style is not inherited: extension-injected messages are dropped from the context, so a response style the
user switched on for the main session (an ADHD ruleset, for example) does not shape the side answers, which are read
carefully rather than fast.

## What is and is not sent

- Nothing is written to the session file. There are no `appendEntry` calls and no messages.
- The main agent's context is untouched until the panel sends the message.
- Extension-injected notes (`custom_message` entries: a response style, a state reminder) are dropped; they are
  instructions to the main agent, not part of the work being discussed.
- The tool definitions the btw request carries are the read-only ones (`read`, `grep`, `find`, `ls`) plus `bash`,
  which only runs programs on an allowlist (first word of the command). Everything
  else is refused before the shell starts, so the side space can look and query but not change the tree. They run
  locally with the session's cwd; at most 6 tool calls per question.
- The btw request carries the messages the main agent would have sent (the session branch with compaction applied),
  plus the exchange so far. The record is flattened to text:
  a tool result becomes `[read の出力] ...`, and a tool call inside a turn that also has prose becomes `[read]`.
  A turn that consists of nothing but tool calls is dropped, because keeping it would leave a `[bash]` line per call
  and read as an example of answering with a tool call. Images are replaced with `(画像は省略)`.
  On a long session that turns ~250 messages into ~35 without losing any prose.
- Because that prefix is identical to the main session's, providers with prefix caching usually charge the
  context at the cached rate. A long uncompacted session still means a large request per turn.

## The bash allowlist

`bash` in the side space runs a program only when the first word of the command is on the allowlist. The list lives in
this extension's own file, `.pi/pi-byetheway.json` (like `.pi/pi-autocommit.json`), and defaults to `rg`, `jq`.
When the file is missing, `/btw` creates it with only `rg` and `jq` allowed:

```json
{
  "bashAllow": ["git", "rg", "hc", "herdr-app"]
}
```

`"bashAllow": []` turns bash off; a broken file falls back to the defaults. The file is read when `/btw` opens, so
reopen the space after editing it.

The check is the first word only: once `git` is allowed, `git commit` runs. It keeps the side space from reaching a
tool nobody listed; it is not a sandbox.

## Limitations

- The btw agent can only look: `read`, `grep`, `find`, `ls`, and `bash` for programs on the allowlist. It cannot
  write or edit, and any other tool call is answered with an error result saying so.
- The bash check is the first word only, so `git commit` passes once `git` is allowed. It is a guardrail against
  accidents, not a sandbox.
- Tools are not just withheld, they are kept out of the request's view: the session prompt's `Available tools`
  list is emptied, the system suffix forbids writing a call, and tool-call syntax that still arrives as text
  (`<tool_call>`, `<function_calls>`, a `[bash]` line of its own) is stripped before it reaches the panel.
  When nothing is left after the strip, the panel reports an empty answer and puts the question back in the input.
- The context is a snapshot taken when `/btw` opens. Work done in the main session after that is not included.
  Reopening the space after a stash keeps the same snapshot.
- A stashed space is dropped when the session is replaced.

## Development

```sh
node packages/pi-byetheway/selfcheck.ts
```

Runs both self-checks: the context projection (tool-call and tool-result flattening, image dropping,
same-role merging, assistant metadata preservation) and the pi-facing surface (registered command/
shortcut/event, and that the private `ModelRuntime.stream` keeps its receiver).
