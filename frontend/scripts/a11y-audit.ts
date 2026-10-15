import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import lighthouse, {
	desktopConfig,
	type Flags,
	type Result,
	type RunnerResult,
	snapshot,
} from "lighthouse";
import puppeteer, { type Browser, type Page } from "puppeteer";
import type { NetworkImport } from "../src/sdk/generated/model/networkImport.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, "../../backend/tests/fixtures/example_3.nc");
const ROUTE_TREE = resolve(HERE, "../src/routeTree.gen.ts");

const PROJECT = "demo";
const NETWORK = "example3";
const START_PATHS = ["/projects", "/frameworks"];
const HOVER_PATH = `/projects/${PROJECT}/networks/${NETWORK}`;
const HOVER_LABEL = `${HOVER_PATH} (rail row hovered)`;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const { values: options } = parseArgs({
	options: {
		"base-url": {
			type: "string",
			default: process.env.A11Y_BASE_URL ?? "http://localhost:3000",
		},
		out: { type: "string", default: process.env.A11Y_OUT_DIR ?? "a11y-report" },
		"per-route": { type: "string", default: "25" },
		"max-pages": { type: "string", default: "80" },
	},
});
const base = new URL(options["base-url"]);
const outDir = resolve(options.out);
const perRoute = Number(options["per-route"]);
const maxPages = Number(options["max-pages"]);
if (!(perRoute >= 1 && maxPages >= START_PATHS.length)) {
	throw new Error(
		`--per-route must be 1 or more, --max-pages ${START_PATHS.length} or more`,
	);
}
// Every file the audit writes matches this, and nothing else in `--out` is removed.
const OUTPUT = /^(.+\.report\.(json|html)|report\.md|status)$/;

interface Failure {
	title: string;
	pages: Map<string, Theme[]>;
	selectors: Set<string>;
}

async function api(path: string, init?: RequestInit): Promise<Response> {
	return fetch(new URL(`/api${path}`, base), init);
}

async function seed(): Promise<void> {
	if ((await api(`/projects/${PROJECT}`)).status === 404) {
		const created = await api("/projects", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: PROJECT }),
		});
		if (!created.ok) throw new Error(`Creating ${PROJECT}: ${created.status}`);
	}
	if ((await api(`/projects/${PROJECT}/networks/${NETWORK}`)).ok) return;

	const form = new FormData();
	form.append("file", new Blob([readFileSync(FIXTURE)]), "example_3.nc");
	const query = new URLSearchParams({ name: NETWORK, framework: "pypsa" });
	const accepted = await api(`/projects/${PROJECT}/networks:import?${query}`, {
		method: "POST",
		body: form,
	});
	if (!accepted.ok) throw new Error(`Importing ${NETWORK}: ${accepted.status}`);
	let job = (await accepted.json()) as NetworkImport;
	const deadline = Date.now() + 5 * 60_000;
	while (job.status === "queued" || job.status === "running") {
		if (Date.now() > deadline)
			throw new Error(`Import ${job.id} did not finish`);
		await new Promise((settle) => setTimeout(settle, 1000));
		job = (await (await api(`/imports/${job.id}`)).json()) as NetworkImport;
	}
	if (job.status !== "succeeded")
		throw new Error(`Import failed: ${job.error}`);
}

function routePatterns(): string[][] {
	const block = /fullPaths:((?:\s*\|\s*'[^']*')+)/.exec(
		readFileSync(ROUTE_TREE, "utf8"),
	);
	if (!block?.[1]) throw new Error(`No fullPaths in ${ROUTE_TREE}`);
	return [...block[1].matchAll(/'([^']*)'/g)]
		.map((match) => (match[1] ?? "").split("/").filter(Boolean))
		.filter((segments) => !segments.includes("$"));
}

// Static segments beat parameters, so `/versions/compare` is not taken for a `$type`.
function routeShape(patterns: string[][], path: string): string | undefined {
	const segments = path.split("/").filter(Boolean);
	const matches = patterns.filter(
		(pattern) =>
			pattern.length === segments.length &&
			pattern.every((part, i) => part.startsWith("$") || part === segments[i]),
	);
	const params = (pattern: string[]) =>
		pattern.filter((part) => part.startsWith("$")).length;
	matches.sort((a, b) => params(a) - params(b));
	return matches[0] && `/${matches[0].join("/")}`;
}

// A tab per URL: the dev server's devtools hold an event stream open for each load,
// and six of them take every connection Chrome allows one host.
async function inTab<T>(
	browser: Browser,
	use: (page: Page) => Promise<T>,
): Promise<T> {
	const page = await browser.newPage();
	try {
		return await use(page);
	} finally {
		await page.close();
	}
}

// A page that polls never goes quiet, so the wait gives up after ten seconds.
async function open(page: Page, path: string): Promise<void> {
	await page.goto(new URL(path, base).href, { waitUntil: "load" });
	await page
		.waitForNetworkIdle({ idleTime: 500, concurrency: 1, timeout: 10_000 })
		.catch(() => undefined);
}

async function crawl(browser: Browser): Promise<string[]> {
	const patterns = routePatterns();
	const perShape = new Map<string, number>();
	const seen = new Set<string>();
	const queue = [...START_PATHS];
	const pages: string[] = [];

	while (queue.length > 0 && pages.length < maxPages) {
		const path = queue.shift() as string;
		// Names are unique ignoring case, and the app links PyPSA as `PyPSA` and `pypsa`.
		if (seen.has(path.toLowerCase())) continue;
		seen.add(path.toLowerCase());
		const shape = routeShape(patterns, path);
		if (!shape) continue;
		const count = perShape.get(shape) ?? 0;
		if (count >= perRoute) continue;
		perShape.set(shape, count + 1);
		pages.push(path);
		console.error(`Crawling ${path}`);

		const hrefs = await inTab(browser, async (page) => {
			await open(page, path);
			return page.$$eval("a[href]", (links) =>
				links.map((link) => (link as HTMLAnchorElement).href),
			);
		});
		for (const href of hrefs) {
			const url = new URL(href);
			if (url.origin !== base.origin) continue;
			queue.push(url.pathname.replace(/(.)\/$/, "$1"));
		}
	}
	return pages;
}

// next-themes reads the `theme` key; Lighthouse would clear it between pages, hence
// `disableStorageReset` below.
async function applyTheme(browser: Browser, theme: Theme): Promise<void> {
	await inTab(browser, async (page) => {
		await page.goto(base.href, { waitUntil: "load" });
		await page.evaluate((value) => localStorage.setItem("theme", value), theme);
	});
}

const flags: Flags = {
	output: ["json", "html"],
	onlyCategories: ["accessibility"],
	disableStorageReset: true,
	formFactor: "desktop",
	screenEmulation: {
		mobile: false,
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		disabled: false,
	},
	logLevel: "error",
};

async function audit(page: Page, path: string, theme: Theme): Promise<Result> {
	const run = await lighthouse(
		new URL(path, base).href,
		flags,
		desktopConfig,
		page,
	);
	return keep(run, page, path, theme);
}

// The rail's row actions stay transparent until their row is hovered, and Lighthouse
// passes over what cannot be seen. Hovering the deepest row shows its ancestors' too.
async function auditRailHover(page: Page, theme: Theme): Promise<Result> {
	await open(page, HOVER_PATH);
	const row = (await page.$$(':has(> [data-sidebar="menu-action"])')).at(-1);
	if (!row) throw new Error(`The rail on ${HOVER_PATH} shows no row actions`);
	await row.hover();
	const run = await snapshot(page, { config: desktopConfig, flags });
	return keep(run, page, HOVER_LABEL, theme);
}

async function keep(
	run: RunnerResult | undefined,
	page: Page,
	path: string,
	theme: Theme,
): Promise<Result> {
	if (!run) throw new Error(`Lighthouse returned nothing for ${path}`);
	if (run.lhr.runtimeError) {
		throw new Error(`${path} (${theme}): ${run.lhr.runtimeError.message}`);
	}
	const dark = await page.evaluate(() =>
		document.documentElement.classList.contains("dark"),
	);
	if (dark !== (theme === "dark")) {
		throw new Error(`${path} rendered in the wrong theme for a ${theme} audit`);
	}
	const name = `${path.slice(1).replace(/[^\w-]+/g, "_") || "root"}.${theme}`;
	const [json, html] = run.report as string[];
	writeFileSync(join(outDir, `${name}.report.json`), json ?? "");
	writeFileSync(join(outDir, `${name}.report.html`), html ?? "");
	return run.lhr;
}

function shortSelector(selector: string): string {
	const tail = selector
		.split(" > ")
		.slice(-2)
		.join(" > ")
		.replace(/#base-ui-[\w-]+/g, "");
	return tail.length > 80 ? `${tail.slice(0, 77)}...` : tail;
}

function collect(
	failures: Map<string, Failure>,
	lhr: Result,
	path: string,
	theme: Theme,
) {
	for (const ref of lhr.categories.accessibility?.auditRefs ?? []) {
		const result = lhr.audits[ref.id];
		if (result?.scoreDisplayMode === "error") {
			throw new Error(
				`${path} (${theme}): ${ref.id} errored: ${result.errorMessage ?? "no message"}`,
			);
		}
		if (result?.scoreDisplayMode !== "binary" || result.score !== 0) continue;
		const failure = failures.get(ref.id) ?? {
			title: result.title,
			pages: new Map(),
			selectors: new Set(),
		};
		failure.pages.set(path, [...(failure.pages.get(path) ?? []), theme]);
		const items = (
			result.details as { items?: { node?: { selector?: string } }[] }
		)?.items;
		for (const item of items ?? []) {
			if (item.node?.selector)
				failure.selectors.add(shortSelector(item.node.selector));
		}
		failures.set(ref.id, failure);
	}
}

const MAX_ROWS = 25;
const MAX_SELECTORS = 6;

function report(pages: string[], failures: Map<string, Failure>): string {
	const failing = new Set(
		[...failures.values()].flatMap((f) => [...f.pages.keys()]),
	);
	const lines = [
		`Lighthouse audited ${pages.length - 1} pages found from \`/projects\` and \`/frameworks\`, and \`${HOVER_PATH}\` with a rail row hovered, each in the light and dark themes, against project \`${PROJECT}\` with network \`${NETWORK}\`.`,
		"",
		failures.size === 0
			? "**No accessibility audit fails.**"
			: `**${failures.size} audits fail, on ${failing.size} of the ${pages.length} audited.**`,
	];
	for (const [id, failure] of [...failures].sort(([a], [b]) =>
		a.localeCompare(b),
	)) {
		const rows = [...failure.pages].sort(([a], [b]) => a.localeCompare(b));
		lines.push(
			"",
			`### \`${id}\``,
			"",
			failure.title,
			"",
			"| Page | Themes |",
			"| --- | --- |",
		);
		for (const [path, themes] of rows.slice(0, MAX_ROWS)) {
			lines.push(`| \`${path}\` | ${themes.join(", ")} |`);
		}
		if (rows.length > MAX_ROWS)
			lines.push(`| and ${rows.length - MAX_ROWS} more | |`);
		const selectors = [...failure.selectors];
		if (selectors.length > 0) {
			const shown = selectors
				.slice(0, MAX_SELECTORS)
				.map((s) => `\`${s.replaceAll("|", "\\|")}\``);
			const more =
				selectors.length > MAX_SELECTORS
					? `, and ${selectors.length - MAX_SELECTORS} more`
					: "";
			lines.push("", `Selectors: ${shown.join(", ")}${more}.`);
		}
	}
	lines.push("", "<details><summary>Pages audited</summary>", "");
	for (const path of pages) lines.push(`- \`${path}\``);
	lines.push("", "</details>");
	return `${lines.join("\n")}\n`;
}

mkdirSync(outDir, { recursive: true });
for (const file of readdirSync(outDir)) {
	if (OUTPUT.test(file)) rmSync(join(outDir, file));
}

await seed();

// Ubuntu's AppArmor refuses Chrome's sandbox on GitHub's runners.
const browser = await puppeteer.launch({
	defaultViewport: { width: 1440, height: 900 },
	args: process.env.CI ? ["--no-sandbox"] : [],
});
try {
	const pages = await crawl(browser);
	const missed = START_PATHS.filter((path) => !pages.includes(path));
	if (missed.length > 0)
		throw new Error(`The crawl missed ${missed.join(", ")}`);
	const failures = new Map<string, Failure>();
	for (const theme of THEMES) {
		await applyTheme(browser, theme);
		for (const path of pages) {
			console.error(`Auditing ${path} (${theme})`);
			const lhr = await inTab(browser, (page) => audit(page, path, theme));
			collect(failures, lhr, path, theme);
		}
		console.error(`Auditing ${HOVER_LABEL} (${theme})`);
		const lhr = await inTab(browser, (page) => auditRailHover(page, theme));
		collect(failures, lhr, HOVER_LABEL, theme);
	}
	const markdown = report([...pages, HOVER_LABEL], failures);
	writeFileSync(join(outDir, "report.md"), markdown);
	writeFileSync(
		join(outDir, "status"),
		failures.size === 0 ? "clean\n" : "failing\n",
	);
	console.log(markdown);
	process.exitCode = failures.size === 0 ? 0 : 1;
} finally {
	await browser.close();
}
