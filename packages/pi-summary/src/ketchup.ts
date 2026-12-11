import type { Turn } from "./turns.ts";

export type Ketchup = {
	/** 冒頭の 1 文。待っている判断が無ければ「待っている判断はありません」。 */
	opening: string;
	/** 最後のユーザー発話以降に起きたこと（Markdown）。 */
	happened: string;
	/** ユーザーしか下せない判断の一覧。各要素は 1 項目。 */
	items: string[];
};

/** 最後の role === "user" の位置。user が無ければ -1。 */
export const lastUserIndex = (turns: Turn[]): number => {
	for (let i = turns.length - 1; i >= 0; i--) {
		if (turns[i].role === "user") return i;
	}
	return -1;
};

const serialize = (turns: Turn[]): string =>
	turns.map((t, i) => `[${i + 1}] ${t.role === "user" ? "ユーザー" : "AI"}:\n${t.text}`).join("\n\n");

export const SYSTEM_PROMPT =
	"あなたは会話のキャッチアップ要約器です。与えられたログだけを根拠にする。推測や評価を足さない。出力は日本語の Markdown のみ。";

/**
 * 最後のユーザー発話以降（since）を bro 口調で要約し、ユーザーに待っている判断を列挙するプロンプト。
 * `turns` は会話全体（待っている判断の根拠）、`since` は最後のユーザー発話より後の発話だけ。
 */
export const buildKetchupPrompt = (turns: Turn[], since: Turn[]): { systemPrompt: string; user: string } => {
	const instruction = [
		"ユーザーが最後に書いたメッセージ以降、会話で何が変わったかをキャッチアップする要約を作ってください。",
		"",
		"口調のルール:",
		"- 短い文で、1 人の人に話しかけるように書く。",
		"- 専門用語・ファイルパス・コマンド・ハッシュ・テスト件数は、判断に必要なとき以外は出さない。",
		"- 「何をしたか」ではなく「ユーザーにとって何が変わったか」を書く。「テストが通った」のように書く。",
		"",
		"出力は次の 3 つの見出しだけを、この順で使ってください。",
		"",
		"### 冒頭",
		"待っている判断が 1 つでもあればそれを 1 文で書く。無ければ「待っている判断はありません」とだけ書く。",
		"",
		"### 出来事",
		"最後のメッセージ以降に起きたことを短い箇条書きで書く。各行は `- ` で始める。変わっていないことは書かない。何も起きていなければ「変わったことはありません」とだけ書く。",
		"",
		"### 待っている判断",
		"ユーザーしか下せない判断（承認・選択・不可逆な操作・あなたに権限が無いこと）だけを箇条書きで書く。各行は `- ` で始め、その判断が何を変えるか・根拠・リスク・あなたの推しを 1 行にまとめる。無ければ「ありません」とだけ書く。ユーザーが求めていない判断や、仕事が要らない判断は書かない。",
		"",
		"以下はログです。",
		"",
		"<最後のメッセージ以降>",
		...(since.length ? [serialize(since)] : ["（なし）"]),
		"</最後のメッセージ以降>",
		"",
		"<会話全体（待っている判断の根拠に使う）>",
		...(turns.length ? [serialize(turns)] : ["（なし）"]),
		"</会話全体>",
	];
	return { systemPrompt: SYSTEM_PROMPT, user: instruction.join("\n") };
};

/** raw の `### 見出し` 節の本文だけを返す。節が無ければ空文字。 */
const section = (raw: string, heading: string): string => {
	const lines = raw.split("\n");
	const start = lines.findIndex((line) => line.trim() === `### ${heading}`);
	if (start < 0) return "";
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => line.startsWith("### "));
	return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
};

/** `buildKetchupPrompt` の出力を冒頭 / 出来事 / 待っている判断に分ける。節が欠けても落とさない。 */
export const parseKetchup = (raw: string): Ketchup => {
	const opening = section(raw, "冒頭") || "（要約を読めませんでした）";
	const happened = section(raw, "出来事") || "（要約を読めませんでした）";
	const itemsRaw = section(raw, "待っている判断");
	const items = itemsRaw
		? itemsRaw
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line.startsWith("- "))
				.map((line) => line.slice(2).trim())
				.filter((line) => line !== "" && line !== "ありません")
		: [];
	return { opening, happened, items };
};
