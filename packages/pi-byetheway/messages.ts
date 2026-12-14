/**
 * Projection of session messages into what a btw request can carry.
 *
 * A btw request sends no tool definitions, so tool calls and results have to be
 * flattened to text and consecutive same-role messages merged; providers reject
 * tool blocks that reference missing tools, and some reject the repetition.
 *
 * Type-only imports, so `node messages.ts` runs the self-check below directly.
 */

import type { AssistantMessage, Message, UserMessage } from "@earendil-works/pi-ai";

/** An empty `answer` means the user wrote it themselves and no reply followed. */
export type Turn = { question: string; answer: string };

/**
 * Whether the turn says anything in prose. Assistant turns that do not exist
 * only to carry tool calls, and their calls are dropped with the marker.
 */
function hasProse(message: Message): boolean {
	const content = message.content;
	if (typeof content === "string") return content.trim().length > 0;
	return content.some((block) => block.type === "text" && block.text.trim().length > 0);
}

export function sanitize(messages: Message[]): Message[] {
	const out: Message[] = [];
	for (const message of messages) {
		// Keeping these would leave a `[bash]` line per tool call in the record,
		// which reads as an example of the assistant answering with a tool call.
		if (message.role === "assistant" && !hasProse(message)) continue;
		const text = textOf(message);
		if (!text) continue;
		const role = message.role === "assistant" ? "assistant" : "user";
		const last = out[out.length - 1];
		// Tool round trips collapse into the surrounding turns, so repeats are normal here.
		if (last && last.role === role) {
			last.content = [...asText(last.content), { type: "text", text }];
			continue;
		}
		out.push(
			role === "assistant"
				? { ...(message as AssistantMessage), content: [{ type: "text", text }] }
				: { role: "user", content: [{ type: "text", text }], timestamp: message.timestamp },
		);
	}
	return out;
}

function asText(content: Message["content"]): { type: "text"; text: string }[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return content.filter((block) => block.type === "text");
}

/**
 * Text view of one message: images dropped, thinking dropped, tool calls and
 * results labelled. Tool-call-only assistant turns keep a marker so each tool
 * result stays attached to the turn that produced it.
 */
export function textOf(message: Message): string {
	const content = message.content;
	if (typeof content === "string") return content.trim();
	const parts: string[] = [];
	let hasImage = false;
	for (const block of content) {
		if (block.type === "text") parts.push(block.text.trim());
		else if (block.type === "image") hasImage = true;
		else if (block.type === "toolCall" && message.role === "assistant") parts.push(`[${block.name}]`);
	}
	const text = parts.filter(Boolean).join("\n\n");
	if (message.role === "toolResult") return `[${message.toolName} の出力]\n${text || "なし"}`;
	if (message.role === "assistant") return text;
	if (hasImage) return [text, "(画像は省略)"].filter(Boolean).join("\n");
	return text;
}

/** History turns in the btw space were never produced by a provider request. */
export function assistantTurn(text: string): Message {
	return { role: "assistant", content: [{ type: "text", text }] } as unknown as Message;
}

export function userTurn(text: string): UserMessage {
	return { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
}

/** The marker `formatPrompt` keys on to keep the user's own words the spine. */
export const OWN_NOTE = "（AIの回答なし・ユーザ本人の見解）";

/**
 * 末尾追従と「読んでいる場所の固定」を決める。
 * scroll は末尾からの行数で、0 なら最新行を見ている。上に戻っている間に
 * 新しい行が増えても、先頭行（anchor）を保つように scroll を増やす。
 */
export function pinScroll(
	total: number,
	height: number,
	scroll: number,
	anchor: number | undefined,
): { scroll: number; start: number } {
	const max = Math.max(0, total - height);
	const next =
		scroll > 0 && anchor !== undefined ? Math.min(max, Math.max(0, total - height - anchor)) : Math.min(scroll, max);
	return { scroll: next, start: Math.max(0, total - height - next) };
}

export function transcriptOf(turns: Turn[]): string {
	return turns
		.map((turn, index) =>
			turn.answer
				? `Q${index + 1}: ${turn.question}\nA${index + 1}: ${turn.answer}`
				: `Q${index + 1}: ${turn.question}\nA${index + 1}:${OWN_NOTE}`,
		)
		.join("\n\n");
}

/**
 * Whether a reply is usable. An answer that is nothing but a tool marker means
 * the model tried to call a tool it was not offered, and the turn is a dead end.
 */
export function hasAnswer(text: string): boolean {
	const trimmed = text.trim();
	return trimmed.length > 0 && !/^\[[a-z_][a-z0-9_-]{0,30}( の出力)?\]$/.test(trimmed);
}

/**
 * btw offers no tools, so a tool call the model writes anyway can never run: it
 * is noise, and the panel showing one reads as "it is about to use a tool". Drop
 * the known wrappers (XML-ish blocks, and a line that is only a marker).
 */
export function stripToolCalls(text: string): string {
	return text
		.replace(/<((?:antml:)?(?:tool_calls?|function_calls?|tool_use|invoke))\b[\s\S]*?<\/\1>/gi, "")
		.replace(/^[ \t]*\[[a-z_][a-z0-9_-]{0,30}( の出力)?\][ \t]*\n?/gm, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/**
 * The session prompt advertises the main session's tools, and the model reads
 * that list and writes calls btw can never run. Empty the list, keep the rest
 * (guidelines, docs paths, project context).
 */
/**
 * The tools a side conversation may use: the read-only set, plus `bash` limited
 * to allowlisted programs. The names and snippets must match what index.ts hands
 * over, which the self-check verifies.
 */
export const SIDE_TOOLS: Record<string, string> = {
	read: "Read file contents",
	grep: "Search file contents for patterns (respects .gitignore)",
	find: "Find files by glob pattern (respects .gitignore)",
	ls: "List directory contents",
	bash: "Run a shell command whose program is on this space's allowlist",
};

/** What btw asks the model to be; the main session's prompt asks it to be a coding agent. */
const SIDE_IDENTITY =
	"You are the user's thinking partner inside pi. The user is working with another agent in a main session; " +
	"your job is to help them sort out the thought and decide what to hand to that agent. You never act yourself: " +
	"no editing files, no starting or continuing the task.";

/**
 * The main session's system prompt, rewritten for a side conversation: the agent
 * identity is replaced, the tool list becomes the one tool btw actually offers
 * (`read`; the model would otherwise write calls that can never run), and pi's own documentation pointers are dropped so
 * the answer stays about the user's work. Everything else (guidelines, project
 * context, cwd) is kept: that is what makes the side answer aware of the project.
 * Each rule is a no-op on a prompt that does not have the section.
 */
export function sideSystemPrompt(systemPrompt: string): string {
	const toolList = Object.entries(SIDE_TOOLS)
		.map(([name, snippet]) => `- ${name}: ${snippet}`)
		.join("\n");
	return systemPrompt
		.replace(/^You are (?:an expert|a) coding assistant[^\n]*/m, SIDE_IDENTITY)
		// pi 1.10 renders the prompt as tagged sections; older versions use bare headings.
		.replace(/<tools>\n[\s\S]*?\n<\/tools>/m, `<tools>\n${toolList}\n</tools>`)
		.replace(/<docs>\n[\s\S]*?\n<\/docs>\n?/m, "")
		.replace(/(^Available tools:\n)[\s\S]*?(?=^Guidelines:)/m, `$1${toolList}\n\n`)
		.replace(/^Pi documentation \(read only[\s\S]*?TUI API details\)\n?/m, "")
		// Guidelines that only make sense when the tools exist would tell a tool-less
		// side conversation to go and list files or start editing.
		.replace(
			/^- (?:Use (?:bash|PowerShell|grep|find|ls|edit|write)[^\n]*|Each edits\[\][^\n]*|Show file paths clearly when working with files)\n/gm,
			"",
		)
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

// ---------------------------------------------------------------- self-check

export function demo(): void {
	const messages = [
		{ role: "user", content: [{ type: "text", text: "hello" }, { type: "image", data: "x", mimeType: "image/png" }], timestamp: 1 },
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "1", name: "read", arguments: {} }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "m",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: 2,
		},
		{ role: "toolResult", toolCallId: "1", toolName: "read", content: [{ type: "text", text: "file contents" }], isError: false, timestamp: 3 },
		{ role: "user", content: "second", timestamp: 4 },
		{
			role: "assistant",
			content: [{ type: "text", text: "answer" }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "m",
			timestamp: 5,
		},
	] as unknown as Message[];

	const out = sanitize(messages);
	if (out.length !== 2) throw new Error(`expected 2 messages, got ${out.length}`);
	const roles = out.map((message) => message.role).join(",");
	if (roles !== "user,assistant") throw new Error(`unexpected roles: ${roles}`);

	const first = JSON.stringify(out[0].content);
	for (const needle of ["hello", "(画像は省略)", "[read の出力]", "file contents", "second"]) {
		if (!first.includes(needle)) throw new Error(`first message is missing ${needle}: ${first}`);
	}
	// The call-only turn is dropped, so its marker must not survive as a line of its own.
	if (first.includes("[read]")) throw new Error("a tool marker from a call-only turn survived");
	if (JSON.stringify(out[1].content) !== JSON.stringify([{ type: "text", text: "answer" }])) {
		throw new Error(`unexpected assistant content: ${JSON.stringify(out[1].content)}`);
	}
	// Metadata carried by the original assistant message must survive the rewrite.
	if ((out[1] as unknown as { model?: string }).model !== "m") throw new Error("assistant metadata was dropped");

	// A turn with prose keeps its tool markers, so the calls stay attached to it.
	const mixed = sanitize([
		{
			role: "assistant",
			content: [
				{ type: "text", text: "調べます" },
				{ type: "toolCall", id: "1", name: "bash", arguments: {} },
			],
			timestamp: 1,
		} as unknown as Message,
	]);
	if (!JSON.stringify(mixed[0].content).includes("[bash]")) throw new Error("a mixed turn lost its tool marker");

	if (textOf({ role: "assistant", content: [{ type: "text", text: "  " }] } as unknown as Message) !== "") {
		throw new Error("blank assistant turns must be dropped");
	}
	if (sanitize([{ role: "assistant", content: [{ type: "text", text: " " }], timestamp: 1 } as unknown as Message]).length !== 0) {
		throw new Error("a turn with no readable text must be dropped");
	}
	if (transcriptOf([{ question: "q", answer: "a" }]) !== "Q1: q\nA1: a") throw new Error("bad transcript");
	// A turn the user wrote themselves has no reply and must be marked as theirs.
	if (transcriptOf([{ question: "q", answer: "" }]) !== `Q1: q\nA1:${OWN_NOTE}`) throw new Error("bad own-note transcript");

	// Following the tail: scroll 0 keeps the newest line at the bottom.
	if (JSON.stringify(pinScroll(100, 20, 0, 80)) !== JSON.stringify({ scroll: 0, start: 80 })) {
		throw new Error("scroll 0 must follow the end");
	}
	// Reading back: 10 lines grew below while the top line stays at 75.
	if (JSON.stringify(pinScroll(110, 20, 5, 75)) !== JSON.stringify({ scroll: 15, start: 75 })) {
		throw new Error("a pinned view must keep its top line");
	}
	// Reading back at the very top stays at the top.
	if (JSON.stringify(pinScroll(30, 24, 5, 0)) !== JSON.stringify({ scroll: 6, start: 0 })) {
		throw new Error("a pinned view must not drift past the clamp");
	}
	// Content shorter than the window cannot scroll.
	if (JSON.stringify(pinScroll(10, 24, 3, 0)) !== JSON.stringify({ scroll: 0, start: 0 })) {
		throw new Error("short content must not scroll");
	}

	if (!hasAnswer("ふつうの回答")) throw new Error("prose must count as an answer");
	if (hasAnswer("   ")) throw new Error("blank must not count as an answer");
	for (const marker of ["[bash]", "[read の出力]", "  [grep-search]  "]) {
		if (hasAnswer(marker)) throw new Error(`${marker} must not count as an answer`);
	}
	for (const prose of ["[重要] ここが問題です", "[bash] と思われる"]) {
		if (!hasAnswer(prose)) throw new Error(`${prose} must count as an answer`);
	}

	// A tool call written as text never runs, so it must not reach the panel.
	for (const wrapper of ["tool_call", "function_calls", "antml:invoke"]) {
		const block = `<${wrapper}>{"name":"read"}</${wrapper}>`;
		const stripped = stripToolCalls(`まず調べます。\n\n${block}\n\n以上です。`);
		if (stripped !== "まず調べます。\n\n以上です。") throw new Error(`<${wrapper}> survived: ${JSON.stringify(stripped)}`);
		if (hasAnswer(stripToolCalls(block))) throw new Error(`<${wrapper}> alone must not count as an answer`);
	}
	if (stripToolCalls("調べます\n[bash]\n{}\n") !== "調べます\n{}") throw new Error("a bare tool marker line survived");
	if (stripToolCalls("[重要] これは本文") !== "[重要] これは本文") throw new Error("a bracketed heading must survive");

	// The tool list is what invites the call in the first place.
	const prompt = "intro\n\nAvailable tools:\n- read: read a file\n- bash: run a command\n\nGuidelines:\n- Be concise\n";
	const narrowed = sideSystemPrompt(prompt);
	if (narrowed !== `intro\n\nAvailable tools:\n${Object.entries(SIDE_TOOLS).map(([n, d]) => `- ${n}: ${d}`).join("\n")}\n\nGuidelines:\n- Be concise`) {
		throw new Error(`the tool list survived: ${JSON.stringify(narrowed)}`);
	}
	// The agent identity and pi's docs pointers belong to the main session, not here.
	const piPrompt = [
		"You are an expert coding assistant operating inside pi, a coding agent harness. You help users by reading files.",
		"",
		"Available tools:",
		"- read: read a file",
		"",
		"Guidelines:",
		"- Use bash for file operations like ls, rg, find",
		"- Be concise",
		"",
		"Pi documentation (read only when the user asks about pi itself, its SDK, extensions):",
		"- Main documentation: /readme.md",
		"- Always read pi .md files completely and follow links to related docs (e.g., tui.md for TUI API details)",
		"",
		"Current working directory: /w",
	].join("\n");
	const side = sideSystemPrompt(piPrompt);
	for (const gone of [
		"expert coding assistant",
		"- read: read a file",
		"Pi documentation",
		"Use bash for file operations",
	]) {
		if (side.includes(gone)) throw new Error(`${gone} survived in the side prompt`);
	}
	if (!side.includes("thinking partner")) throw new Error("the side identity was not installed");
	for (const name of Object.keys(SIDE_TOOLS)) {
		if (!side.includes(`- ${name}: `)) throw new Error(`${name} was not advertised in the side prompt`);
	}
	// The session's own bash description must be gone; the allowlisted one is what remains.
	if (side.includes("- bash: Run a command")) throw new Error("the session's bash entry survived in the side prompt");
	if (!side.includes("- bash: ")) throw new Error("the allowlisted bash was not advertised");
	if (!side.endsWith("Current working directory: /w")) throw new Error(`unexpected tail: ${side.slice(-40)}`);
	// pi 1.10 wraps sections in tags; the same rewrite has to reach that shape too.
	const tagged = [
		"You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.",
		"",
		"<tools>",
		"- read: read a file",
		"- edit: edit a file",
		"",
		"Additional tools may be available.",
		"</tools>",
		"",
		"<rules>",
		"- Use edit for targeted changes. Batch changes to one file in a single call.",
		"- Show file paths clearly when working with files",
		"- Be concise in your responses",
		"</rules>",
		"",
		"<docs>",
		"Pi documentation (read only when the user asks about the harness itself, its SDK, extensions):",
		"- Main documentation: /readme.md",
		"</docs>",
		"",
		"<cwd>",
		"/w",
		"</cwd>",
	].join("\n");
	const taggedSide = sideSystemPrompt(tagged);
	for (const gone of [
		"coding assistant",
		"- edit: edit a file",
		"Additional tools may be available",
		"Pi documentation",
		"Use edit",
		"Show file paths clearly",
	]) {
		if (taggedSide.includes(gone)) throw new Error(`${gone} survived in the tagged side prompt`);
	}
	if (!taggedSide.includes(SIDE_IDENTITY)) throw new Error("the tagged prompt kept its identity");
	if (!taggedSide.includes("- bash: ")) throw new Error("the tagged prompt lost the allowlisted bash");
	if (!taggedSide.endsWith("<cwd>\n/w\n</cwd>")) throw new Error(`unexpected tagged tail: ${taggedSide.slice(-40)}`);
	// A prompt without the sections (a custom system prompt) must pass through.
	if (sideSystemPrompt("custom") !== "custom") throw new Error("sideSystemPrompt rewrote an unrelated prompt");
}
