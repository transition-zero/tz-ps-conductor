// Turns a run's `walkthrough.json` into a hyperframes project: `index.html` and its
// assets, ready for `npx hyperframes render`.
//
//   node compose.ts --run <run dir> --to <project dir> --title <text> --subtitle <text>

import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Box, Result, WalkRecord } from "./runner.ts";

const WIDTH = 1920;
const HEIGHT = 1080;
const CAPTION = 150;
const CAPTION_PAD = 20;
const CAPTION_SIZE = 34;
const CAPTION_FLOOR = 24;
const CAPTION_LINE = 1.3;
const CAPTION_TEXT_HEIGHT = CAPTION - 2 * CAPTION_PAD;
// Side padding, the number badge and its gap.
const CAPTION_TEXT_WIDTH = WIDTH - 2 * 80 - 56 - 24;
// Average glyph width as a fraction of the font size, with room for bold.
const GLYPH_WIDTH = 0.55;
const TITLE_SECONDS = 4;
const RESULTS_SECONDS = 8;
const MIN_RESULTS_CARD_SECONDS = 4;
// The results card's heading and margins; the table gets the rest of the frame.
const RESULTS_HEADING = 160;
const MAX_FONT = 34;
const MIN_FONT = 22;
const ROW_LINE = 1.2;
const MIN_SHOT_SECONDS = 2;
const MAX_CLIP_SECONDS = 15;
// A caption stays up long enough to read at about 150 words a minute.
const WORDS_PER_SECOND = 2.5;

export interface Scene {
	start: number;
	duration: number;
	html: string;
	video?: { src: string; from: number; left: number; width: number };
}

export function escape(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

// The page's step text is Markdown; a caption keeps its bold and drops its code ticks.
export function captionHtml(text: string): string {
	return escape(text)
		.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
		.replaceAll("`", "");
}

export function captionFit(text: string): { size: number; fits: boolean } {
	const chars = text.replaceAll("**", "").replaceAll("`", "").length;
	for (let size = CAPTION_SIZE; ; size -= 2) {
		const lines = Math.max(
			1,
			Math.ceil((chars * GLYPH_WIDTH * size) / CAPTION_TEXT_WIDTH),
		);
		const fits = lines * size * CAPTION_LINE <= CAPTION_TEXT_HEIGHT;
		if (fits || size <= CAPTION_FLOOR) {
			return { size, fits };
		}
	}
}

export function captionsTooLong(
	record: WalkRecord,
): { step: number; title: string; length: number }[] {
	return record.steps.flatMap((s, i) =>
		captionFit(s.caption).fits
			? []
			: [{ step: i + 1, title: s.title, length: s.caption.length }],
	);
}

export function readingSeconds(text: string): number {
	const words = text.split(/\s+/).filter(Boolean).length;
	return Math.min(12, Math.max(4, words / WORDS_PER_SECOND));
}

function frame(viewport: { width: number; height: number }) {
	const scale = (HEIGHT - CAPTION) / viewport.height;
	const width = viewport.width * scale;
	return { scale, left: (WIDTH - width) / 2, width };
}

function highlight(box: Box | null, place: ReturnType<typeof frame>): string {
	if (box === null) {
		return "";
	}
	const pad = 6;
	return `<div class="hl" style="left:${place.left + box.x * place.scale - pad}px;top:${box.y * place.scale - pad}px;width:${box.width * place.scale + 2 * pad}px;height:${box.height * place.scale + 2 * pad}px"></div>`;
}

// A table's height is its rows times their line, two paddings and a border; the padding is
// a quarter of the font.
function rowHeight(font: number): number {
	return font * (ROW_LINE + 0.5) + 1;
}

function resultsTable(results: Result[], font: number): string {
	const rows = results
		.map(
			(r) =>
				`<tr><td>${escape(r.quantity)}</td><td>${escape(r.shown)}</td><td>${r.expected.toLocaleString("en-GB", { maximumSignificantDigits: 12 })}</td><td>${r.matches ? "Yes" : "No"}</td></tr>`,
		)
		.join("");
	return `<table style="font-size:${font}px;line-height:${ROW_LINE};--pad:${font / 4}px"><colgroup><col style="width:50%"><col style="width:18%"><col style="width:20%"><col style="width:12%"></colgroup><tr><th>Quantity</th><th>UI</th><th>Expected</th><th>Match</th></tr>${rows}</table>`;
}

// Cards of equal length, each sized to fill the frame up to MAX_FONT; as many cards as
// it takes to keep the font at MIN_FONT or more.
export function resultsCards(results: Result[]): { rows: Result[]; font: number }[] {
	const room = HEIGHT - RESULTS_HEADING;
	const capacity = Math.floor(room / rowHeight(MIN_FONT)) - 1;
	const cards = Math.max(1, Math.ceil(results.length / capacity));
	const each = Math.ceil(results.length / cards);
	const fit = (room / (each + 1) - 1) / (ROW_LINE + 0.5);
	const font = Math.min(MAX_FONT, Math.floor(fit));
	return Array.from({ length: cards }, (_, i) => ({
		rows: results.slice(i * each, (i + 1) * each),
		font,
	}));
}

export function scenes(
	record: WalkRecord,
	title: string,
	subtitle: string,
): Scene[] {
	const place = frame(record.viewport);
	const out: Scene[] = [
		{
			start: 0,
			duration: TITLE_SECONDS,
			html: `<section class="card"><h1>${escape(title)}</h1><p>${escape(subtitle)}</p></section>`,
		},
	];
	let at = TITLE_SECONDS;
	const caption = (n: number, text: string) => {
		const { size } = captionFit(text);
		const style = size < CAPTION_SIZE ? ` style="font-size:${size}px"` : "";
		return `<div class="caption"><span class="n">${n}</span><span class="text"${style}>${captionHtml(text)}</span></div>`;
	};

	record.steps.forEach((step, index) => {
		const reading = readingSeconds(step.caption);
		if (step.clip && record.video !== null) {
			const length = Math.min(step.end - step.start, MAX_CLIP_SECONDS);
			const duration = Math.max(length, reading);
			out.push({
				start: at,
				duration,
				html: caption(index + 1, step.caption),
				video: {
					src: `assets/${record.video}`,
					from: step.end - length,
					left: place.left,
					width: place.width,
				},
			});
			at += duration;
			return;
		}
		const shots = step.shots.length > 0 ? step.shots : [null];
		const each = Math.max(MIN_SHOT_SECONDS, reading / shots.length);
		for (const shot of shots) {
			const image =
				shot === null
					? ""
					: `<img src="assets/${shot.file}" style="left:${place.left}px;width:${place.width}px">${highlight(shot.box, place)}`;
			out.push({
				start: at,
				duration: each,
				html: `${image}${caption(index + 1, step.caption)}`,
			});
			at += each;
		}
	});

	const cards = resultsCards(record.results);
	const each = Math.max(MIN_RESULTS_CARD_SECONDS, RESULTS_SECONDS / cards.length);
	cards.forEach((card, i) => {
		out.push({
			start: at,
			duration: each,
			html: `<section class="card"><h2>Results${cards.length > 1 ? ` (${i + 1} of ${cards.length})` : ""}</h2>${resultsTable(card.rows, card.font)}</section>`,
		});
		at += each;
	});
	return out;
}

export function composition(all: Scene[]): string {
	const total = all.reduce((end, s) => Math.max(end, s.start + s.duration), 0);
	const body = all
		.map((s, i) => {
			const timing = `data-start="${s.start.toFixed(3)}" data-duration="${s.duration.toFixed(3)}"`;
			const video = s.video
				? `<video id="v${i}" ${timing} data-media-start="${s.video.from.toFixed(3)}" data-track-index="0" src="${s.video.src}" muted playsinline style="left:${s.video.left}px;width:${s.video.width}px"></video>`
				: "";
			return `${video}<div id="s${i}" class="clip" ${timing} data-track-index="1">${s.html}</div>`;
		})
		.join("\n");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${WIDTH}, height=${HEIGHT}">
<style>
body { margin: 0; background: #0f172a; }
#root { position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; background: #0f172a; font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #f8fafc; }
.clip { position: absolute; inset: 0; }
.clip img, video { position: absolute; top: 0; height: ${HEIGHT - CAPTION}px; }
video { z-index: 0; }
.clip { z-index: 1; }
.hl { position: absolute; border: 5px solid #f59e0b; border-radius: 10px; box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.25); }
.caption { position: absolute; left: 0; right: 0; bottom: 0; height: ${CAPTION}px; box-sizing: border-box; padding: ${CAPTION_PAD}px 80px; font-size: ${CAPTION_SIZE}px; line-height: ${CAPTION_LINE}; overflow: hidden; background: #0f172a; display: flex; align-items: center; gap: 24px; }
.caption .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.caption .n { flex: none; width: 56px; height: 56px; border-radius: 28px; background: #f59e0b; color: #0f172a; font-weight: 700; display: grid; place-items: center; }
.card { position: absolute; inset: 0 0 0 0; display: grid; place-content: center; text-align: center; }
.card h1 { font-size: 80px; margin: 0 0 24px; }
.card h2 { font-size: 64px; margin: 0 0 32px; }
.card p { font-size: 40px; color: #cbd5e1; margin: 0; }
table { border-collapse: collapse; margin: 0 auto; table-layout: fixed; width: 1600px; }
th, td { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: var(--pad) 28px; border-bottom: 1px solid #334155; text-align: left; }
</style>
</head>
<body>
<div id="root" data-composition-id="walkthrough" data-start="0" data-duration="${total.toFixed(3)}" data-width="${WIDTH}" data-height="${HEIGHT}" data-no-timeline>
${body}
</div>
</body>
</html>
`;
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			run: { type: "string" },
			to: { type: "string" },
			title: { type: "string" },
			subtitle: { type: "string" },
		},
	});
	const { run, to, title, subtitle } = values;
	if (!run || !to || !title || !subtitle) {
		console.error(
			"usage: node compose.ts --run <run dir> --to <project dir> --title <text> --subtitle <text>",
		);
		process.exit(2);
	}
	const record: WalkRecord = JSON.parse(
		await readFile(join(run, "walkthrough.json"), "utf8"),
	);
	await mkdir(join(to, "assets"), { recursive: true });
	const files = record.steps.flatMap((s) => s.shots.map((shot) => shot.file));
	if (record.video !== null) {
		files.push(record.video);
	}
	for (const file of files) {
		await copyFile(join(run, file), join(to, "assets", file));
	}
	for (const c of captionsTooLong(record)) {
		console.error(
			`warning: step ${c.step} "${c.title}" has a ${c.length}-character caption that does not fit the band at ${CAPTION_FLOOR} px; shorten it`,
		);
	}
	const all = scenes(record, title, subtitle);
	await writeFile(join(to, "index.html"), composition(all));
	const end = all.at(-1);
	console.log(
		`${all.length} scenes, ${end ? (end.start + end.duration).toFixed(1) : 0} s`,
	);
}
