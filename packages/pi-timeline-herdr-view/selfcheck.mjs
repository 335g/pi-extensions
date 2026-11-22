/**
 * Wiring self-check for the mod: `node selfcheck.mjs` (in this directory).
 *
 * Herdr's modules are not installed here, so the mod source is loaded with stub imports
 * and driven by a fake `cx`. It covers what has broken twice: which file a folder resolves
 * to, and following the focused folder when the person switches project.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const FILES = new Map([
	["/home/u/.pi/agent/timeline/p/one.json", JSON.stringify({ tasks: [{ id: "1", title: "one", status: "done" }] })],
	["/home/u/.pi/agent/timeline/p/two.json", JSON.stringify({ tasks: [{ id: "1", title: "two", status: "active" }] })],
]);

let focusedCwd = "/p/one";

/** Any element call is enough: the check never renders. */
const chain = () => new Proxy(() => chain(), { get: () => chain() });

const stubs = {
	View: class {},
	div: chain,
	v_flex: chain,
	h_flex: chain,
	readTextFile: async (path) => FILES.get(path) ?? null,
	watchFolder: () => new Promise(() => {}), // the focus poll is what this check drives
	props: () => undefined,
	focused: () => ({ cwd: focusedCwd }),
	panes: () => [],
	spaces: () => [],
	home: () => "/home/u",
	theme: () => ({}),
	closeOverlay: () => null,
};

const needs = {
	"gpui-kit": ["View", "div"],
	"gpui-base": ["v_flex", "h_flex"],
	herdr: [
		"readTextFile",
		"watchFolder",
		"props",
		"focused",
		"panes",
		"spaces",
		"home",
		"theme",
		"closeOverlay",
	],
};

/** The mod is plain ESM with bare imports; swap the import lines for the stubs. */
function loadMod() {
	const source = readFileSync(new URL("./mods/pi-timeline-herdr-view/main.js", import.meta.url), "utf8");
	const prelude = Object.entries(needs)
		.map(([module, names]) => `const { ${names.join(", ")} } = globalThis.__stubs[${JSON.stringify(module)}];`)
		.join("\n");
	const body = source.replace(/^import .*$/gm, "");
	globalThis.__stubs = Object.fromEntries(
		Object.entries(needs).map(([module, names]) => [module, Object.fromEntries(names.map((n) => [n, stubs[n]]))]),
	);
	return import(`data:text/javascript;base64,${Buffer.from(`${prelude}\n${body}`).toString("base64")}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Both loop forever; the check ends with process.exit.
const asyncCx = { notify: () => {}, sleep: () => sleep(0) };
asyncCx.spawn = (body) => body(asyncCx);
const cx = { spawn: (body) => body(asyncCx), notify: () => {} };

const mod = await loadMod();
const view = new mod.default();
view.init(undefined, cx);
await sleep(5);
assert.equal(view.state.file, "/home/u/.pi/agent/timeline/p/one.json", "the focused folder picks its own file");
assert.equal(view.state.rows[0].title, "one");

// 別プロジェクトへ移る: ディスクは触られないので、1 秒ごとの見直しが拾う。
focusedCwd = "/p/two";
await sleep(20);
assert.equal(view.state.file, "/home/u/.pi/agent/timeline/p/two.json", "a focus change moves to that project's file");
assert.equal(view.state.rows[0].title, "two", "and shows that project's tasks");

// まだ誰も書いていないプロジェクトは、空のまま自分のパスを名乗る。
focusedCwd = "/p/three";
await sleep(20);
assert.equal(view.state.file, "/home/u/.pi/agent/timeline/p/three.json");
assert.equal(view.state.rows.length, 0, "no tasks borrowed from the previous project");

console.log("selfcheck: ok");
process.exit(0); // the two watch loops are meant to run forever
