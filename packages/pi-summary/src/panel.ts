/** 表示する本文の最大行数。端末の 60% に収める。 */
export const panelRows = (terminalRows: number): number => Math.max(3, Math.floor(terminalRows * 0.6));

/** offset を範囲内に丸め、見える行だけを返す。 */
export const sliceWindow = (lines: string[], offset: number, rows: number): { lines: string[]; offset: number } => {
	const view = Math.max(1, Math.min(rows, lines.length));
	const start = Math.max(0, Math.min(offset, lines.length - view));
	return { lines: lines.slice(start, start + view), offset: start };
};

/** 吹き出しの幅。要約を内側に並べるぶん広めに取り、広い端末では 100 桁で頭打ち。 */
export const boxWidth = (width: number): number => Math.max(10, Math.min(width, 100));

export type Range = { start: number; end: number };

/** offset を 1 行単位で動かし、本文全体の範囲に丸める。ページ送りは delta に窓の行数を渡す。 */
export const lineScroll = (offset: number, rows: number, total: number, delta: number): number =>
	Math.max(0, Math.min(offset + delta, Math.max(0, total - rows)));

/** 画面の先頭行を含む会話の index。先頭行が会話の間の空行なら次の会話。 */
export const cardAt = (ranges: Range[], offset: number): number => {
	const index = ranges.findIndex((r) => r.end >= offset);
	return index === -1 ? ranges.length - 1 : index;
};

export type Mode = "rallies" | "min" | "handoff";

export type Show = { text: boolean; summary: boolean; work: boolean };

/** 表示は本文・要約・作業を個別に切り替える。残り 1 種だけのときは消さない。 */
export const toggleShow = (show: Show, kind: keyof Show): Show => {
	const next = { ...show, [kind]: !show[kind] };
	return next.text || next.summary || next.work ? next : show;
};

/** モードごとに遷移できる先を限定する。 */
export const MODE_TRANSITIONS: Record<Mode, Mode[]> = {
	rallies: ["min", "handoff"],
	min: ["rallies"],
	handoff: ["rallies"],
};

/** キー → 遷移先。要約はモードではなく、表示中の一覧への差し込み。 */
export const MODE_KEYS: Record<string, Mode> = { m: "min", n: "handoff", s: "rallies" };

export const canMove = (from: Mode, to: Mode): boolean => MODE_TRANSITIONS[from].includes(to);

export const modeForKey = (key: string): Mode | undefined => MODE_KEYS[key];
