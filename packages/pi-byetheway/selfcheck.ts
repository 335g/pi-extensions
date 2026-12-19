/**
 * Self-check for the parts that only exist next to pi: the registered surface
 * and the private-runtime access. `node selfcheck.ts`
 */

import extension, { DEFAULT_BASH_ALLOW, editExternally, loadConfig, runtimeStream, sideBashTool, strings } from "./index.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demo, SIDE_TOOLS } from "./messages.ts";
import { createReadOnlyTools } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

demo();

const commands: string[] = [];
const sentUserMessages: unknown[][] = [];
const shortcuts: string[] = [];
const events: string[] = [];
let handler: ((args: unknown, ctx: unknown) => Promise<void>) | undefined;
const pi = {
	registerCommand: (name: string, options: { handler: typeof handler }) => {
		commands.push(name);
		handler = options.handler;
	},
	registerShortcut: (key: string) => shortcuts.push(key),
	on: (event: string) => events.push(event),
	sendUserMessage: (...args: unknown[]) => sentUserMessages.push(args),
} as never;

extension(pi);
if (commands.join() !== "btw") throw new Error(`unexpected commands: ${commands}`);
// No shortcut is registered: `alt+b` collides with the built-in editor binding for cursorWordLeft.
if (shortcuts.length > 0) throw new Error(`unexpected shortcuts: ${shortcuts}`);
if (events.join() !== "session_start") throw new Error(`unexpected events: ${events}`);

// Layout: the panel draws its own box, so a line of a different width breaks the
// side borders. Renders the real component through a stubbed TUI/theme.
const rows = 40;
const columns = 100;
const btwCwd = mkdtempSync(join(tmpdir(), "btw-cwd-"));
let panel: { render(width: number): string[] } | undefined;
// The panel renders itself and hands the message back through `done`; the TUI
// stub records the stop/start pair an external editor needs.
let panelDone: ((result: unknown) => void) | undefined;
let tuiStops = 0;
await handler!(undefined, {
	mode: "tui",
	cwd: btwCwd,
	model: { id: "m", provider: "p", baseUrl: "https://example.invalid" },
	getSystemPrompt: () => "system",
	modelRegistry: {},
	sessionManager: {
		getSessionId: () => "session",
		// A response style the user switched on for the main agent is injected as a
		// custom message; the side conversation must not inherit it.
		buildContextEntries: () => [
			{ type: "message", id: "a", parentId: null, message: { role: "user", content: [{ type: "text", text: "作業ログ" }], timestamp: 1 } },
			{ type: "custom_message", id: "b", parentId: "a", customType: "i-have-adhd-rules", content: [{ type: "text", text: "ADHD MODE ACTIVE" }], timestamp: 2 },
		],
	},
	isIdle: () => true,
	ui: {
		notify: () => {},
		custom: async (factory: (tui: unknown, theme: unknown, keys: unknown, done: unknown) => typeof panel) => {
			const theme = { fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => text, bold: (text: string) => text, dim: (text: string) => text };
			const done = (result: unknown) => {
				panelDone = result;
			};
			panel = factory(
				{
					terminal: { rows, columns },
					requestRender: () => {},
					stop: () => tuiStops++,
					start: () => {},
				},
				theme,
				{},
				done,
			);
			return { action: "close" };
		},
	},
});
const host = (panel as unknown as { host: { context: unknown } }).host;
const carried = JSON.stringify(host.context);
if (carried.includes("ADHD MODE ACTIVE")) throw new Error("an injected custom message reached the side context");
if (!carried.includes("作業ログ")) throw new Error("the session record was dropped from the side context");
const panelLines = panel!.render(columns);
const widths = new Set(panelLines.map((line) => visibleWidth(line)));
if (widths.size !== 1 || !widths.has(columns)) throw new Error(`panel lines are not ${columns} wide: ${[...widths]}`);
if (panelLines.length > rows) throw new Error(`panel is taller than the terminal: ${panelLines.length}`);
if (!panelLines[0]!.startsWith("╭") || !panelLines.at(-1)!.endsWith("╯")) {
	throw new Error("panel box is not closed with rounded corners");
}

// A question still in flight has no turn yet, so it is drawn from `asking`.
const view = panel as unknown as { asking: string; historyLines(width: number): string[] };
view.asking = "まだ答えのない質問";
if (!view.historyLines(columns - 6).join("\n").includes("まだ答えのない質問")) {
	throw new Error("the question in flight is not rendered");
}
view.asking = "";

// `ModelRuntime.stream` reaches for `this.prepareRequest`; extracting the method
// would drop the receiver and fail with "cannot read properties of undefined".
const registry = {
	runtime: {
		marker: 42,
		stream(this: { marker: number }) {
			return this.marker;
		},
	},
};
const stream = runtimeStream(registry) as unknown as () => number;
if (stream() !== 42) throw new Error("runtimeStream dropped the runtime receiver");
if (runtimeStream({}) !== undefined) throw new Error("runtimeStream must return undefined without a runtime");

// Scrolling: arrows work mid-draft while the draft is one line, and the wheel scrolls too.
const scroller = panel as unknown as {
	scroll: number;
	answer: string;
	chatEditor: { setText(text: string): void };
	handleInput(data: string): void;
	handleMouse(event: unknown): { handled?: boolean } | undefined;
};
scroller.answer = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
scroller.chatEditor.setText("typing");
scroller.handleInput("\x1b[A");
if (scroller.scroll !== 1) throw new Error(`up did not scroll mid-draft: ${scroller.scroll}`);
scroller.handleInput("\x1b[B");
if (scroller.scroll !== 0) throw new Error(`down did not scroll back: ${scroller.scroll}`);
scroller.chatEditor.setText("line one\nline two");
scroller.handleInput("\x1b[A");
if (scroller.scroll !== 0) throw new Error(`arrows must stay with the cursor on a multi-line draft: ${scroller.scroll}`);
scroller.chatEditor.setText("");
const wheel = { type: "wheel", button: "none", x: 0, y: 0, screenX: 0, screenY: 0, width: 80, height: 20, shift: false, alt: false, ctrl: false, wheelDelta: -3 };
if (scroller.handleMouse(wheel)?.handled !== true) throw new Error("wheel is not handled");
if (scroller.scroll !== 3) throw new Error(`wheel did not scroll: ${scroller.scroll}`);
scroller.handleInput("\x06"); // ctrl+f
if (scroller.scroll !== 0) throw new Error(`ctrl+f did not page down: ${scroller.scroll}`);
// ctrl+g must stay a preview-only key: anywhere else it would suspend the TUI for
// an editor the user did not ask for.
const handoff = panel as unknown as {
	mode: string;
	previewEditor: { setText(text: string): void; getText(): string };
	handleInput(data: string): void;
};
const ctrlG = "\x07";
handoff.mode = "chat";
handoff.handleInput(ctrlG);
if (tuiStops !== 0) throw new Error(`ctrl+g suspended the TUI in chat mode: ${tuiStops}`);
handoff.mode = "promote";
handoff.handleInput(ctrlG);
if (tuiStops !== 0) throw new Error(`ctrl+g suspended the TUI in promote mode: ${tuiStops}`);
handoff.mode = "preview";
handoff.previewEditor.setText("   ");
handoff.handleInput(ctrlG);
if (tuiStops !== 0) throw new Error(`ctrl+g opened the editor on an empty preview: ${tuiStops}`);

// External editor: `$EDITOR` gets the text on disk and its saved form comes back;
// a non-zero exit keeps the text the preview already had.
const editorDirectory = mkdtempSync(join(tmpdir(), "btw-selfcheck-"));
const editor = join(editorDirectory, "editor.sh");
process.env.VISUAL = "";
process.env.EDITOR = editor;
writeFileSync(editor, "#!/bin/sh\nprintf 'edited' >> \"$1\"\n", { mode: 0o755 });
const saved = await editExternally("draft\n");
if (saved !== "draft\nedited") throw new Error(`external editor did not round-trip: ${JSON.stringify(saved)}`);
writeFileSync(editor, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
if ((await editExternally("draft")) !== undefined) throw new Error("an aborted editor must keep the text");

// ... and in the preview it does suspend the TUI, then hands the saved text over.
writeFileSync(editor, "#!/bin/sh\nprintf 'tail' >> \"$1\"\n", { mode: 0o755 });
handoff.mode = "preview";
handoff.previewEditor.setText("head");
handoff.handleInput(ctrlG);
for (let i = 0; i < 200 && !panelDone; i++) await new Promise((resolve) => setTimeout(resolve, 20));
if (tuiStops !== 1) throw new Error(`the preview did not suspend the TUI once: ${tuiStops}`);
if ((panelDone as { action?: string; text?: string } | undefined)?.text !== "headtail") {
	throw new Error(`the preview did not hand over the edited text: ${JSON.stringify(panelDone)}`);
}
// Cancelling after the message was generated: Esc drops it and stays in the chat.
panelDone = undefined;
handoff.mode = "preview";
handoff.previewEditor.setText("generated");
handoff.handleInput("\x1b");
if (handoff.mode !== "chat") throw new Error(`Esc in the preview did not return to chat: ${handoff.mode}`);
if (handoff.previewEditor.getText() !== "") throw new Error("Esc in the preview kept the generated text");
if (panelDone !== undefined) throw new Error(`Esc in the preview exited the space: ${JSON.stringify(panelDone)}`);

// The editor cancels on a no-change exit: keep the preview, send nothing.
writeFileSync(editor, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
handoff.mode = "preview";
handoff.previewEditor.setText("kept");
handoff.handleInput(ctrlG);
await new Promise((resolve) => setTimeout(resolve, 600));
if (panelDone !== undefined) throw new Error(`an unchanged editor sent the message: ${JSON.stringify(panelDone)}`);
if (handoff.mode !== "preview" || handoff.previewEditor.getText() !== "kept") {
	throw new Error("an unchanged editor must keep the preview");
}
rmSync(editorDirectory, { recursive: true, force: true });

// Rewind: ctrl+t lists the turns, Up/Down picks, Enter drops the chosen turn and
// everything after it, and puts its question back in the input.
const rewind = panel as unknown as {
	mode: string;
	turns: { question: string; answer: string }[];
	chatEditor: { setText(text: string): void; getText(): string };
	rewindIndex: number;
	handleInput(data: string): void;
};
handoff.mode = "chat";
rewind.turns = [
	{ question: "first question", answer: "first answer" },
	{ question: "second question\nwith a second line", answer: "second answer" },
	{ question: "third question", answer: "third answer" },
];
handoff.handleInput("\x14"); // ctrl+t
if (rewind.mode !== "rewind") throw new Error(`ctrl+t did not open the rewind picker: ${rewind.mode}`);
if (rewind.rewindIndex !== 2) throw new Error(`the picker must start at the newest turn: ${rewind.rewindIndex}`);
const rewindLines = panel!.render(columns);
if (new Set(rewindLines.map((line) => visibleWidth(line))).size !== 1) throw new Error("rewind rows broke the panel width");
if (!rewindLines.join("\n").includes("third question")) throw new Error("the rewind picker did not list the turns");
handoff.handleInput("\x1b[A"); // up
if (rewind.rewindIndex !== 1) throw new Error(`up did not move the rewind picker: ${rewind.rewindIndex}`);
handoff.handleInput("\r");
if (rewind.mode !== "chat") throw new Error(`Enter did not leave the rewind picker: ${rewind.mode}`);
if (rewind.turns.length !== 1 || rewind.turns[0]!.question !== "first question") {
	throw new Error(`rewinding kept the wrong turns: ${JSON.stringify(rewind.turns)}`);
}
if (!rewind.chatEditor.getText().startsWith("second question")) {
	throw new Error(`rewinding did not restore the question: ${JSON.stringify(rewind.chatEditor.getText())}`);
}
// Esc leaves the history alone; an empty history never opens the picker.
rewind.turns = [
	{ question: "q1", answer: "a1" },
	{ question: "q2", answer: "a2" },
];
handoff.handleInput("\x14");
if (rewind.mode !== "rewind") throw new Error("the picker did not reopen");
handoff.handleInput("\x1b");
if (rewind.mode !== "chat") throw new Error(`Esc did not cancel the rewind picker: ${rewind.mode}`);
if (rewind.turns.length !== 2) throw new Error("Esc dropped turns");
rewind.turns = [];
handoff.handleInput("\x14");
if (rewind.mode !== "chat") throw new Error(`ctrl+t entered the picker with nothing to rewind: ${rewind.mode}`);
rewind.turns = [{ question: "kept", answer: "kept" }];

// The allowlist lives in the extension's own file: `.pi/pi-byetheway.json`.
const allowProbe = mkdtempSync(join(tmpdir(), "btw-allow-"));
const writeConfig = (root: string, config: unknown) => {
	mkdirSync(join(root, ".pi"), { recursive: true });
	writeFileSync(join(root, ".pi", "pi-byetheway.json"), JSON.stringify(config));
};
if (loadConfig(allowProbe).bashAllow.join() !== DEFAULT_BASH_ALLOW.join()) {
	throw new Error(`a project without a config must use the default allowlist: ${loadConfig(allowProbe).bashAllow}`);
}
writeConfig(allowProbe, { bashAllow: ["rg", " hc ", 3] });
if (loadConfig(allowProbe).bashAllow.join() !== "rg,hc") throw new Error(`the config was not read: ${loadConfig(allowProbe).bashAllow}`);
writeConfig(allowProbe, { bashAllow: [] });
if (loadConfig(allowProbe).bashAllow.length !== 0) throw new Error("an empty bashAllow must turn bash off");
writeFileSync(join(allowProbe, ".pi", "pi-byetheway.json"), "{ not json");
if (loadConfig(allowProbe).bashAllow.join() !== DEFAULT_BASH_ALLOW.join()) {
	throw new Error("a broken config must fall back to the defaults");
}
rmSync(allowProbe, { recursive: true, force: true });

// The prompt's tool list and the tools actually handed over must be the same set.
const offered = [...createReadOnlyTools(process.cwd()).map((tool) => tool.name), sideBashTool(process.cwd()).name];
if (offered.join() !== Object.keys(SIDE_TOOLS).join()) {
	throw new Error(`side tools drifted: prompt ${Object.keys(SIDE_TOOLS).join()} vs request ${offered.join()}`);
}

// bash is gated on the allowlist before the shell starts.
const bash = sideBashTool(process.cwd());
const okRun = await bash.execute("b1", { command: `${DEFAULT_BASH_ALLOW[0]} --version` });
if (okRun.content.length === 0) throw new Error("an allowlisted program produced no output");
for (const command of ["rm -rf /tmp/btw-should-not-run", "echo hi", "  "]) {
	let refused = false;
	try {
		await bash.execute("b2", { command });
	} catch (error) {
		refused = /許可リスト/.test(String(error));
	}
	if (!refused) throw new Error(`bash ran a command that is not allowlisted: ${command}`);
}

// The side space may read files and nothing else: one tool round, then the answer.
const toolPanel = panel as unknown as {
	host: { registry: unknown; tools: unknown[]; context: unknown[] };
	run(question: string): Promise<void>;
	turns: { question: string; answer: string }[];
};
const requests: { messages: { role: string; content: unknown }[] }[] = [];
toolPanel.host.tools = [
	{
		name: "read",
		description: "read a file",
		parameters: {},
		execute: async (_id: string, params: { path: string }) => ({ content: [{ type: "text", text: `CONTENT:${params.path}` }] }),
	},
];
toolPanel.host.registry = {
	runtime: {
		stream(_model: unknown, context: { messages: { role: string; content: unknown }[] }) {
			requests.push(context);
			const round = requests.length;
			return (async function* () {
				if (round === 1) {
					yield {
						type: "done",
						reason: "toolUse",
						message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } }] },
					};
					return;
				}
				yield { type: "text_delta", delta: "答え" };
				yield { type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text: "答え" }] } };
			})();
		},
	},
};
await toolPanel.run("q");
if (toolPanel.turns.at(-1)?.answer !== "答え") throw new Error(`the tool round did not answer: ${JSON.stringify(toolPanel.turns)}`);
if (!JSON.stringify(requests[1]?.messages ?? []).includes("CONTENT:a.ts")) {
	throw new Error("the read result was not sent back to the model");
}

// Handing over sends: the user decided the message in the panel, so there is no
// second Enter in the main editor.
const editorTexts: string[] = [];
await handler!(undefined, {
	mode: "tui",
	cwd: btwCwd,
	model: { id: "m", provider: "p", baseUrl: "https://example.invalid" },
	getSystemPrompt: () => "system",
	modelRegistry: {},
	sessionManager: { getSessionId: () => "session", buildContextEntries: () => [] },
	isIdle: () => true,
	ui: {
		notify: () => {},
		setEditorText: (text: string) => editorTexts.push(text),
		custom: async () => ({ action: "send", text: "決定事項" }),
	},
});
if (sentUserMessages.length !== 1 || sentUserMessages[0]![0] !== "決定事項") {
	throw new Error(`the preview was not sent: ${JSON.stringify(sentUserMessages)}`);
}
if (editorTexts.length !== 0) throw new Error(`the preview was pasted into the editor instead: ${editorTexts}`);

// Language: an exported-but-empty LC_ALL must not flip the panel to English.
const savedEnv = { LC_ALL: process.env.LC_ALL, LC_MESSAGES: process.env.LC_MESSAGES, LANG: process.env.LANG };
process.env.LC_ALL = "";
process.env.LC_MESSAGES = "";
process.env.LANG = "ja_JP.UTF-8";
if (strings().presets[0] !== "結論と根拠") throw new Error("an empty LC_ALL flipped the panel to English");
process.env.LC_ALL = "en_US.UTF-8";
if (strings().presets[0] !== "Conclusion and evidence") throw new Error("LC_ALL must win over LANG");
for (const [key, value] of Object.entries(savedEnv)) {
	if (value === undefined) delete process.env[key];
	else process.env[key] = value;
}

// The first /btw in a project without a config writes the starter file.
const starter = JSON.parse(readFileSync(join(btwCwd, ".pi", "pi-byetheway.json"), "utf8")) as { bashAllow: string[] };
if (starter.bashAllow.join() !== "rg,jq") throw new Error(`unexpected starter config: ${JSON.stringify(starter)}`);
rmSync(btwCwd, { recursive: true, force: true });

console.log("pi-byetheway: ok");
