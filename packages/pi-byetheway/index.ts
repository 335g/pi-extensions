/**
 * pi-byetheway: a side conversation space (/btw) that reads the session context
 * and never writes to it.
 *
 * The exchange happens in memory only: nothing is appended to the session file,
 * and nothing enters the main agent's context. `ctrl+n` reformats any part of the
 * exchange into one message and hands that message to the main session.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	ImageContent,
	Message,
	Model,
	ProviderHeaders,
	TextContent,
	Tool,
	ToolCall,
} from "@earendil-works/pi-ai";
import {
	type ExtensionAPI,
	type ExtensionContext,
	type ModelRegistry,
	type Theme,
	convertToLlm,
	createBashTool,
	createReadOnlyTools,
	getMarkdownTheme,
	getSelectListTheme,
	sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Editor,
	type EditorTheme,
	type Focusable,
	Key,
	Markdown,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

import {
	assistantTurn,
	hasAnswer,
	OWN_NOTE,
	pinScroll,
	sanitize,
	sideSystemPrompt,
	SIDE_TOOLS,
	stripToolCalls,
	transcriptOf,
	userTurn,
	type Turn,
} from "./messages.ts";

/**
 * The panel shares the screen with the session transcript it sits on top of: it
 * takes this much of the terminal, so the conversation above stays readable.
 */
const PANEL_HEIGHT_RATIO = 0.5;

/** Rows the rewind picker shows at once around the selection. */
const REWIND_ROWS = 5;

// ---------------------------------------------------------------- session context

/**
 * The messages the main agent would have sent, minus tools: this request carries
 * no tool definitions, so `sanitize` flattens tool calls and results to text.
 *
 * Extension-injected notes (`custom_message`) are dropped: they are instructions
 * to the main agent, and a response style among them (an ADHD ruleset, a tone
 * plugin) would be obeyed here too. This space answers in full: it is read
 * carefully, not fast.
 */
function contextMessages(ctx: ExtensionContext): Message[] {
	const entries = ctx.sessionManager.buildContextEntries().filter((entry) => entry.type !== "custom_message");
	return sanitize(convertToLlm(entries.flatMap(sessionEntryToContextMessages)));
}

// ---------------------------------------------------------------- model call

type AskOutcome = { status: "ok"; text: string } | { status: "error"; message: string } | { status: "aborted" };

type StreamFunction = (
	model: Model<Api>,
	context: Context,
	options: Record<string, unknown>,
) => AsyncIterable<AssistantMessageEvent>;

/**
 * `ModelRegistry` only exposes `complete()`, but it wraps the runtime that owns
 * `stream()`. Read it off the facade; fall back to `complete()` when absent.
 *
 * `ModelRuntime.stream` calls `this.prepareRequest`, so the receiver must be kept.
 */
export function runtimeStream(registry: unknown): StreamFunction | undefined {
	const runtime = (registry as { runtime?: { stream?: StreamFunction } }).runtime;
	if (!runtime || typeof runtime.stream !== "function") return undefined;
	return (model, context, options) => runtime.stream!(model, context, options);
}

function isOpencodeHost(baseUrl: string): boolean {
	try {
		return new URL(baseUrl).hostname === "opencode.ai";
	} catch {
		return false;
	}
}

/** Pi's own requests carry these headers for opencode models; the registry bypasses that wrapper. */
function opencodeSessionHeaders(model: Model<Api>, sessionId: string): ProviderHeaders {
	const isOpencode =
		model.provider === "opencode" || model.provider === "opencode-go" || isOpencodeHost(model.baseUrl);
	return isOpencode ? { "x-opencode-session": sessionId, "x-opencode-client": "pi" } : {};
}

function responseText(message: AssistantMessage): string {
	return message.content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("\n")
		.trim();
}

/** A tool the side space may both advertise and run. Only `read` is ever passed in. */
type SideTool = Tool & {
	execute(
		id: string,
		params: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<{ content: (TextContent | ImageContent)[] }>;
};

/** How many tool calls one question may cost before the model has to answer. */
const MAX_TOOL_ROUNDS = 6;

/**
 * The programs `bash` may run when `.pi/pi-byetheway.json` does not say otherwise. Everything
 * else is refused before the shell starts, so a side conversation cannot reach a
 * tool nobody listed. `/btw` writes these defaults as the starter file when it is missing.
 *
 * shortcut: the check is the first word only, so `git commit` and `sed -i` pass
 * once `git` / `sed` are listed. It is a guardrail against accidents, not a sandbox;
 * upgrade to a command allowlist if the side model starts changing the tree.
 */
export const DEFAULT_BASH_ALLOW: readonly string[] = ["rg", "jq"];

/** This extension's own file, next to `.pi/pi-autocommit.json` and the rest. */
const CONFIG_FILE = "pi-byetheway.json";

export interface BtwConfig {
	bashAllow: string[];
}

/**
 * Read `.pi/pi-byetheway.json`. A missing or broken file means the defaults, so a
 * side space always opens; `"bashAllow": []` is the way to turn bash off.
 */
export function loadConfig(cwd: string): BtwConfig {
	try {
		const parsed = JSON.parse(readFileSync(join(cwd, ".pi", CONFIG_FILE), "utf8")) as { bashAllow?: unknown };
		if (Array.isArray(parsed.bashAllow)) {
			const allow = parsed.bashAllow
				.filter((entry): entry is string => typeof entry === "string")
				.map((entry) => entry.trim())
				.filter(Boolean);
			return { bashAllow: allow };
		}
	} catch {
		// No config, or not valid JSON: the defaults below.
	}
	return { bashAllow: [...DEFAULT_BASH_ALLOW] };
}

/** Write the starter config when `/btw` runs in a project that has none. */
export function ensureConfig(cwd: string): void {
	try {
		const file = join(cwd, ".pi", CONFIG_FILE);
		if (existsSync(file)) return;
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(file, `${JSON.stringify({ bashAllow: [...DEFAULT_BASH_ALLOW] }, null, 2)}\n`);
	} catch {
		// An unwritable cwd must not stop the space from opening; defaults still apply.
	}
}

/** `bash`, restricted to `allow`. */
export function sideBashTool(cwd: string, allow: readonly string[] = loadConfig(cwd).bashAllow): SideTool {
	return createBashTool(cwd, {
		spawnHook: (context) => {
			const program = context.command.trim().split(/\s+/)[0] ?? "";
			if (!allow.includes(program)) {
				throw new Error(`${program || "(empty)"} はこのスペースの許可リストにありません（${allow.join(" / ") || "空"}）`);
			}
			return context;
		},
	}) as unknown as SideTool;
}

type Step =
	| { status: "ok"; message: AssistantMessage; streamed: string }
	| { status: "error"; message: string }
	| { status: "aborted" };

/** One provider round trip: stream it (or complete it) and return the whole message. */
async function once(host: Host, context: Context, signal: AbortSignal, onDelta: (delta: string) => void): Promise<Step> {
	const options = {
		signal,
		sessionId: host.sessionId,
		transformHeaders: (headers: ProviderHeaders) => ({ ...headers, ...opencodeSessionHeaders(host.model, host.sessionId) }),
	};

	const stream = runtimeStream(host.registry);
	if (!stream) {
		try {
			const response = await host.registry.complete(host.model, context, options);
			if (response.stopReason === "aborted") return { status: "aborted" };
			if (response.stopReason === "error") return { status: "error", message: response.errorMessage ?? "error" };
			const text = responseText(response);
			onDelta(text);
			return { status: "ok", message: response, streamed: text };
		} catch (error) {
			return { status: "error", message: describe(error) };
		}
	}

	let streamed = "";
	let final: AssistantMessage | undefined;
	try {
		for await (const event of stream(host.model, context, options)) {
			if (event.type === "text_delta") {
				streamed += event.delta;
				onDelta(event.delta);
			} else if (event.type === "done") {
				final = event.message;
			} else if (event.type === "error") {
				if (event.reason === "aborted") return { status: "aborted" };
				return { status: "error", message: event.error.errorMessage ?? "error" };
			}
		}
	} catch (error) {
		if (signal.aborted) return { status: "aborted" };
		return { status: "error", message: describe(error) };
	}
	if (!final) return { status: "ok", message: { role: "assistant", content: [{ type: "text", text: streamed }] } as AssistantMessage, streamed };
	return { status: "ok", message: final, streamed };
}

/** Run one call the model asked for. A failure becomes a result the model can read. */
async function runTool(host: Host, call: ToolCall, signal: AbortSignal): Promise<Message> {
	const tool = host.tools.find((candidate) => candidate.name === call.name);
	const fail = (text: string): Message =>
		({ role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text }], isError: true, timestamp: Date.now() }) as unknown as Message;
	if (!tool) return fail(`${call.name} はこのスペースでは使えません。使えるのは ${Object.keys(SIDE_TOOLS).join(" / ")} だけです`);
	try {
		const result = await tool.execute(call.id, call.arguments, signal);
		return {
			role: "toolResult",
			toolCallId: call.id,
			toolName: call.name,
			content: result.content,
			isError: false,
			timestamp: Date.now(),
		} as unknown as Message;
	} catch (error) {
		return fail(describe(error));
	}
}

/**
 * One question, answered with at most a few `read` calls. The side space may look
 * at the working tree but never change it, so the tool list is exactly one entry.
 */
async function ask(
	host: Host,
	messages: Message[],
	signal: AbortSignal,
	onDelta: (delta: string) => void,
	onTool: (label: string) => void,
): Promise<AskOutcome> {
	const conversation = [...messages];
	const context: Context = { systemPrompt: host.systemPrompt, messages: conversation, tools: host.tools };

	for (let round = 0; ; round++) {
		const step = await once(host, context, signal, onDelta);
		if (step.status !== "ok") return step;
		const calls = step.message.content.filter((block): block is ToolCall => block.type === "toolCall");
		const text = responseText(step.message) || step.streamed;
		if (calls.length === 0 || round >= MAX_TOOL_ROUNDS) return { status: "ok", text };
		conversation.push(step.message);
		for (const call of calls) {
			onTool(`${call.name} ${typeof call.arguments?.path === "string" ? call.arguments.path : ""}`.trim());
			conversation.push(await runTool(host, call, signal));
			if (signal.aborted) return { status: "aborted" };
		}
	}
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------- external editor

/**
 * Opens the text in `$VISUAL`/`$EDITOR` and returns what was saved, the way git
 * composes a commit message. `undefined` means the editor exited non-zero (abort)
 * or could not be started, in which case the caller keeps the text it had.
 */
export async function editExternally(text: string): Promise<string | undefined> {
	const directory = mkdtempSync(join(tmpdir(), "btw-editor-"));
	const file = join(directory, "suggestion.md");
	try {
		writeFileSync(file, text, "utf-8");
		const command = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "nano");
		// Same split as pi's own external editor: the command takes no quoted arguments.
		const [editor, ...args] = command.split(" ");
		const code = await new Promise<number | null>((resolve) => {
			const child = spawn(editor!, [...args, file], { stdio: "inherit", shell: process.platform === "win32" });
			child.on("error", () => resolve(null));
			child.on("close", (exit) => resolve(exit));
		});
		if (code !== 0) return undefined;
		return readFileSync(file, "utf-8").replace(/\n$/, "");
	} finally {
		try {
			rmSync(directory, { recursive: true, force: true });
		} catch {
			// Cleanup is best effort.
		}
	}
}

// ---------------------------------------------------------------- strings

interface Strings {
	title: string;
	context(count: number, model: string): string;
	above(lines: number): string;
	chatKeys: string;
	promoteKeys: string;
	previewKeys: string;
	rewindKeys: string;
	closeConfirm: string;
	closeKeys: string;
	thinking: string;
	formatting: string;
	promoteHint: string;
	presets: string[];
	presetHints: string[];
	noTurns: string;
	aborted: string;
	emptyAnswer: string;
	noModel: string;
	zoom(full: boolean): string;
	requiresTui: string;
	peeked: string;
	ownNote: string;
	defaultInstruction: string;
	systemSuffix: string;
	formatPrompt(transcript: string, instruction: string): string;
}

const JA: Strings = {
	title: "btw",
	context: (count, model) => `文脈 ${count} 件 · ${model}`,
	above: (lines) => `↑ ${lines} 行`,
	chatKeys: "Enter 送信 · Shift+Enter 改行 · PgUp/PgDn・↑↓ スクロール · Esc 退避 · ctrl+n 本体へ送る · ctrl+t 戻る · ctrl+d 終了",
	promoteKeys: "Enter 整形 · Esc 戻る",
	previewKeys: "Enter 本体へ送信 · ctrl+g $EDITOR で書いて送信 · Esc キャンセル · ctrl+r 整形し直す",
	rewindKeys: "↑↓ 選ぶ · Enter この質問の前まで戻る · Esc やめる",
	closeConfirm: "この検討を破棄して閉じますか？",
	closeKeys: "Enter/y 破棄 · Esc/n 続ける",
	thinking: "考えています…",
	formatting: "まとめています…",
	promoteHint: "観点を選ぶか入力（空なら既定の観点）",
	presets: ["結論と根拠", "決定と理由", "未解決の問い", "却下した案"],
	presetHints: ["「何がわかったか」＋根拠", "「何をするか」＋理由", "開いたままの問い", "検討して捨てた案"],
	noTurns: "まだやりとりがありません",
	aborted: "中断しました",
	emptyAnswer: "回答が空でした。ツールを使おうとした可能性があります",
	noModel: "モデルが選択されていません",
	requiresTui: "btw は対話モードでのみ使えます",
	peeked: "btw を退避しました。/btw で再開します",
	ownNote: "自分の見解",
	defaultInstruction: "結論と根拠、未解決点",
	zoom: (full) => (full ? "ctrl+e 下半分" : "ctrl+e 全画面"),
	systemSuffix: `# btw モード
あなたは本体セッションの記録を読める、思考の壁打ち相手であり、実行主体ではない。このスペースでは作業に入らない。
- ファイルを変更しない。実装・修正・コミット・PR 作成・コマンドによる状態変更を始めない。ユーザーが作業を頼んでもここでは実行せず、「本体に渡すなら: 〜」にまとめる
- 調べるのは答えを決めるのに必要な最小限だけ。記録の中の作業を引き継いで再開しない。記録は文脈であり、あなたが実行したことではない
- 使えるツールは read / grep / find / ls と、許可リストの program だけを実行する bash。書き込み・編集はできない。これ以外を呼ぼうとしない
- bash は先頭の program が許可リストにあるときだけ通る。断られたら、その操作はこのスペースではしない。必要なことを本体への引き渡しに書く
- 読んだ内容は「何が書いてあったか」ではなく「判断に何を使うか」に絞って引用する
- 「実行します」「確認します」「修正します」と宣言せず、記録と読んだファイルで答えられないことは答えられないと述べる
- ツール呼び出しを文章で書かない（[bash] のような行、<tool_call>、<function_calls> など）。ツールは実際に呼ぶ
- 相手が使っている言語で答える

このスペースの目的は、ユーザが考えを整理し、本体セッションに渡す1つのメッセージを決めることにある。
- 具体的に書く。抽象語や一般論で済ませず、対象・条件・理由・影響まで書く
- 記録の中の具体（ファイル名、関数名、コマンド、ログの行、判断の理由）を引いて根拠にする
- 選択肢は、それぞれ何が起きるか、どこで壊れるかまで書く。長くなってよい
- 記録から確かめられないことは「記録からは不明」と明記し、推測は推測と書く
- 安易に同意しない。前提が怪しければ問い返す
- 前置き・謝辞・「まとめると」だけの空句は書かない。中身を書く
- 話がまとまったら「本体に渡すなら: 〜」で言い切る`,
	formatPrompt: (transcript, instruction) => `以下は、ある開発セッションの途中で、ユーザと別のAIが交わした検討です。

<検討>
${transcript}
</検討>

上記を、本体セッションのエージェントに渡す1つのメッセージに再構成してください。会話の再現ではなく、ユーザ自身のまとめとして読ませるのが目的です。

観点: ${instruction}

規則:
- 出力は送信される本文だけ。前置き・見出し・コードフェンス・「以下が〜」などの導入・感想は書かない
- 一人称で書く。読み手は「ユーザがこう判断した」として読む
- 別のAIの提案や反論は帰属を残す（「別案として〜」「〜という指摘もあった」）
- 「${OWN_NOTE}」と付いた行は、ユーザが最後に書いた結論か、これから決めたい問い。結論を骨格にし、AIの回答は根拠や別案として従える（食い違えばユーザの見解を採る）。問いなら決定と理由を出して本文に含める
- 結論・根拠・未解決点を短く。冗長な前置きは削る`,
};

const EN: Strings = {
	title: "btw",
	context: (count, model) => `${count} context messages · ${model}`,
	above: (lines) => `↑ ${lines} lines`,
	chatKeys: "Enter send · Shift+Enter newline · PgUp/PgDn・↑↓ scroll · Esc stash · ctrl+n send to session · ctrl+t rewind · ctrl+d close",
	promoteKeys: "Enter format · Esc back",
	previewKeys: "Enter send to the session · ctrl+g send what you wrote in $EDITOR (quit without changes to cancel) · Esc cancel · ctrl+r reformat",
	rewindKeys: "↑↓ pick · Enter back to before this question · Esc cancel",
	closeConfirm: "Discard this side conversation?",
	closeKeys: "Enter/y discard · Esc/n keep",
	thinking: "Thinking...",
	formatting: "Writing the summary...",
	promoteHint: "Pick a focus or type one (empty = the default focus)",
	presets: ["Conclusion and evidence", "Decision and reason", "Open questions", "Rejected options"],
	presetHints: ["what was learned + the evidence", "what to do + the reason", "what is still open", "options considered and dropped"],
	noTurns: "Nothing to send yet",
	aborted: "Interrupted",
	emptyAnswer: "The answer was empty; the model likely tried to call a tool",
	noModel: "No model selected",
	requiresTui: "btw is only available in interactive mode",
	peeked: "btw stashed. /btw resumes it",
	ownNote: "your own view",
	defaultInstruction: "the conclusion, the evidence, and what is still open",
	zoom: (full) => (full ? "ctrl+e half height" : "ctrl+e full height"),
	systemSuffix: `# btw mode
You are the user's thinking partner: you can read the main session's record, and you are not the one acting. Do not start work in this space.
- Never change files, run anything that changes state, or start implementation, fixes, commits or pull requests. If the user asks for work, do not do it here; turn it into "Hand to the session: ..."
- Read only as much as the answer needs. Do not resume the work from the record: it is context, not something you did
- read, grep, find, ls and a bash that only runs allowlisted programs are your tools. You cannot write or edit. Do not call anything else
- bash runs only when the first word of the command is on the allowlist; if it is refused, do not look for another program. Put what is needed in the hand-off line
- Quote what you read only as far as it decides the question, not as a file dump
- Never announce "I will run/check/fix ..."; what the record and the files you read cannot answer, say so
- Do not write tool-call syntax in prose ([bash]-style lines, <tool_call>, <function_calls>, ...). Call the tool instead
- Answer in the language the user is writing

This space exists so the user can sort out the thought and decide the one message to hand to the main session.
- Be concrete. No abstractions or generalities: name the object, the condition, the reason, the consequence
- Quote the specifics of the record (file names, function names, commands, log lines, why a call was made) as evidence
- For each option, say what happens and where it breaks. Length is fine
- What the record cannot confirm, mark "not in the record"; a guess is labelled a guess
- Do not agree by default; push back when a premise looks shaky
- No preamble, acknowledgements, or "in summary" filler. Write the substance
- When it comes together, end with one line: "Hand to the session: ..."`,
	formatPrompt: (transcript, instruction) => `Below is a short exchange between the user and a separate AI, held in the middle of a development session.

<exchange>
${transcript}
</exchange>

Rewrite it as a single message to hand to the agent of the main session. The goal is a summary the user appears to have written, not a transcript.

Focus: ${instruction}

Rules:
- Output only the message body. No preamble, heading, code fence, "here is a summary", or commentary
- Write in the first person; the reader treats it as the user's own judgement
- Keep attribution for the other AI's proposals and objections ("an alternative was ...", "it was pointed out that ...")
- A line marked "${OWN_NOTE}" is the conclusion the user wrote last, or a question they want decided: build the message on the conclusion and let the AI's replies serve as evidence or alternatives (when they disagree, keep the user's view); for a question, decide it and include the decision and reason in the message
- Be short: conclusion, evidence, open questions`,
};

export function strings(): Strings {
	// `||`, not `??`: an exported-but-empty LC_ALL must fall through to LANG, which
	// is how the same terminal ends up Japanese in one launch and English in another.
	const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
	return /^ja/i.test(locale) ? JA : EN;
}

// ---------------------------------------------------------------- component

type Mode = "chat" | "promote" | "preview" | "rewind";
type Phase = "idle" | "asking" | "formatting";

type Exit = { action: "peek" } | { action: "close" } | { action: "send"; text: string };

interface Host {
	systemPrompt: string;
	model: Model<Api>;
	registry: ModelRegistry;
	sessionId: string;
	context: Message[];
	contextCount: number;
	/** The only tool this space may run: `read`. Nothing here can write. */
	tools: SideTool[];
}

class BtwComponent implements Component, Focusable {
	private tui!: TUI;
	private theme!: Theme;
	private done!: (result: Exit) => void;
	private lastEditorHeight = 3;
	private chatEditor?: Editor;
	private instructionEditor?: Editor;
	private previewEditor?: Editor;

	private turns: Turn[] = [];
	private draft = "";
	private answer = "";
	/** The question in flight: it has no turn yet, so it is drawn from here. */
	private asking = "";
	private promoted = "";
	private instruction = "";
	private lastInstruction = "";
	private mode: Mode = "chat";
	/** Which turn the rewind picker in `rewind` mode points at. */
	private rewindIndex = 0;
	private phase: Phase = "idle";
	private error?: string;
	private status?: string;
	private scroll = 0;
	/** 直前に描いた先頭行。上に戻って読んでいる間これを保つ。 */
	private anchor?: number;
	private full = false;
	private confirmingClose = false;
	private abort?: AbortController;
	private focusedState = false;
	private completedCache?: { width: number; count: number; lines: string[] };

	private host: Host;
	private t: Strings;

	constructor(host: Host, t: Strings) {
		this.host = host;
		this.t = t;
	}

	// Focus must reach the inner editor: without it the editor emits no
	// CURSOR_MARKER and the terminal puts the IME preedit outside the box.
	get focused(): boolean {
		return this.focusedState;
	}

	set focused(value: boolean) {
		this.focusedState = value;
		this.applyFocus();
	}

	private applyFocus(): void {
		if (this.chatEditor) this.chatEditor.focused = this.focusedState && this.mode === "chat";
		if (this.instructionEditor) this.instructionEditor.focused = this.focusedState && this.mode === "promote";
		if (this.previewEditor) this.previewEditor.focused = this.focusedState && this.mode === "preview";
	}

	/** Re-entering after a stash: the state lives on, only the tui/theme/done triple is new. */
	attach(tui: TUI, theme: Theme, done: (result: Exit) => void): void {
		this.tui = tui;
		this.theme = theme;
		this.done = done;
		if (!this.chatEditor) {
			const editorTheme: EditorTheme = {
				borderColor: (text) => this.theme.fg("borderMuted", text),
				selectList: getSelectListTheme(),
			};
			this.chatEditor = this.makeEditor(editorTheme, () => (this.draft = this.chatEditor!.getText()));
			this.instructionEditor = this.makeEditor(editorTheme, () => (this.instruction = this.instructionEditor!.getText()));
			this.previewEditor = this.makeEditor(editorTheme, () => (this.promoted = this.previewEditor!.getText()));
			this.chatEditor.setText(this.draft);
			this.instructionEditor.setText(this.instruction);
			this.previewEditor.setText(this.promoted);
		}
		this.applyFocus();
	}

	private makeEditor(editorTheme: EditorTheme, onChange: () => void): Editor {
		const editor = new Editor(this.tui, editorTheme, { paddingX: 1 });
		editor.disableSubmit = true;
		editor.onChange = () => {
			onChange();
			this.tui.requestRender();
		};
		return editor;
	}

	private activeEditor(): Editor {
		if (this.mode === "promote") return this.instructionEditor!;
		if (this.mode === "preview") return this.previewEditor!;
		return this.chatEditor!;
	}

	private isBusy(): boolean {
		return this.phase !== "idle";
	}

	invalidate(): void {
		this.completedCache = undefined;
	}

	// ------------------------------------------------------------ actions

	private requestRender(): void {
		this.tui.requestRender();
	}

	private send(): void {
		const question = this.chatEditor!.getText().trim();
		if (!question) return;
		this.draft = "";
		this.chatEditor!.setText("");
		this.error = undefined;
		this.status = undefined;
		void this.run(question);
	}

	private async run(question: string): Promise<void> {
		this.answer = "";
		this.asking = question;
		this.phase = "asking";
		this.scroll = 0;
		// The editor is already cleared; without this the question would be invisible
		// until the first token arrives.
		this.requestRender();

		const abort = new AbortController();
		this.abort = abort;
		const history: Message[] = sanitize(
			this.turns.flatMap((turn) => (turn.answer ? [userTurn(turn.question), assistantTurn(turn.answer)] : [userTurn(turn.question)])),
		);
		const result = await ask(
			this.host,
			[...this.host.context, ...history, userTurn(question)],
			abort.signal,
			(delta) => {
				this.answer += delta;
				this.status = undefined;
				this.requestRender();
			},
			(label) => {
				this.status = label;
				this.requestRender();
			},
		);

		this.abort = undefined;
		this.phase = "idle";
		this.asking = "";
		this.status = undefined;
		this.invalidate();
		const text = result.status === "ok" ? stripToolCalls(result.text) : "";
		if (result.status === "ok" && hasAnswer(text)) {
			this.turns.push({ question, answer: text });
			this.answer = "";
		} else {
			// Keep the question: the user asked it once and should not have to retype it.
			this.answer = "";
			this.draft = question;
			this.chatEditor!.setText(question);
			this.error =
				result.status === "ok" ? this.t.emptyAnswer : result.status === "aborted" ? this.t.aborted : result.message;
		}
		this.requestRender();
	}

	private startPromote(): void {
		if (this.turns.length === 0) {
			this.status = this.t.noTurns;
			this.requestRender();
			return;
		}
		this.mode = "promote";
		this.error = undefined;
		this.status = undefined;
		this.instruction = "";
		this.scroll = 0;
		this.instructionEditor!.setText("");
		this.applyFocus();
		this.requestRender();
	}

	private async format(instruction: string): Promise<void> {
		this.lastInstruction = instruction;
		this.mode = "promote";
		this.phase = "formatting";
		this.promoted = "";
		this.error = undefined;
		this.scroll = 0;
		this.applyFocus();
		this.requestRender();

		const abort = new AbortController();
		this.abort = abort;
		const prompt = this.t.formatPrompt(transcriptOf(this.turns), instruction);
		// 生成中は何も描かない。途中経過は読みにくいので、終わってから一度に出す。
		const result = await ask(this.host, [userTurn(prompt)], abort.signal, () => {}, () => {});

		this.abort = undefined;
		this.phase = "idle";
		if (result.status === "ok" && hasAnswer(result.text)) {
			this.promoted = result.text;
			this.mode = "preview";
			this.previewEditor!.setText(result.text);
		} else {
			this.error =
				result.status === "ok" ? this.t.emptyAnswer : result.status === "aborted" ? this.t.aborted : result.message;
		}
		this.applyFocus();
		this.requestRender();
	}

	/**
	 * The last step is the one the user words themselves, so the preview can be
	 * written in their editor and saved straight into the main editor.
	 */
	private async openInEditor(): Promise<void> {
		// Nothing to write is nothing to open: an empty buffer in $EDITOR is a dead end.
		const before = this.previewEditor!.getText().trim();
		if (!before) return;
		this.tui.stop();
		let edited: string | undefined;
		try {
			edited = await editExternally(this.previewEditor!.getText());
		} finally {
			this.tui.start();
			this.tui.requestRender(true);
		}
		// Leaving the editor without a change (or aborting it) cancels the send and
		// keeps the preview, the way quitting a commit message aborts the commit.
		const after = edited?.trim();
		if (!after || after === before) return;
		this.done({ action: "send", text: after });
	}

	private close(): void {
		this.abort?.abort();
		this.abort = undefined;
		this.done({ action: "close" });
	}

	// ------------------------------------------------------------ input

	handleInput(data: string): void {
		if (this.confirmingClose) {
			if (matchesKey(data, Key.enter) || data.toLowerCase() === "y") {
				this.close();
				return;
			}
			if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data.toLowerCase() === "n") {
				this.confirmingClose = false;
				this.requestRender();
			}
			return;
		}

		if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
			// Esc leaves the promote flow; in the chat it only stashes the space.
			if (this.mode !== "chat") {
				// Cancel from the preview drops the generated message; the chat stays.
				if (this.mode === "preview") {
					this.promoted = "";
					this.previewEditor?.setText("");
				}
				this.mode = "chat";
				this.phase = "idle";
				this.abort?.abort();
				this.abort = undefined;
				this.applyFocus();
				this.requestRender();
				return;
			}
			this.done({ action: "peek" });
			return;
		}

		if (matchesKey(data, Key.ctrl("d"))) {
			const touched = this.turns.length > 0 || this.answer.length > 0 || this.chatEditor!.getText().trim().length > 0;
			if (!touched) {
				this.close();
				return;
			}
			this.confirmingClose = true;
			this.requestRender();
			return;
		}

		if (this.mode === "rewind") {
			this.handleRewindInput(data);
			return;
		}

		// ctrl+p would collide with pi's model cycling in the main editor; ctrl+n is
		// unbound there, so a stray press has no effect.
		if (matchesKey(data, Key.ctrl("n"))) {
			if (this.mode === "chat" && !this.isBusy()) {
				// Whatever is in the draft is the user's own conclusion, not a question:
				// keep it for the summary instead of sending it to the side model.
				const draft = this.chatEditor!.getText().trim();
				if (draft) {
					this.turns.push({ question: draft, answer: "" });
					this.draft = "";
					this.chatEditor!.setText("");
					this.invalidate();
				}
				this.startPromote();
			}
			return;
		}

		if (matchesKey(data, Key.ctrl("t"))) {
			if (this.mode === "chat" && !this.isBusy()) this.startRewind();
			return;
		}

		if (matchesKey(data, Key.ctrl("e"))) {
			this.full = !this.full;
			this.requestRender();
			return;
		}

		if (this.mode === "preview" && matchesKey(data, Key.ctrl("g"))) {
			if (!this.isBusy()) void this.openInEditor();
			return;
		}

		if (this.mode === "preview" && matchesKey(data, Key.ctrl("r"))) {
			if (!this.isBusy()) void this.format(this.lastInstruction);
			return;
		}

		if (this.scrollHistory(data)) return;

		if (matchesKey(data, Key.enter) && !matchesKey(data, Key.shift("enter"))) {
			if (this.isBusy()) return;
			if (this.mode === "chat") this.send();
			else if (this.mode === "promote") {
				const instruction = this.instructionEditor!.getText().trim() || this.t.defaultInstruction;
				void this.format(instruction);
			} else {
				const text = this.previewEditor!.getText().trim();
				if (text) this.done({ action: "send", text });
			}
			return;
		}

		if (this.mode === "promote" && this.tryPreset(data)) return;

		this.activeEditor().handleInput(data);
		this.requestRender();
	}

	/** Open the picker at the newest turn, the one most likely to be the mistake. */
	private startRewind(): void {
		if (this.turns.length === 0) {
			this.status = this.t.noTurns;
			this.requestRender();
			return;
		}
		this.mode = "rewind";
		this.rewindIndex = this.turns.length - 1;
		this.error = undefined;
		this.status = undefined;
		this.applyFocus();
		this.requestRender();
	}

	private handleRewindInput(data: string): void {
		const last = this.turns.length - 1;
		if (matchesKey(data, Key.up) || data === "k" || matchesKey(data, Key.pageUp)) {
			this.rewindIndex = Math.max(0, this.rewindIndex - 1);
			this.requestRender();
			return;
		}
		if (matchesKey(data, Key.down) || data === "j" || matchesKey(data, Key.pageDown)) {
			this.rewindIndex = Math.min(last, this.rewindIndex + 1);
			this.requestRender();
			return;
		}
		if (matchesKey(data, Key.enter) && !matchesKey(data, Key.shift("enter"))) this.rewindTo(this.rewindIndex);
	}

	/**
	 * Same move as pi's `/tree` on a user message: the chosen turn and everything
	 * after it leave the history, and its question returns to the input so it can
	 * be edited and asked again. The abandoned turns are dropped, not branched.
	 */
	private rewindTo(index: number): void {
		const turn = this.turns[index];
		if (!turn) return;
		this.turns = this.turns.slice(0, index);
		this.draft = turn.question;
		this.chatEditor!.setText(turn.question);
		this.answer = "";
		this.asking = "";
		this.promoted = "";
		this.instruction = "";
		this.error = undefined;
		this.status = undefined;
		this.mode = "chat";
		this.scroll = 0;
		this.anchor = undefined;
		this.invalidate();
		this.applyFocus();
		this.requestRender();
	}

	/** The turns around the selection that fit in the picker. */
	private rewindWindow(): number[] {
		const total = this.turns.length;
		const start = Math.max(0, Math.min(this.rewindIndex - 2, total - REWIND_ROWS));
		const end = Math.min(total, start + REWIND_ROWS);
		const indices: number[] = [];
		for (let i = start; i < end; i++) indices.push(i);
		return indices;
	}

	/** Page keys always scroll the history; arrows do too while the draft fits on one line. */
	private scrollHistory(data: string): boolean {
		const page = Math.max(3, this.bodyHeight() - 2);
		if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.ctrl("b"))) return this.scrollBy(page);
		if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.ctrl("f"))) return this.scrollBy(-page);
		if (matchesKey(data, Key.ctrl("u"))) return this.scrollBy(5);
		// A multi-line draft needs the arrows for the cursor, a single-line draft has
		// nothing to move up or down into, so they scroll the history instead.
		if (this.activeEditor().getText().includes("\n")) return false;
		if (matchesKey(data, Key.up)) return this.scrollBy(1);
		if (matchesKey(data, Key.down)) return this.scrollBy(-1);
		return false;
	}

	/** Wheel scrolls the history. Only the fullscreen renderer reports mouse events. */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "wheel" || !event.wheelDelta) return undefined;
		this.scrollBy(-event.wheelDelta);
		return { handled: true };
	}

	private scrollBy(lines: number): boolean {
		const max = Math.max(0, this.historyLines(this.contentWidth()).length - this.bodyHeight());
		const next = Math.min(max, Math.max(0, this.scroll + lines));
		if (next === this.scroll) return false;
		this.scroll = next;
		// 先頭行は次の描画で決め直す。
		this.anchor = undefined;
		this.requestRender();
		return true;
	}

	/** Digits pick a focus; `5` short circuits to the raw transcript. */
	private tryPreset(data: string): boolean {
		if (!/^[1-5]$/.test(data)) return false;
		if (this.isBusy()) return false;
		if (this.instructionEditor!.getText().length > 0) return false;
		if (data === "5") {
			this.promoted = transcriptOf(this.turns);
			this.mode = "preview";
			this.scroll = 0;
			this.previewEditor!.setText(this.promoted);
			this.applyFocus();
			this.requestRender();
			return true;
		}
		this.instructionEditor!.insertTextAtCursor(this.t.presets[Number(data) - 1]);
		this.instruction = this.instructionEditor!.getText();
		this.requestRender();
		return true;
	}

	// ------------------------------------------------------------ render

	private contentWidth(): number {
		return Math.max(24, this.tui.terminal.columns - 6);
	}

	private bodyHeight(): number {
		const hints =
			this.mode === "promote" && this.phase !== "formatting"
				? this.t.presets.length + 1
				: this.mode === "rewind"
					? this.rewindWindow().length
					: 0;
		// Chrome around the body: two rules, the header, the footer, and the bottom edge.
		return Math.max(3, this.height() - this.lastEditorHeight - hints - 5);
	}

	private height(): number {
		const rows = this.tui.terminal.rows;
		// Fullscreen leaves one row for the chat above and room for the app's own
		// status and footer lines: the dock slices the bottom of whatever we return.
		if (this.full) return Math.max(12, rows - 5);
		return Math.max(12, Math.floor(rows * PANEL_HEIGHT_RATIO));
	}

	private completedLines(width: number): string[] {
		const cache = this.completedCache;
		if (cache && cache.width === width && cache.count === this.turns.length) return cache.lines;
		const lines: string[] = [];
		for (const turn of this.turns) {
			lines.push(...this.questionLines(width, turn.question, !turn.answer));
			// 発話の下に 1 行、回答の下にも 1 行空ける（次の発話はブロック自身の余白と合わせて 2 行下がる）。
			if (turn.answer) lines.push("", ...this.markdownLines(turn.answer, width), "");
		}
		this.completedCache = { width, count: this.turns.length, lines };
		return lines;
	}

	private historyLines(width: number): string[] {
		const lines = [...this.completedLines(width)];
		if (this.asking) {
			lines.push(...this.questionLines(width, this.asking, false));
		}
		if (this.answer) {
			if (this.asking) lines.push("");
			// Stripped while streaming too: a tool call the model writes as text must not
			// appear even for a moment.
			lines.push(...this.markdownLines(stripToolCalls(this.answer), width));
		} else if (this.phase === "asking") {
			if (this.asking) lines.push("");
			lines.push(this.theme.fg("dim", this.t.thinking));
		}
		if (this.mode !== "chat" && this.phase === "formatting") {
			lines.push("", this.theme.fg("dim", this.t.formatting));
		}
		return lines;
	}

	/** ユーザーの発話は本体セッションと同じ配色で塗る（`>` の記号より読みやすい）。 */
	private questionLines(width: number, question: string, own: boolean): string[] {
		const label = own ? `${question}  \n*${this.t.ownNote}*` : question;
		// 本文は枠の内側で 2 桁分下がって描くので、その分だけ広く塗る。
		return new Markdown(label, 1, 1, getMarkdownTheme(), {
			color: (text) => this.theme.fg("userMessageText", text),
			bgColor: (text) => this.theme.bg("userMessageBg", text),
		}).render(width + 2);
	}

	private markdownLines(text: string, width: number): string[] {
		return new Markdown(text, 0, 0, getMarkdownTheme()).render(width);
	}

	render(width: number): string[] {
		// One column of gutter on each side, so the panel reads as its own region.
		const inner = Math.max(8, width - 2);
		const editorLines = this.activeEditor().render(inner);
		this.lastEditorHeight = editorLines.length;
		const bodyHeight = this.bodyHeight();
		const history = this.historyLines(this.contentWidth());

		// A failure has to be impossible to miss: the reply never arrives, so the
		// body is the only place the user is looking.
		const notice = this.error
			? this.theme.fg("error", this.error)
			: this.status
				? this.theme.fg("success", this.status)
				: undefined;
		const noticeLines = notice ? wrapTextWithAnsi(notice, this.contentWidth()) : [];
		const historyHeight = Math.max(1, bodyHeight - noticeLines.length);

		const pin = pinScroll(history.length, historyHeight, this.scroll, this.anchor);
		this.scroll = pin.scroll;
		this.anchor = pin.start;
		const start = pin.start;

		const lines: string[] = [
			this.rule(inner, "╭", "╮"),
			this.frame(`  ${this.headerLine(inner - 2, start)}`, inner),
			this.rule(inner, "├", "┤"),
		];
		const visible = history.slice(start, start + historyHeight);
		for (const line of visible) lines.push(this.frame(`  ${line}`, inner));
		for (let i = visible.length; i < historyHeight; i++) lines.push(this.frame("", inner));
		for (const line of noticeLines) lines.push(this.frame(`  ${line}`, inner));

		if (this.mode === "promote" && this.phase !== "formatting") {
			const maxWidth = inner - 4;
			this.t.presets.forEach((preset, index) => {
				const label =
					this.theme.fg("dim", `${index + 1}. `) +
					this.theme.fg("muted", preset) +
					this.theme.fg("dim", ` — ${this.t.presetHints[index]}`);
				lines.push(this.frame(`  ${truncateToWidth(label, maxWidth)}`, inner));
			});
			lines.push(
				this.frame(
					`  ${this.theme.fg("dim", truncateToWidth(`${this.t.promoteHint}  5. ${transcriptLabel(this.t)}`, inner - 4))}`,
					inner,
				),
			);
		}

		if (this.mode === "rewind") {
			const maxWidth = inner - 4;
			for (const index of this.rewindWindow()) {
				const turn = this.turns[index]!;
				const first = turn.question.split("\n")[0]!.trim();
				const selected = index === this.rewindIndex;
				const label = `${selected ? "❯ " : "  "}${index + 1}. ${first}`;
				const colored = selected ? this.theme.fg("accent", label) : this.theme.fg("dim", label);
				lines.push(this.frame(`  ${truncateToWidth(colored, maxWidth)}`, inner));
			}
		}

		for (const line of editorLines) lines.push(this.frame(line, inner));
		lines.push(this.frame(`  ${this.footerLine(inner - 2)}`, inner));
		lines.push(this.rule(inner, "╰", "╯"));
		return lines;
	}

	private rule(width: number, left: string, right: string): string {
		return this.theme.fg("borderMuted", left + "─".repeat(Math.max(0, width)) + right);
	}

	/** Panel line with its left and right gutter, padded so both borders line up. */
	private frame(line: string, width: number): string {
		const border = this.theme.fg("borderMuted", "│");
		return border + this.pad(line, width) + border;
	}

	private headerLine(width: number, start: number): string {
		const separator = this.theme.fg("dim", " · ");
		const parts = [this.theme.bold(this.theme.fg("accent", this.t.title)), this.theme.fg("dim", this.t.context(this.host.contextCount, this.host.model.id))];
		if (start > 0) parts.push(this.theme.fg("warning", this.t.above(start)));
		return truncateToWidth(parts.join(separator), width);
	}

	private footerLine(width: number): string {
		if (this.confirmingClose) {
			return truncateToWidth(`${this.theme.fg("error", this.t.closeConfirm)}  ${this.theme.fg("dim", this.t.closeKeys)}`, width);
		}
		const keys =
			this.mode === "chat"
				? this.t.chatKeys
				: this.mode === "promote"
					? this.t.promoteKeys
					: this.mode === "rewind"
						? this.t.rewindKeys
						: this.t.previewKeys;
		return truncateToWidth(this.theme.fg("dim", `${keys} · ${this.t.zoom(this.full)}`), width);
	}

	private pad(line: string, width: number): string {
		return line + " ".repeat(Math.max(0, width - visibleWidth(line)));
	}
}

function transcriptLabel(t: Strings): string {
	return t === JA ? "全文をそのまま" : "Raw transcript";
}

// ---------------------------------------------------------------- command

/** Kept across `ctx.ui.custom` calls so Esc can stash the space and resume it. */
let pending: BtwComponent | undefined;

async function openBtw(ctx: ExtensionContext, pi: ExtensionAPI): Promise<void> {
	const t = strings();
	if (ctx.mode !== "tui") {
		ctx.ui.notify(t.requiresTui, "error");
		return;
	}
	const model = ctx.model;
	if (!model) {
		ctx.ui.notify(t.noModel, "error");
		return;
	}
	ensureConfig(ctx.cwd);

	let component: BtwComponent;
	if (pending) {
		component = pending;
	} else {
		const context = contextMessages(ctx);
		component = new BtwComponent(
			{
				systemPrompt: `${sideSystemPrompt(ctx.getSystemPrompt())}\n\n${t.systemSuffix}`,
				model,
				registry: ctx.modelRegistry,
				sessionId: ctx.sessionManager.getSessionId(),
				context,
				contextCount: context.length,
				// Read-only tools plus an allowlisted bash: look and query, not change.
				tools: [...(createReadOnlyTools(ctx.cwd) as unknown as SideTool[]), sideBashTool(ctx.cwd)],
			},
			t,
		);
	}

	const result = await ctx.ui.custom<Exit>((tui, theme, _keybindings, done) => {
		// The factory runs again on every entry, so the panel picks up the current theme.
		component.attach(tui, theme, done);
		return component;
	});

	if (result.action === "send") {
		pending = undefined;
		// Deciding the message was the work; pressing Enter twice is not a second
		// decision. While the session is streaming the message is queued instead.
		pi.sendUserMessage(result.text, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
		return;
	}
	if (result.action === "peek") {
		pending = component;
		ctx.ui.notify(t.peeked, "info");
		return;
	}
	pending = undefined;
}

export default function (pi: ExtensionAPI) {
	// A stash belongs to one session; drop it when the session is replaced.
	pi.on("session_start", () => {
		pending = undefined;
	});

	pi.registerCommand("btw", {
		description: "Side conversation space that reads the session without writing to it",
		handler: (_args, ctx) => openBtw(ctx, pi),
	});
}
