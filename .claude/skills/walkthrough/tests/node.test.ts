import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import {
	CAPTION_FLOOR,
	CAPTION_TEXT_HEIGHT,
	captionFit,
	captionHtml,
	composition,
	ROWS_PER_CARD,
	scenes,
} from "../compose.ts";
import { matches, readShown, run, VIEWPORT, type WalkRecord } from "../runner.ts";

const FRONTEND =
	process.env.WALKTHROUGH_FRONTEND ??
	resolve(import.meta.dirname, "../../../../frontend");

function record(overrides: Partial<WalkRecord> = {}): WalkRecord {
	return {
		url: "http://x/",
		viewport: VIEWPORT,
		video: null,
		steps: [],
		findings: [],
		results: [],
		failed: null,
		...overrides,
	};
}

test("readShown reads the UI's numbers, scaling only by a k, M, G or T on its own", () => {
	// Assert
	assert.equal(readShown("39,450"), 39450);
	assert.equal(readShown("-400 MW"), -400);
	assert.equal(readShown("−400 MW"), -400);
	assert.equal(readShown("6.400008 k currency"), 6400.008);
	assert.equal(readShown("1.5e-3"), 0.0015);
	assert.ok(Number.isNaN(readShown("—")));
});

test("matches allows a relative tolerance, and an absolute one near zero", () => {
	// Assert
	assert.ok(matches(39450.0001, 39450, 1e-6));
	assert.ok(!matches(39460, 39450, 1e-6));
	assert.ok(matches(1e-9, 0, 1e-6));
});

test("captions keep the page's bold, drop code ticks and escape HTML", () => {
	// Assert
	assert.equal(
		captionHtml("Click **Run…** on `a<b>`"),
		"Click <b>Run…</b> on a&lt;b&gt;",
	);
});

test("scenes: a title card, each shot with its caption and highlight, then the results", () => {
	// Arrange
	const walk = record({
		steps: [
			{
				title: "Create the project",
				caption: "**Projects → New project.** Name: `Quickstart 1`.",
				clip: false,
				start: 0,
				end: 3,
				shots: [
					{ file: "01-a.png", at: 1, box: { x: 100, y: 50, width: 40, height: 20 } },
					{ file: "01-b.png", at: 2, box: null },
				],
			},
		],
		results: [
			{ quantity: "Objective", shown: "39,450", value: 39450, expected: 39450, matches: true },
		],
	});

	// Act
	const all = scenes(walk, "Quickstart 1", "Built with abc1234");

	// Assert
	assert.equal(all.length, 4);
	assert.match(all[0].html, /Quickstart 1.*Built with abc1234/s);
	assert.equal(all[1].start, all[0].duration);
	assert.match(all[1].html, /assets\/01-a\.png/);
	assert.match(all[1].html, /class="hl"/);
	assert.match(all[1].html, /<b>Projects → New project\.<\/b>/);
	assert.doesNotMatch(all[2].html, /class="hl"/);
	assert.ok(all[1].duration >= 2);
	assert.match(all[3].html, /Objective.*39,450.*Yes/s);
});

test("a caption's text is one block beside its number, however much of it is bold", () => {
	// Arrange
	const walk = record({
		steps: [
			{
				title: "Add the generators",
				caption: "**Add component → Generator**: gen_1, and under **Show all fields**, 0.005.",
				clip: false,
				start: 0,
				end: 3,
				shots: [{ file: "05.png", at: 1, box: null }],
			},
		],
		results: [],
	});

	// Act
	const [, step] = scenes(walk, "Quickstart 1", "Built with abc1234");

	// Assert
	assert.match(
		step.html,
		/<div class="caption"><span class="n">1<\/span><span class="text"><b>Add component → Generator<\/b>: gen_1, and under <b>Show all fields<\/b>, 0\.005\.<\/span><\/div>/,
	);
});

function results(count: number) {
	return Array.from({ length: count }, (_, i) => ({
		quantity: `Quantity ${i + 1}`,
		shown: "1",
		value: 1,
		expected: 1,
		matches: true,
	}));
}

function resultCards(walk: WalkRecord) {
	return scenes(walk, "T", "S").filter((s) => /<h2>Results/.test(s.html));
}

test("40 results split across cards that each fit the frame, covering every row once in order", () => {
	// Arrange
	const walk = record({ results: results(40) });

	// Act
	const cards = resultCards(walk);

	// Assert
	const counts = cards.map((c) => (c.html.match(/<td>Quantity/g) ?? []).length);
	assert.ok(cards.length > 1);
	assert.ok(counts.every((n) => n > 0 && n <= ROWS_PER_CARD), `${counts}`);
	const order = cards.flatMap((c) => [...c.html.matchAll(/<td>Quantity (\d+)<\/td>/g)].map((m) => Number(m[1])));
	assert.deepEqual(order, Array.from({ length: 40 }, (_, i) => i + 1));
	cards.forEach((c, i) => {
		assert.match(c.html, new RegExp(`<h2>Results \\(${i + 1} of ${cards.length}\\)</h2>`));
		assert.ok(c.duration > 0);
	});
	assert.equal(cards[1].start, cards[0].start + cards[0].duration);
});

test("5 results make one card titled Results", () => {
	// Act
	const cards = resultCards(record({ results: results(5) }));

	// Assert
	assert.equal(cards.length, 1);
	assert.match(cards[0].html, /<h2>Results<\/h2>/);
});

test("a long caption is sized to fit the caption band, and not below the floor", () => {
	// Arrange
	const words = "Set the capital cost of every generator in the table and check the total".split(" ");
	const short = "Click **Run**.";
	const long = Array.from({ length: 40 }, (_, i) => words[i % words.length]).join(" ");

	// Act
	const fitShort = captionFit(short);
	const fitLong = captionFit(long);

	// Assert
	assert.equal(fitShort.size, 34);
	assert.ok(fitLong.size < 34 && fitLong.size >= CAPTION_FLOOR);
	assert.ok(fitLong.lines * fitLong.size * 1.3 <= CAPTION_TEXT_HEIGHT);
	const walk = record({
		steps: [{ title: "t", caption: long, clip: false, start: 0, end: 1, shots: [] }],
	});
	assert.match(scenes(walk, "T", "S")[1].html, new RegExp(`class="text" style="font-size:${fitLong.size}px"`));
});

test("a highlight sits over its control once the screenshot is scaled into the frame", () => {
	// Arrange
	const box = { x: 720, y: 430, width: 0, height: 0 };
	const walk = record({
		steps: [
			{ title: "t", caption: "c", clip: false, start: 0, end: 1, shots: [{ file: "a.png", at: 0, box }] },
		],
	});

	// Act
	const html = scenes(walk, "T", "S")[1].html;

	// Assert
	const left = Number(html.match(/class="hl" style="left:([\d.]+)px/)?.[1]);
	const top = Number(html.match(/class="hl" style="[^"]*top:([\d.]+)px/)?.[1]);
	assert.ok(Math.abs(left + 6 - 960) < 0.01, `left ${left}`);
	assert.ok(Math.abs(top + 6 - (1080 - 150) / 2) < 0.01, `top ${top}`);
});

test("a clip step plays the session video from its own span", () => {
	// Arrange
	const walk = record({
		video: "session.webm",
		steps: [{ title: "Run", caption: "Click **Run**.", clip: true, start: 10, end: 40, shots: [] }],
	});

	// Act
	const html = composition(scenes(walk, "T", "S"));

	// Assert
	assert.match(html, /<video id="v1" data-start="4\.000" data-duration="15\.000" data-media-start="25\.000"[^>]*src="assets\/session\.webm"/);
	assert.match(html, /data-composition-id="walkthrough" data-start="0" data-duration="27\.000"/);
});

function playwright(): { chromium: { executablePath(): string } } | null {
	try {
		const require = createRequire(join(FRONTEND, "package.json"));
		return require(require.resolve("@playwright/test"));
	} catch {
		return null;
	}
}

const browser = playwright();
const skip =
	browser === null || !existsSync(browser.chromium.executablePath())
		? "needs `pnpm install` and `pnpm exec playwright install chromium` in frontend/"
		: false;

test("run drives a script and records steps, shots, findings, results and a failure", { skip }, async () => {
	// Arrange
	const dir = await mkdtemp(join(tmpdir(), "walkthrough-runner-"));
	await writeFile(join(dir, "page.html"), '<button style="margin:40px">Go</button><p id="v">39,450</p>');
	await writeFile(
		join(dir, "script.ts"),
		`export default async function (w) {
	w.step("Press Go", "Click **Go**.");
	await w.shot("01-go", w.page.getByRole("button", { name: "Go" }));
	await w.finding("#1", "Go exists", async () => w.page.getByRole("button", { name: "Go" }).isVisible());
	await w.finding("#2", "A broken check", async () => { throw new Error("gone"); });
	w.result("Objective", await w.page.locator("#v").innerText(), 39450);
	w.step("Fail", "This step fails.");
	await w.expect(w.page.getByText("Never there")).toBeVisible({ timeout: 100 });
}`,
	);

	try {
		// Act
		const walk = await run({
			script: join(dir, "script.ts"),
			url: pathToFileURL(join(dir, "page.html")).href,
			out: join(dir, "out"),
			frontend: FRONTEND,
		});

		// Assert
		assert.equal(walk.steps.length, 2);
		assert.equal(walk.steps[0].shots[0].file, "01-go.png");
		assert.ok(walk.steps[0].shots[0].box !== null);
		assert.ok(existsSync(join(dir, "out", "01-go.png")));
		assert.deepEqual(
			walk.findings.map((f) => [f.id, f.reproduced]),
			[["#1", true], ["#2", null]],
		);
		assert.equal(walk.results[0].matches, true);
		assert.equal(walk.failed?.step, "Fail");
		assert.ok(existsSync(join(dir, "out", "session.webm")));
		const written = JSON.parse(await readFile(join(dir, "out", "walkthrough.json"), "utf8"));
		assert.equal(written.steps.length, 2);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("run records an unreachable URL as a failure before the first step", { skip }, async () => {
	// Arrange
	const dir = await mkdtemp(join(tmpdir(), "walkthrough-runner-"));
	await writeFile(join(dir, "script.ts"), "export default async function () {}");

	try {
		// Act
		const walk = await run({
			script: join(dir, "script.ts"),
			url: "http://127.0.0.1:1/",
			out: join(dir, "out"),
			frontend: FRONTEND,
		});

		// Assert
		assert.equal(walk.failed?.step, "(before the first step)");
		assert.ok(existsSync(join(dir, "out", "walkthrough.json")));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
