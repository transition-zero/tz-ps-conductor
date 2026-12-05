import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { type StatusMode, statusPage } from "../src/status-page.ts";

function html(message: string, mode?: StatusMode): string {
	const url = statusPage(message, mode);
	return decodeURIComponent(url.slice(url.indexOf(",") + 1));
}

test("announces the message", () => {
	expect(html("Starting Conductor…")).toContain(
		'<p role="status">Starting Conductor…</p>',
	);
});

test("animates by mode, starting by default", () => {
	expect(html("a")).toContain('<body class="start">');
	expect(html("a", "quit")).toContain('<body class="quit">');
});

test("draws the mark exactly as conductor-icon.svg does", () => {
	const icon = readFileSync(
		path.join(
			import.meta.dirname,
			"../../frontend/src/features/shell/conductor-icon.svg",
		),
		"utf8",
	);
	const shapes = [...icon.matchAll(/ (?:d|fill-opacity|rx|fill)="[^"]*"/g)];

	expect(shapes.length).toBe(8);
	for (const [shape] of shapes) {
		expect(html("a")).toContain(shape);
	}
});
