# @335g/pi-turn-review

Pi extension: a single command, `/review`, that judges the **last turn only**. It reads what the model thought, which tools it
called, what the tools returned, and what it finally said, then asks the current model for a rubric-based review.

日本語版は [README.ja.md](./README.ja.md)。

## Install

```sh
pi install @335g/pi-turn-review
```

## Use

```text
/review
```

Output appears in the chat as a review card (a durable entry, not sent to the LLM) with five sections:

| Section | Content |
|---------|---------|
| `## 採点` | 思考 / 行動 / 応答, each out of 5, plus one line of why |
| `## 思考` | Which assumptions were checked and which were missed, quoting the log |
| `## 行動` | Every tool call in order: needed, wasted, or missing |
| `## 応答` | Fit to the instruction, whether verification showed up in the answer |
| `## 直すなら` | Up to 3 next-turn actions, one line each |

The turn starts at the last user message and ends at the current end of the branch. Nothing older is sent.

## Notes

- The reviewer is the current model (`ctx.model`). Switch models with `/model` to get a second opinion.
- Tool arguments are clipped at 600 characters, tool results at 1200, and the whole log at 40000. Long turns are cut at the tail
  with a marker.
- The review is stored as a `turn-review` custom entry, so it survives `/reload` but is not part of the model's context.
- Repeated `/review` calls append a new card each time; each card records the model and tool-call count it saw.

## How it works

`index.ts` registers the command and the entry renderer; `src/turn.ts` extracts the turn and builds the prompt and is unit
tested with `npm test`.
