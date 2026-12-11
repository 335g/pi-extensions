import assert from "node:assert/strict";
import test from "node:test";
import { buildKetchupPrompt, lastUserIndex, parseKetchup } from "../src/ketchup.ts";

const turns = [
	{ role: "user" as const, text: "質問1" },
	{ role: "assistant" as const, text: "回答1" },
	{ role: "user" as const, text: "質問2" },
	{ role: "assistant" as const, text: "回答2" },
	{ role: "assistant" as const, text: "回答2の続き" },
];

test("lastUserIndex は最後の user 発話の位置を返す", () => {
	assert.equal(lastUserIndex(turns), 2);
});

test("lastUserIndex は user が無ければ -1", () => {
	assert.equal(lastUserIndex([{ role: "assistant", text: "a" }]), -1);
	assert.equal(lastUserIndex([]), -1);
});

test("buildKetchupPrompt は最後のユーザー発話以降だけを「以降」に、会話全体を「根拠」に渡す", () => {
	const since = turns.slice(3);
	const prompt = buildKetchupPrompt(turns, since);

	assert.match(prompt.user, /### 冒頭/);
	assert.match(prompt.user, /### 出来事/);
	assert.match(prompt.user, /### 待っている判断/);

	const sinceSection = prompt.user.split("<最後のメッセージ以降>")[1].split("</最後のメッセージ以降>")[0];
	assert.match(sinceSection, /回答2/);
	assert.match(sinceSection, /回答2の続き/);
	assert.doesNotMatch(sinceSection, /質問1/);

	const allSection = prompt.user.split("<会話全体")[1].split("</会話全体>")[0];
	assert.match(allSection, /質問1/);
	assert.match(allSection, /回答2/);
});

test("buildKetchupPrompt は以降が空でも成立する", () => {
	const prompt = buildKetchupPrompt(turns, []);
	assert.match(prompt.user, /<最後のメッセージ以降>\n（なし）/);
});

test("parseKetchup は 3 節に分ける", () => {
	const raw = [
		"### 冒頭",
		"マージの承認が 1 件待っています。",
		"",
		"### 出来事",
		"- ログインが直りました",
		"- テストが通りました",
		"",
		"### 待っている判断",
		"- PR #42 のマージを承認してください。",
		"- デプロイを実行してよいか選んでください。",
	].join("\n");
	assert.deepEqual(parseKetchup(raw), {
		opening: "マージの承認が 1 件待っています。",
		happened: "- ログインが直りました\n- テストが通りました",
		items: ["PR #42 のマージを承認してください。", "デプロイを実行してよいか選んでください。"],
	});
});

test("parseKetchup は節が欠けても落ちず、判断が無ければ空を返す", () => {
	assert.deepEqual(parseKetchup("### 冒頭\n特にありません"), {
		opening: "特にありません",
		happened: "（要約を読めませんでした）",
		items: [],
	});
	assert.deepEqual(parseKetchup("### 待っている判断\nありません"), {
		opening: "（要約を読めませんでした）",
		happened: "（要約を読めませんでした）",
		items: [],
	});
});
