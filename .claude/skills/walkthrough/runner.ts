// Runs one walkthrough script against a served app and writes `walkthrough.json`, a
// screenshot per shot and `session.webm` into --out.
//
//   node runner.ts --script <walkthrough.ts> --url <app url> --out <dir> --frontend <frontend dir>
//
// Playwright is resolved from --frontend's node_modules, because this file sits outside
// every package and no package may gain a dependency for it.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { expect as Expect, Locator, Page } from "@playwright/test";

export const VIEWPORT = { width: 1440, height: 860 };

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface Shot {
	file: string;
	at: number;
	box: Box | null;
}

export interface Step {
	title: string;
	caption: string;
	clip: boolean;
	start: number;
	end: number;
	shots: Shot[];
}

// `reproduced` is null when the check itself failed, usually because the UI it reads
// has changed; a person then decides from the screenshots.
export interface Finding {
	id: string;
	title: string;
	reproduced: boolean | null;
	error?: string;
}

export interface Result {
	quantity: string;
	shown: string;
	value: number;
	expected: number;
	matches: boolean;
}

export interface WalkRecord {
	url: string;
	viewport: typeof VIEWPORT;
	video: string | null;
	steps: Step[];
	findings: Finding[];
	results: Result[];
	failed: { step: string; message: string; shot: string } | null;
}

export interface Walk {
	page: Page;
	expect: typeof Expect;
	step(title: string, caption: string, options?: { clip?: boolean }): void;
	shot(name: string, highlight?: Locator): Promise<void>;
	finding(
		id: string,
		title: string,
		check: () => Promise<boolean>,
	): Promise<void>;
	result(
		quantity: string,
		shown: string,
		expected: number,
		tolerance?: number,
	): void;
}

// Reads a number as the UI shows it: "39,450", "-400 MW", "6.400008 k currency". A
// k, M, G or T scales the number only when it stands alone, so "400 MW" is 400.
export function readShown(shown: string): number {
	const match = shown
		.replaceAll(",", "")
		.replaceAll("−", "-")
		.match(/(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)(?:\s*([kMGT])(?=\s|$))?/);
	if (match === null) {
		return Number.NaN;
	}
	const scale = { k: 1e3, M: 1e6, G: 1e9, T: 1e12 }[match[2] ?? ""] ?? 1;
	return Number(match[1]) * scale;
}

export function matches(
	value: number,
	expected: number,
	tolerance: number,
): boolean {
	return (
		Math.abs(value - expected) <= tolerance * Math.max(1, Math.abs(expected))
	);
}

export async function run(options: {
	script: string;
	url: string;
	out: string;
	frontend: string;
}): Promise<WalkRecord> {
	const require = createRequire(join(resolve(options.frontend), "package.json"));
	const playwright = require("@playwright/test");
	const walkthrough = (await import(pathToFileURL(resolve(options.script)).href))
		.default as (walk: Walk) => Promise<void>;
	await mkdir(options.out, { recursive: true });

	const browser = await playwright.chromium.launch();
	const context = await browser.newContext({
		viewport: VIEWPORT,
		recordVideo: { dir: options.out, size: VIEWPORT },
	});
	const page: Page = await context.newPage();
	const started = performance.now();
	const now = () => (performance.now() - started) / 1000;
	const record: WalkRecord = {
		url: options.url,
		viewport: VIEWPORT,
		video: null,
		steps: [],
		findings: [],
		results: [],
		failed: null,
	};
	const current = () => record.steps.at(-1);

	const walk: Walk = {
		page,
		expect: playwright.expect,
		step(title, caption, stepOptions) {
			const last = current();
			if (last !== undefined) {
				last.end = now();
			}
			record.steps.push({
				title,
				caption,
				clip: stepOptions?.clip ?? false,
				start: now(),
				end: now(),
				shots: [],
			});
		},
		async shot(name, highlight) {
			// A menu or sheet caught mid-fade is half transparent in the shot. Endless
			// animations, such as a spinner, are left running.
			await page.evaluate(() =>
				Promise.all(
					document
						.getAnimations()
						.filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
						.map((a) => a.finished.catch(() => {})),
				),
			);
			const box = highlight === undefined ? null : await highlight.boundingBox();
			const file = `${name}.png`;
			await page.screenshot({ path: join(options.out, file) });
			current()?.shots.push({ file, at: now(), box });
		},
		async finding(id, title, check) {
			try {
				record.findings.push({ id, title, reproduced: await check() });
			} catch (error) {
				record.findings.push({
					id,
					title,
					reproduced: null,
					error: String(error),
				});
			}
		},
		result(quantity, shown, expected, tolerance = 1e-6) {
			const value = readShown(shown);
			record.results.push({
				quantity,
				shown,
				value,
				expected,
				matches: matches(value, expected, tolerance),
			});
		},
	};

	try {
		await page.goto(options.url);
		await walkthrough(walk);
	} catch (error) {
		const shot = "failed.png";
		await page.screenshot({ path: join(options.out, shot) }).catch(() => {});
		record.failed = {
			step: current()?.title ?? "(before the first step)",
			message: String(error),
			shot,
		};
	}
	const last = current();
	if (last !== undefined) {
		last.end = now();
	}

	const video = page.video();
	await context.close();
	await browser.close();
	if (video !== null) {
		await rename(await video.path(), join(options.out, "session.webm"));
		record.video = "session.webm";
	}
	await writeFile(
		join(options.out, "walkthrough.json"),
		`${JSON.stringify(record, null, "\t")}\n`,
	);
	return record;
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			script: { type: "string" },
			url: { type: "string" },
			out: { type: "string" },
			frontend: { type: "string" },
		},
	});
	const { script, url, out, frontend } = values;
	if (!script || !url || !out || !frontend) {
		console.error(
			"usage: node runner.ts --script <file> --url <app url> --out <dir> --frontend <dir>",
		);
		process.exit(2);
	}
	const record = await run({ script, url, out, frontend });
	const missed = record.results.filter((result) => !result.matches).length;
	console.log(
		`${record.steps.length} steps, ${record.findings.length} findings, ${record.results.length - missed}/${record.results.length} results match${record.failed ? `, FAILED at "${record.failed.step}": ${record.failed.message}` : ""}`,
	);
	process.exit(record.failed || missed > 0 ? 1 : 0);
}
