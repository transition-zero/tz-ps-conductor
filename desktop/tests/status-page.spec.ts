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
	expect(html("a", "crash")).toContain('<body class="crash">');
});
