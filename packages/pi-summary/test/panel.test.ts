import assert from "node:assert/strict";
import { test } from "node:test";
import { boxWidth, canMove, cardAt, lineScroll, modeForKey, panelRows, sliceWindow, toggleShow } from "../src/panel.ts";

test("本文の上限は端末の 60% で、最低 3 行", () => {
	assert.equal(panelRows(40), 24);
	assert.equal(panelRows(10), 6);
	assert.equal(panelRows(0), 3);
});

test("offset は 0 から最終ページに丸められる", () => {
	const lines = Array.from({ length: 50 }, (_, i) => `${i}`);
	assert.deepEqual(sliceWindow(lines, 0, 10), { lines: lines.slice(0, 10), offset: 0 });
	assert.deepEqual(sliceWindow(lines, 45, 10), { lines: lines.slice(40), offset: 40 });
	assert.deepEqual(sliceWindow(lines, -3, 10), { lines: lines.slice(0, 10), offset: 0 });
});

test("内容が上限より短いときは全体を返す", () => {
	const lines = ["a", "b"];
	assert.deepEqual(sliceWindow(lines, 0, 10), { lines, offset: 0 });
});

test("吹き出しの幅は端末幅に従い、100 桁で頭打ち", () => {
	assert.equal(boxWidth(120), 100);
	assert.equal(boxWidth(60), 60);
	assert.equal(boxWidth(6), 10);
});

test("スクロールは 1 行単位で本文の範囲に丸められる", () => {
	assert.equal(lineScroll(10, 24, 50, 1), 11);
	assert.equal(lineScroll(10, 24, 50, -1), 9);
	assert.equal(lineScroll(0, 24, 50, -1), 0);
	assert.equal(lineScroll(56, 24, 50, 1), 26);
	assert.equal(lineScroll(5, 24, 10, 1), 0);
});

test("ページ送りは窓の行数だけ動く", () => {
	assert.equal(lineScroll(0, 10, 50, 10), 10);
	assert.equal(lineScroll(45, 10, 50, 10), 40);
	assert.equal(lineScroll(45, 10, 50, -10), 35);
});

test("選択は画面の先頭行を含む会話になる", () => {
	const ranges = [
		{ start: 0, end: 4 },
		{ start: 6, end: 10 },
		{ start: 12, end: 16 },
	];
	assert.equal(cardAt(ranges, 0), 0);
	assert.equal(cardAt(ranges, 4), 0);
	assert.equal(cardAt(ranges, 5), 1);
	assert.equal(cardAt(ranges, 12), 2);
	assert.equal(cardAt(ranges, 99), 2);
});

test("表示は本文・要約・作業を個別に切り替え、最後の 1 種は消せない", () => {
	const all = { text: true, summary: true, work: true };
	assert.deepEqual(toggleShow(all, "text"), { text: false, summary: true, work: true });
	assert.deepEqual(toggleShow(toggleShow(all, "summary"), "summary"), all);
	const only = { text: false, summary: true, work: false };
	assert.deepEqual(toggleShow(only, "summary"), only);
	assert.deepEqual(toggleShow(only, "work"), { text: false, summary: true, work: true });
});

test("モード遷移は表の範囲だけ", () => {
	assert.equal(canMove("rallies", "min"), true);
	assert.equal(canMove("rallies", "handoff"), true);
	assert.equal(canMove("min", "rallies"), true);
	assert.equal(canMove("handoff", "rallies"), true);
	assert.equal(canMove("handoff", "min"), false);
	assert.equal(modeForKey("m"), "min");
	assert.equal(modeForKey("n"), "handoff");
	assert.equal(modeForKey("s"), "rallies");
	assert.equal(modeForKey("l"), undefined);
	assert.equal(modeForKey("x"), undefined);
});
