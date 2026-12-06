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
| `ctrl+g` | in the preview: write the message in `$VISUAL`/`$EDITOR` and save it into the main editor |
| `PageUp`, `PageDown`, `ctrl+f`, `ctrl+b` | scroll the history by one page |
| `Up` / `Down` | scroll the history by one line (cursor movement while the input is multi-line) |
| `ctrl+u` | scroll the history by five lines |
| mouse wheel | scroll the history (fullscreen mode only) |

These keys only apply while the btw panel has focus. The hand-off key is `ctrl+n` rather than the more obvious
`ctrl+p` because **`ctrl+p` cycles the model** in pi's main editor; pressing it there expecting a hand-off would
silently switch the model. `ctrl+n` is unbound in the main editor, so a stray press does nothing.

While a question is in flight the answer streams in, and the question you sent is already on screen. You can keep typing; `Enter` is ignored until it finishes.
A failed question is put back into the input so you do not retype it, and the reason
(provider error, empty answer, interrupted) is shown in the body above the input, not only in the footer.

While the newest line is in view, the panel follows the end as tokens arrive. Once you scroll back, the top line
stays put and the new lines grow below it, so reading back is not interrupted; scrolling down to the end resumes
the follow.

## Handing the exchange to the session (`ctrl+n`)

The point of the space is that nothing leaks into the main session by accident, so the hand-off is explicit:

1. To add your own conclusion after a reply, type it in the input and press `ctrl+n` instead of `Enter`. It is not
   sent to the side model but recorded as your own view (labelled `your own view` in the history), and the rewrite
   builds on it while the AI's replies become evidence or alternatives. Where they disagree, your view wins.
1. `ctrl+n` asks for a focus.
2. `1`-`4` insert a preset (`Conclusion and evidence`, `Decision and reason`, `Open questions`, `Rejected options`).
   You can edit the text or type any other focus instead. Empty means the default focus.
3. `Enter` rewrites the whole exchange into one message and shows it.
4. The preview is editable. `Enter` puts it into the main editor, where you send it with `Enter`; `Esc` goes back;
   `ctrl+g` writes the preview in `$VISUAL`/`$EDITOR` instead and the saved text goes straight into the main editor;
   `ctrl+r` reformats. The last step stays yours because `sendUserMessage` always starts a turn: sending straight
   from the preview would have the agent answer its own summary.

`5` skips the rewrite and previews the raw transcript, which is the escape hatch for when the rewrite misses.
The rewrite prompt says: write in the first person, keep attribution for the other side's proposals
("an alternative was ..."), build on your own view, and output only the message body. Attribution matters — without it the main agent
reads someone else's suggestion as your own decision.

## How the side answers differ from the session's

The side request uses the session's own system prompt so the answer knows the project (guidelines, project context,
cwd), but it is rewritten for a side conversation (`sideSystemPrompt` in `messages.ts`):

- The identity line is replaced: a thinking partner that never acts, not a coding agent that reads and edits files.
- `Available tools` is emptied, and the guidelines that only make sense with tools ("Use bash for file operations…",
  "Show file paths clearly…") are removed.
- Pi's own documentation pointers are dropped; they are about pi, not about the user's work.

On top of that the btw suffix states what this space is for: sort out the thought and decide the one message to hand
to the session. Three to six lines by default, one point at a time, two or three options with one-line trade-offs,
"not in the record" instead of guessing, one question back when a premise is shaky, and a closing
`Hand to the session: ...` line once it comes together.

## What is and is not sent

- Nothing is written to the session file. There are no `appendEntry` calls and no messages.
- The main agent's context is untouched until you send the message from the main editor.
- The btw request carries the messages the main agent would have sent (the session branch with compaction applied),
  plus the exchange so far. It carries **no tool definitions**, so the record is flattened to text:
  a tool result becomes `[read の出力] ...`, and a tool call inside a turn that also has prose becomes `[read]`.
  A turn that consists of nothing but tool calls is dropped, because keeping it would leave a `[bash]` line per call
  and read as an example of answering with a tool call. Images are replaced with `(画像は省略)`.
  On a long session that turns ~250 messages into ~35 without losing any prose.
- Because that prefix is identical to the main session's, providers with prefix caching usually charge the
  context at the cached rate. A long uncompacted session still means a large request per turn.

## Limitations

- The btw agent cannot read files or run commands; it only reasons over the session context. Read-only tools
  (`read`, `grep`, `find`, `ls`) are the planned next step.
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
