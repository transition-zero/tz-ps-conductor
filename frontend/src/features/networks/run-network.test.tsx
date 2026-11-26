import { QueryClient } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getListFrameworkComponentTypesMockHandler,
	getListFrameworkMethodsMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunMockHandler,
	getListNetworkMethodsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import {
	writeDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import {
	invalidateLanded,
	latestRunQueryOptions,
	runHistoryQueryOptions,
} from "#/features/networks/latest-run";
import { networkRunsQueryOptions } from "#/features/runs/repeated-run";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft, storedDraft } from "#/test/draft";
import { tree } from "#/test/explorer";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkMethods,
	networkPage,
	project,
	projectPage,
	pypsaMethods,
	run,
	runPage,
	version,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { FakeLog } from "#/test/run-log";
import {
	captureBatches,
	capturePatches,
	LABELS,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const PAGE = "/projects/Iberia%202035/networks/iberia-base";
const IBERIA = network("Iberia 2035", "iberia-base", { version_id: "v-8" });

const QUEUED = run("r-1", { submitted_at: "2026-10-07T09:00:00Z" });
const RUNNING = run("r-1", {
	status: "running",
	submitted_at: "2026-10-07T09:00:00Z",
	started_at: "2026-10-07T09:00:00Z",
});
const SUCCEEDED = run("r-1", {
	status: "succeeded",
	submitted_at: "2026-10-07T09:00:00Z",
	started_at: "2026-10-07T09:00:00Z",
	finished_at: "2026-10-07T09:03:00Z",
	objective: 1_234_000_000,
	output_version_id: "v-10",
});
const FAILED = run("r-1", {
	status: "failed",
	submitted_at: "2026-10-07T09:00:00Z",
	finished_at: "2026-10-07T09:00:05Z",
	failure_reason: "solver_not_provisioned",
	error: "HiGHS is not installed",
});

afterEach(() => {
	vi.useRealTimers();
});

function pollEveryTick() {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.setSystemTime(new Date("2026-10-07T09:02:14Z"));
}

async function tick(ms = 5_000) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

// Answers the listing with each page in turn, then the last one for every later read.
// `reads` holds the latest-run reads (limit 1), each answered with the next page; a
// longer listing, such as the history's, is answered with the page last given.
function arrangeRuns(...pages: Run[][]) {
	const reads: URL[] = [];
	const pageAt = (read: number) =>
		pages[Math.max(0, Math.min(read, pages.length - 1))] ?? [];
	server.use(
		http.get("*/runs", ({ request }) => {
			const url = new URL(request.url);
			if (url.searchParams.get("limit") !== "1") {
				return HttpResponse.json(runPage(pageAt(reads.length - 1)));
			}
			reads.push(url);
			return HttpResponse.json(runPage(pageAt(reads.length - 1)));
		}),
	);
	return reads;
}

function arrangeNetwork({ landed }: { landed?: () => boolean } = {}) {
	server.use(
		getGetNetworkMockHandler(() =>
			landed?.() ? { ...IBERIA, version_id: "v-10" } : IBERIA,
		),
		getListNetworksMockHandler(networkPage([IBERIA])),
		getListNetworkVersionsMockHandler({
			items: [
				version(10, "Results of run r-1", { version_id: "v-10" }),
				version(9, "Edit 1 generator", { version_id: "v-9" }),
				version(8, "Edit 4 generators", { version_id: "v-8" }),
			],
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
	);
}

interface Posted {
	path: string;
	idempotencyKey: string | null;
	ifMatch: string | null;
}

function arrangeCreate(log: string[] = [], bodies: string[] = []) {
	const posted: Posted[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks/:name/runs",
			async ({ request }) => {
				log.push("run");
				bodies.push(await request.text());
				posted.push({
					path: new URL(request.url).pathname,
					idempotencyKey: request.headers.get("Idempotency-Key"),
					ifMatch: request.headers.get("If-Match"),
				});
				return HttpResponse.json(QUEUED, { status: 202 });
			},
		),
	);
	return posted;
}

function pill() {
	return screen.findByRole("link", {
		name: /^(Not run yet|Queued|Running|Succeeded|Failed)/,
	});
}

test("Run… names the network and its version, posts a run of that version with an Idempotency-Key, and the pill follows it to success, then stops polling", async () => {
	// Arrange
	pollEveryTick();
	const posted = arrangeCreate();
	arrangeNetwork({ landed: () => posted.length > 0 });
	const reads = arrangeRuns([], [RUNNING], [SUCCEEDED]);
	await renderWithRouter({ initialLocation: PAGE });
	expect(await screen.findByText("Not run yet")).toBeInTheDocument();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	const confirm = within(
		await screen.findByRole("alertdialog", { name: "Run iberia-base?" }),
	);
	expect(confirm.getByText(/v8 Edit 4 generators/)).toBeInTheDocument();
	await userEvent.click(confirm.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(posted).toEqual([
		{
			path: "/api/projects/Iberia%202035/networks/iberia-base/runs",
			idempotencyKey: expect.stringMatching(/.+/),
			ifMatch: '"v-8"',
		},
	]);
	expect(reads[0]?.searchParams.get("project")).toBe("Iberia 2035");
	expect(reads[0]?.searchParams.get("network")).toBe("iberia-base");
	expect(reads[0]?.searchParams.get("limit")).toBe("1");

	await tick();
	expect(await pill()).toHaveTextContent(/^Running · 2m 1\ds/);
	await tick();
	expect(await pill()).toHaveTextContent("Succeeded · objective 1,234,000,000");
	expect(await pill()).toHaveAttribute("title", "Objective 1,234,000,000");

	const settled = reads.length;
	await tick(20_000);
	expect(reads).toHaveLength(settled);
});

// jsdom measures every element as zero wide, so a name fits its line unless this
// makes it wider.
function stubNameWiderThanItsLine(name: string) {
	const spy = vi
		.spyOn(HTMLElement.prototype, "scrollWidth", "get")
		.mockImplementation(function (this: HTMLElement) {
			return this.textContent === name ? 400 : 0;
		});
	onTestFinished(() => spy.mockRestore());
}

// Tabs once round the dialog's focus trap, stopping early on the network's name.
async function tabToName(name: string) {
	const stops: Element[] = [];
	for (;;) {
		await userEvent.tab();
		const focused = document.activeElement;
		if (focused?.textContent === name) {
			return focused;
		}
		if (focused === null || stops.includes(focused)) {
			return undefined;
		}
		stops.push(focused);
	}
}

test("a name too long for the run dialog's line shows in full in a tooltip when the keyboard reaches it", async () => {
	// Arrange
	stubNameWiderThanItsLine("iberia-base");
	arrangeNetwork();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	const dialog = await screen.findByRole("alertdialog", {
		name: "Run iberia-base?",
	});

	// Act
	const focused = await tabToName("iberia-base");

	// Assert
	expect(focused).toBeDefined();
	expect(
		await screen.findByText("iberia-base", {
			selector: "[data-slot=tooltip-content]",
		}),
	).toBeVisible();
	expect(dialog).toHaveAccessibleName("Run iberia-base?");
});

test("a name that fits the run dialog's line is not a Tab stop", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	await screen.findByRole("alertdialog", { name: "Run iberia-base?" });

	// Act
	const focused = await tabToName("iberia-base");

	// Assert
	expect(focused).toBeUndefined();
});

test("a double click on Run posts one run", async () => {
	// Arrange
	arrangeNetwork();
	const posted = arrangeCreate();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	const confirm = within(await screen.findByRole("alertdialog"));

	// Act
	await userEvent.dblClick(confirm.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(posted).toHaveLength(1);
});

test("a run the server refuses toasts its detail and leaves the network not run", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/runs", () =>
			problemResponse(422, "network-not-runnable", "The network has no buses."),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));

	// Act
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Run",
		}),
	);

	// Assert
	expect(
		await screen.findByText("The network has no buses."),
	).toBeInTheDocument();
	expect(screen.getByText("Not run yet")).toBeInTheDocument();
});

async function confirmRun() {
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Run",
		}),
	);
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
}

function arrangeCreateAnswering(...answers: ("502" | "422" | "202")[]) {
	const keys: (string | null)[] = [];
	server.use(
		http.post("*/projects/:project/networks/:name/runs", ({ request }) => {
			keys.push(request.headers.get("Idempotency-Key"));
			const answer = answers[Math.min(keys.length - 1, answers.length - 1)];
			if (answer === "502") {
				return new HttpResponse(null, { status: 502 });
			}
			if (answer === "422") {
				return problemResponse(422, "network-not-runnable", "No buses.");
			}
			return HttpResponse.json(QUEUED, { status: 202 });
		}),
	);
	return keys;
}

test("a run retried after a post with no answer sends the same key", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const keys = arrangeCreateAnswering("502", "202");
	await renderWithRouter({ initialLocation: PAGE });
	await confirmRun();

	// Act
	await confirmRun();

	// Assert
	expect(keys).toHaveLength(2);
	expect(keys[1]).toBe(keys[0]);
});

test("a run confirmed after the server answered sends a new key", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const keys = arrangeCreateAnswering("422", "202");
	await renderWithRouter({ initialLocation: PAGE });
	await confirmRun();

	// Act
	await confirmRun();

	// Assert
	expect(keys).toHaveLength(2);
	expect(keys[1]).not.toBe(keys[0]);
});

test("a post with no answer re-reads the latest run, so a run the server queued shows", async () => {
	// Arrange
	arrangeNetwork();
	const reads = arrangeRuns([], [QUEUED]);
	arrangeCreateAnswering("502");
	await renderWithRouter({ initialLocation: PAGE });
	expect(await screen.findByText("Not run yet")).toBeInTheDocument();

	// Act
	await confirmRun();

	// Assert
	expect(
		await screen.findByRole("button", { name: "Running…" }),
	).toBeDisabled();
	expect(await pill()).toHaveTextContent("Queued");
	expect(reads.length).toBeGreaterThanOrEqual(2);
});

test("Save and run… saves the draft, then posts the run of the version the save returned", async () => {
	// Arrange
	arrangeNetwork();
	const log: string[] = [];
	const posted = arrangeCreate(log);
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/components\\:batch", () => {
			log.push("batch");
			return HttpResponse.json({
				version_id: "v-9",
				components: [],
				warnings: [],
				removed: [],
			});
		}),
	);
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 3600 },
			before: { p_nom: 3300 },
		},
	]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and run" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(log).toEqual(["batch", "run"]);
	expect(posted[0]?.idempotencyKey).toMatch(/.+/);
	expect(posted[0]?.ifMatch).toBe('"v-9"');
	expect(storedDraft()).toBeNull();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

const EDIT = {
	op: "update",
	type: "generators",
	name: "ES1-ccgt",
	patch: { p_nom: 3600 },
	before: { p_nom: 3300 },
} as const;

test("Save and run… with series in the draft saves one version and runs it", async () => {
	// Arrange
	arrangeNetwork();
	arrangeGenerators();
	const log: string[] = [];
	const posted = arrangeCreate(log);
	arrangeRuns([]);
	const batches = captureBatches(() => {
		log.push("batch");
		return undefined;
	});
	serveTypeSeries({ "ES1-ccgt": [1, 1, 1] }, LABELS, "v-8");
	const patches = capturePatches();
	storeDraft([EDIT]);
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-8",
		changes: {
			generators: {
				p_max_pu: { "ES1-ccgt": { 0: "0.5", 1: "0.5", 2: "0.5" } },
			},
		},
	});
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and run" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(log).toEqual(["batch", "run"]);
	expect(batches.map(({ form }) => form)).toEqual([true]);
	expect(patches).toEqual([]);
	expect(posted[0]?.ifMatch).toBe('"v-9"');
});

function arrangeGenerators() {
	server.use(
		http.get("*/frameworks/:framework/component-types/:type", () =>
			HttpResponse.json(
				componentTypeDescription("Generator", "generators", {
					fields: [field("p_nom", { display_name: "P Nom", default: 0 })],
				}),
			),
		),
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(
				componentPage([component("Generator", "ES1-ccgt", { p_nom: 3300 })], {
					versionId: "v-8",
				}),
			),
		),
	);
}

test.each([
	[
		"a stale save opens the rebase dialog",
		problemResponse(412, "precondition-failed", "The network has moved on."),
		/^Re-apply your changes on/,
	],
	[
		"a failed save shows the error",
		problemResponse(500, "internal", "The store is unavailable."),
		"The store is unavailable.",
	],
])("Save and run… posts no run when %s", async (_, answer, shown) => {
	// Arrange
	arrangeNetwork();
	arrangeGenerators();
	const log: string[] = [];
	arrangeCreate(log);
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/components\\:batch", () => {
			log.push("batch");
			return answer;
		}),
	);
	storeDraft([EDIT]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and run" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and run" }));

	// Assert
	expect(await screen.findByText(shown)).toBeInTheDocument();
	expect(log).toEqual(["batch"]);
	expect(storedDraft()).not.toBeNull();
});

// The first post meets a version saved since the dialog named its own; every later
// post is queued.
function arrangeStaleThenQueued() {
	const tags: (string | null)[] = [];
	server.use(
		http.post("*/projects/:project/networks/:name/runs", ({ request }) => {
			tags.push(request.headers.get("If-Match"));
			return tags.length === 1
				? problemResponse(
						412,
						"precondition-failed",
						"The network is now at another version.",
					)
				: HttpResponse.json(QUEUED, { status: 202 });
		}),
	);
	return tags;
}

test("a run whose version was overtaken says the network changed since the dialog opened, and runs the current version when asked", async () => {
	// Arrange
	const tags = arrangeStaleThenQueued();
	arrangeNetwork({ landed: () => tags.length > 0 });
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	const confirm = within(
		await screen.findByRole("alertdialog", { name: "Run iberia-base?" }),
	);

	// Act
	await userEvent.click(confirm.getByRole("button", { name: "Run" }));

	// Assert
	expect(await confirm.findByRole("alert")).toHaveTextContent(
		"iberia-base changed since this dialog was opened, so nothing was run.",
	);
	expect(screen.getByText("Not run yet")).toBeInTheDocument();
	await userEvent.click(
		confirm.getByRole("button", { name: "Run the current version" }),
	);
	expect(await pill()).toHaveTextContent("Queued");
	expect(tags).toEqual(['"v-8"', '"v-10"']);
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("Save and run… whose save was overtaken before the run says so, and runs the current version when asked", async () => {
	// Arrange
	const tags = arrangeStaleThenQueued();
	arrangeNetwork({ landed: () => tags.length > 0 });
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/components\\:batch", () =>
			HttpResponse.json({
				version_id: "v-9",
				components: [],
				warnings: [],
				removed: [],
			}),
		),
	);
	storeDraft([EDIT]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and run" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and run" }));

	// Assert
	const confirm = within(
		await screen.findByRole("alertdialog", { name: "Run iberia-base?" }),
	);
	expect(confirm.getByRole("alert")).toHaveTextContent(
		"iberia-base changed after your save, so nothing was run.",
	);
	expect(storedDraft()).toBeNull();
	await userEvent.click(
		confirm.getByRole("button", { name: "Run the current version" }),
	);
	expect(await pill()).toHaveTextContent("Queued");
	expect(tags).toEqual(['"v-9"', '"v-10"']);
});

test("a draft discarded from its dialogs does not reopen them when the next draft arrives", async () => {
	// Arrange
	arrangeNetwork();
	arrangeGenerators();
	arrangeRuns([]);
	storeDraft([EDIT], { baseVersion: "v-7" });
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard draft" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);
	expect(
		await screen.findByRole("button", { name: "Run…" }),
	).toBeInTheDocument();

	// Act
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-8",
			entries: [EDIT],
		}),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Save and run…" }),
	).toBeInTheDocument();
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a failed read of the latest run says the run status is unavailable", async () => {
	// Arrange
	arrangeNetwork();
	server.use(
		http.get("*/runs", () => problemResponse(500, "internal", "Boom.")),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("Run status unavailable")).toBeInTheDocument();
});

test("Save only saves the draft without running it", async () => {
	// Arrange
	arrangeNetwork();
	const log: string[] = [];
	arrangeCreate(log);
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/components\\:batch", () => {
			log.push("batch");
			return HttpResponse.json({
				version_id: "v-9",
				components: [],
				warnings: [],
				removed: [],
			});
		}),
	);
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 3600 },
			before: { p_nom: 3300 },
		},
	]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and run" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save only" }));

	// Assert
	expect(await screen.findByText("Saved v9.")).toBeInTheDocument();
	expect(log).toEqual(["batch"]);
});

test("while a run is in flight, Run is disabled", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([RUNNING]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Running…" }),
	).toBeDisabled();
	expect(
		screen.queryByRole("button", { name: "Run…" }),
	).not.toBeInTheDocument();
});

test("while a run is in flight, Cancel run… beside Running… asks first, cancels it, and one toast says so", async () => {
	// Arrange
	arrangeNetwork();
	const cancelled = run("r-1", { ...RUNNING, status: "cancelled" });
	const posted: string[] = [];
	server.use(
		http.get("*/runs", () =>
			HttpResponse.json(runPage([posted.length > 0 ? cancelled : RUNNING])),
		),
		http.post("*/runs/:id/cancel", ({ params }) => {
			posted.push(String(params.id));
			return HttpResponse.json(cancelled, { status: 202 });
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel run…" }),
	);
	await userEvent.click(
		within(
			await screen.findByRole("alertdialog", { name: "Cancel this run?" }),
		).getByRole("button", { name: "Cancel run" }),
	);

	// Assert
	expect(await screen.findByRole("button", { name: "Run…" })).toBeEnabled();
	expect(posted).toEqual(["r-1"]);
	expect(await screen.findByText("Run cancelled.")).toBeInTheDocument();
	expect(screen.getAllByText("Run cancelled.")).toHaveLength(1);
	expect(
		screen.queryByRole("button", { name: "Cancel run…" }),
	).not.toBeInTheDocument();
});

test("with no run in flight, the network offers no Cancel run…", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([SUCCEEDED]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByRole("button", { name: "Run…" })).toBeEnabled();
	expect(
		screen.queryByRole("button", { name: "Cancel run…" }),
	).not.toBeInTheDocument();
});

test("a run that finishes refreshes the network's version and toasts with a link to the run", async () => {
	// Arrange
	pollEveryTick();
	let landed = false;
	arrangeNetwork({ landed: () => landed });
	server.use(
		http.get("*/runs", () => {
			const reads = landed ? [SUCCEEDED] : [RUNNING];
			return HttpResponse.json(runPage(reads));
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	expect(await screen.findByText("Edit 4 generators")).toBeInTheDocument();
	expect(await pill()).toHaveTextContent("Running");

	// Act
	landed = true;
	await tick();

	// Assert
	expect(await screen.findByText("Results of run r-1")).toBeInTheDocument();
	expect(
		await screen.findByText("Run finished · objective 1,234,000,000."),
	).toBeInTheDocument();
	expect(screen.getAllByText(/^Run finished/)).toHaveLength(1);
	expect(screen.getByRole("button", { name: "Open run" })).toBeInTheDocument();
});

test("a run that finishes does not refetch the all-pages read of the network's runs", async () => {
	// Arrange
	const reads: string[] = [];
	server.use(
		http.get("*/runs", ({ request }) => {
			reads.push(new URL(request.url).searchParams.get("limit") ?? "");
			return HttpResponse.json(runPage([SUCCEEDED]));
		}),
	);
	const queryClient = new QueryClient();
	const project = "Iberia 2035";
	await queryClient.fetchQuery(networkRunsQueryOptions(project, "iberia-base"));
	await queryClient.fetchQuery(latestRunQueryOptions(project, "iberia-base"));
	await queryClient.fetchQuery(runHistoryQueryOptions(project, "iberia-base"));
	reads.length = 0;

	// Act
	await invalidateLanded(queryClient, project, "iberia-base");

	// Assert
	expect([...reads].sort()).toEqual(["1", "8"]);
});

describe("a landing toast for a method with no objective", () => {
	async function land(landing: Run) {
		pollEveryTick();
		let landed = false;
		arrangeNetwork({ landed: () => landed });
		const running = { ...RUNNING, method: landing.method };
		server.use(
			http.get("*/runs", () =>
				HttpResponse.json(runPage(landed ? [landing] : [running])),
			),
		);
		await renderWithRouter({ initialLocation: PAGE });
		expect(await pill()).toHaveTextContent("Running");
		landed = true;
		await tick();
	}

	test("a power flow that did not converge everywhere names its method and warns", async () => {
		// Arrange
		const landing: Run = {
			...SUCCEEDED,
			method: "pf",
			objective: null,
			warnings: [
				{
					type: "pf-not-converged",
					detail: "The power flow did not converge at 1 timestep: t2.",
				},
			],
		};

		// Act
		await land(landing);

		// Assert
		expect(
			await screen.findByText("Power flow finished · partly converged."),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Open run" }),
		).toBeInTheDocument();
	});

	test("a run that fixed capacities names its method", async () => {
		// Arrange
		const landing: Run = {
			...SUCCEEDED,
			method: "fix_optimal_capacities",
			objective: null,
		};

		// Act
		await land(landing);

		// Assert
		expect(
			await screen.findByText("Fix optimal capacities finished."),
		).toBeInTheDocument();
	});
});

test("a run that lands on the component type page refreshes its components and toasts", async () => {
	// Arrange
	pollEveryTick();
	let landed = false;
	arrangeNetwork({ landed: () => landed });
	arrangeGenerators();
	let componentReads = 0;
	server.use(
		http.get("*/runs", () =>
			HttpResponse.json(runPage(landed ? [SUCCEEDED] : [RUNNING])),
		),
		http.get("*/projects/:project/networks/:name/components/:type", () => {
			componentReads += 1;
			return HttpResponse.json(
				componentPage([component("Generator", "ES1-ccgt", { p_nom: 3300 })], {
					versionId: landed ? "v-10" : "v-8",
				}),
			);
		}),
	);
	await renderWithRouter({ initialLocation: `${PAGE}/components/generators` });
	expect(await pill()).toHaveTextContent("Running");
	await waitFor(() => expect(componentReads).toBeGreaterThan(0));
	const readsBefore = componentReads;

	// Act
	landed = true;
	await tick();

	// Assert
	expect(
		await screen.findByText("Run finished · objective 1,234,000,000."),
	).toBeInTheDocument();
	expect(screen.getAllByText(/^Run finished/)).toHaveLength(1);
	await waitFor(() => expect(componentReads).toBeGreaterThan(readsBefore));
});

function pNom() {
	return screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom"));
}

test("a second run that lands moves a Generator grid opened before it to the new run's sizes", async () => {
	// Arrange
	pollEveryTick();
	let landed = false;
	const first = network("Iberia 2035", "iberia-base", {
		version_id: "v-10",
		status: "succeeded",
		results_run_id: "r-1",
	});
	const second = network("Iberia 2035", "iberia-base", {
		version_id: "v-11",
		status: "succeeded",
		results_run_id: "r-2",
	});
	const running = run("r-2", {
		status: "running",
		started_at: "2026-10-07T09:00:00Z",
	});
	const done: Run = {
		...running,
		status: "succeeded",
		finished_at: "2026-10-07T09:03:00Z",
		output_version_id: "v-11",
	};
	arrangeNetwork();
	localStorage.setItem(
		"conductor.columns.PyPSA/generators",
		JSON.stringify(["p_nom", "p_nom_opt"]),
	);
	server.use(
		getGetNetworkMockHandler(() => (landed ? second : first)),
		http.get("*/frameworks/:framework/component-types/:type", () =>
			HttpResponse.json(
				componentTypeDescription("Generator", "generators", {
					fields: [
						field("p_nom", { display_name: "P Nom", default: 0 }),
						field("p_nom_opt", {
							display_name: "P Nom Opt",
							is_output: true,
							paired_input: "p_nom",
						}),
					],
				}),
			),
		),
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			async () => {
				if (landed) {
					await delay(500);
				}
				return HttpResponse.json(
					componentPage([component("Generator", "ES1-ccgt", { p_nom: 3300 })], {
						versionId: landed ? "v-11" : "v-10",
						outputs: {
							status: "succeeded",
							values: {
								"ES1-ccgt": { p_nom_opt: landed ? 32_583 : 25_023 },
							},
							series: {},
						},
					}),
				);
			},
		),
		http.get("*/runs", () =>
			HttpResponse.json(runPage([landed ? done : running])),
		),
		getGetRunMockHandler(() => (landed ? done : running)),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/components/generators`,
	});
	expect(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom_opt")),
	).toHaveTextContent("25,023");

	// Act
	const params = { project: "Iberia 2035", name: "iberia-base" };
	await act(() =>
		router.navigate({ to: "/projects/$project/networks/$name", params }),
	);
	await screen.findByRole("region", { name: "History" });
	landed = true;
	await tick();
	await screen.findByText(/^Run finished/);
	await tick(1_000);
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { ...params, type: "generators" },
		}),
	);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom_opt")),
	).toHaveTextContent("32,583");
});

test("a fix run that lands while its run page is open moves the network page, the Run dialog and the grid to the version it wrote", async () => {
	// Arrange
	pollEveryTick();
	let landed = false;
	const solved = network("Iberia 2035", "iberia-base", {
		version_id: "v-10",
		status: "succeeded",
		results_run_id: "r-1",
	});
	const fixed = network("Iberia 2035", "iberia-base", {
		version_id: "v-11",
		results_run_id: null,
	});
	const fixing = run("r-2", {
		status: "running",
		started_at: "2026-10-07T09:00:00Z",
		method: "fix_optimal_dispatch",
		network: {
			project: "Iberia 2035",
			name: "iberia-base",
			version_id: "v-10",
		},
	});
	const fix: Run = {
		...fixing,
		status: "succeeded",
		finished_at: "2026-10-07T09:03:00Z",
		output_version_id: "v-11",
	};
	// A read after the landing is slower than a click, so a page that serves its cached
	// read while it reads again shows the version before the run.
	const answer = async <T,>(before: T, after: T) => {
		if (!landed) {
			return before;
		}
		await delay(500);
		return after;
	};
	arrangeNetwork();
	arrangeGenerators();
	const posted = arrangeCreate();
	server.use(
		getGetNetworkMockHandler(() => answer(solved, fixed)),
		getListNetworkVersionsMockHandler(() => ({
			items: [
				...(landed
					? [
							version(11, "Fix optimal dispatch by run r-2", {
								version_id: "v-11",
							}),
						]
					: []),
				version(10, "Results of run r-1", { version_id: "v-10" }),
			],
		})),
		getListNetworkMethodsMockHandler(() =>
			networkMethods({}, pypsaMethods(), landed ? "v-11" : "v-10"),
		),
		http.get("*/runs", () =>
			HttpResponse.json(runPage([landed ? fix : fixing])),
		),
		getGetRunMockHandler(() => (landed ? fix : fixing)),
		http.get("*/projects/:project/networks/:name/components/:type", async () =>
			HttpResponse.json(
				await answer(
					componentPage([component("Generator", "ES1-ccgt", { p_nom: 3300 })], {
						versionId: "v-10",
					}),
					componentPage([component("Generator", "ES1-ccgt", { p_nom: 4400 })], {
						versionId: "v-11",
					}),
				),
			),
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/components/generators`,
	});
	expect(await pNom()).toHaveTextContent("3,300");
	await userEvent.click(await pill());
	expect(
		await screen.findByRole("heading", { name: /run of v\d+$/ }),
	).toBeInTheDocument();

	// Act
	landed = true;
	await tick(30_000);
	await userEvent.click(
		screen.getByRole("link", { name: "Iberia 2035 / iberia-base" }),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	const dialog = within(
		await screen.findByRole("alertdialog", { name: "Run iberia-base?" }),
	);

	// Assert
	expect(
		dialog.getByText(/^This runs v11 Fix optimal dispatch by run r-2/),
	).toBeInTheDocument();

	// Act
	await choose(dialog, "Method", "Power flow");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	await waitFor(() => expect(posted).toHaveLength(1));
	expect(posted[0]?.ifMatch).toBe('"v-11"');
	expect(
		screen.queryByText(/changed since this dialog was opened/),
	).not.toBeInTheDocument();

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: {
				project: "Iberia 2035",
				name: "iberia-base",
				type: "generators",
			},
		}),
	);

	// Assert
	expect(await pNom()).toHaveTextContent("4,400");
});

test("a started run joins the history, and its landing updates it", async () => {
	// Arrange
	pollEveryTick();
	const posted = arrangeCreate();
	let landed = false;
	arrangeNetwork({ landed: () => landed });
	server.use(
		http.get("*/runs", () =>
			HttpResponse.json(
				runPage(landed ? [SUCCEEDED] : posted.length > 0 ? [QUEUED] : []),
			),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const history = within(
		await screen.findByRole("region", { name: "History" }),
	);
	expect(await history.findByText("v9")).toBeInTheDocument();
	expect(history.queryByText(/^Run /)).not.toBeInTheDocument();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Run",
		}),
	);

	// Assert
	expect(await history.findByText("Run queued")).toBeInTheDocument();

	// Act
	landed = true;
	await tick();

	// Assert
	expect(await history.findByText("Run succeeded")).toBeInTheDocument();
});

test("a run that lands on its own page shows as finished on the network page it returns to, with no poll between", async () => {
	// Arrange
	pollEveryTick();
	const posted = arrangeCreate();
	let landed = false;
	arrangeNetwork({ landed: () => landed });
	server.use(
		http.get("*/runs", () =>
			HttpResponse.json(
				runPage(landed ? [SUCCEEDED] : posted.length > 0 ? [QUEUED] : []),
			),
		),
		getGetRunMockHandler(() => ({
			...(landed ? SUCCEEDED : QUEUED),
			network: {
				project: "Iberia 2035",
				name: "iberia-base",
				version_id: "v-8",
			},
		})),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Run",
		}),
	);
	const history = within(
		await screen.findByRole("region", { name: "History" }),
	);
	expect(await history.findByText("Run queued")).toBeInTheDocument();
	await userEvent.click(await pill());
	expect(
		await screen.findByRole("heading", { name: /run of v\d+$/ }),
	).toBeInTheDocument();

	// Act
	landed = true;
	await tick();
	await userEvent.click(
		screen.getByRole("link", { name: "Iberia 2035 / iberia-base" }),
	);

	// Assert
	expect(await pill()).toHaveTextContent(/^Succeeded/);
	expect(screen.queryByRole("button", { name: /^Cancel run/ })).toBeNull();
	const back = within(await screen.findByRole("region", { name: "History" }));
	expect(await back.findByText("Run succeeded")).toBeInTheDocument();
	expect(back.queryByText("Run queued")).not.toBeInTheDocument();
});

test("a run that fails toasts the reason in words", async () => {
	// Arrange
	pollEveryTick();
	arrangeNetwork();
	arrangeRuns([QUEUED], [FAILED]);
	await renderWithRouter({ initialLocation: PAGE });
	expect(await pill()).toHaveTextContent("Queued");

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText("Run failed · solver not provisioned."),
	).toBeInTheDocument();
});

test("a failed run's pill shows the reason, links to the run, and an already finished run toasts nothing", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([FAILED]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const link = await pill();
	expect(link).toHaveTextContent("Failed · solver not provisioned");
	expect(link).toHaveAttribute("href", "/runs/r-1");
	expect(screen.queryByText(/^Run failed ·/)).not.toBeInTheDocument();
});

test("a non-finite objective is named, not formatted", async () => {
	// Arrange
	arrangeNetwork({ landed: () => true });
	arrangeRuns([{ ...SUCCEEDED, objective: "-Infinity" }]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await pill()).toHaveTextContent("Succeeded · objective −∞");
});

test("the pill's link opens the run's page, under a Runs breadcrumb", async () => {
	// Arrange
	arrangeNetwork({ landed: () => true });
	arrangeRuns([SUCCEEDED]);
	server.use(getGetRunMockHandler(SUCCEEDED));
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(await pill());

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Run r-1" }),
	).toBeInTheDocument();
	const crumbs = within(screen.getByRole("navigation", { name: "breadcrumb" }));
	expect(crumbs.getByText("Runs")).toBeInTheDocument();
	expect(await crumbs.findByText("Run r-1")).toBeInTheDocument();
});

test("a missing run renders the not-found state naming it", async () => {
	// Arrange
	server.use(
		http.get("*/runs/:id", () =>
			problemResponse(404, "run-not-found", "no run 'ghost'"),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/runs/ghost" });

	// Assert
	expect(await screen.findByText("Run not found")).toBeInTheDocument();
	expect(
		screen.getByText("ghost", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});

test("a 404 that is not about the run shows the error, not that the run is missing", async () => {
	// Arrange
	server.use(
		http.get("*/runs/:id", () =>
			problemResponse(404, "not-found", "no route for this path"),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/runs/r-1" });

	// Assert
	expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
	expect(screen.getByText("no route for this path")).toBeInTheDocument();
	expect(screen.queryByText("Run not found")).not.toBeInTheDocument();
});

const SOLVED = { ...IBERIA, version_id: "v-10", status: "succeeded" as const };

const SOLVED_RUN = {
	...SUCCEEDED,
	network: {
		project: "Iberia 2035",
		name: "iberia-base",
		version_id: "v-8",
	},
};

test("a solved version runs again with options that differ from its run's", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	arrangeRuns([SOLVED_RUN]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	expect(await pill()).toHaveTextContent(/^Succeeded/);
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Algorithm", "ipm");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	await waitFor(() =>
		expect(sentParams(bodies)).toEqual([
			{ solve_params: { algorithm: "ipm" } },
		]),
	);
});

test("a solved version run again with its run's options is refused, saying why beside Run", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	arrangeRuns([{ ...SOLVED_RUN, solve_params: { solver: "highs" } }]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const dialog = await openRunDialog();
	await dialog.findByLabelText("Solver");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(
		await dialog.findByText(
			"Run r-1 already solved this version with these options.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();
	expect(bodies).toEqual([]);
});

test("a run of an earlier version with the same inputs counts as a run of this one", async () => {
	// Arrange
	const rerun = run("r-2", {
		status: "succeeded",
		network: {
			project: "Iberia 2035",
			name: "iberia-base",
			version_id: "v-10",
		},
		output_version_id: "v-12",
		solve_params: { algorithm: "ipm" },
	});
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler({
			...SOLVED,
			version_id: "v-12",
			results_run_id: "r-2",
		}),
	);
	arrangeRuns([rerun, SOLVED_RUN]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await dialog.findByText(
		"Run r-1 already solved this version with these options.",
	);

	// Act
	await choose(dialog, "Algorithm", "ipm");

	// Assert
	expect(
		await dialog.findByText(
			"Run r-2 already solved this version with these options.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();
});

const REPEATED = "Run r-1 already solved this version with these options.";

// Answers the full listing of runs with `early` until `isLate` says so, then `late`;
// the latest-run reads (limit 1) get no runs.
function arrangeRunsAfter(isLate: () => boolean, early: Run[], late: Run[]) {
	server.use(
		http.get("*/runs", ({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "1") {
				return HttpResponse.json(runPage([]));
			}
			return HttpResponse.json(runPage(isLate() ? late : early));
		}),
	);
}

test("Run is not enabled while the runs are still loading", async () => {
	// Arrange
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }),
		http.get("*/runs", async ({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "1") {
				return HttpResponse.json(runPage([]));
			}
			await delay("infinite");
			return HttpResponse.json(runPage([]));
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const dialog = await openRunDialog();
	await dialog.findByLabelText("Solver");

	// Assert
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();
});

test("a submit reads the runs again and is refused when a run the list lacked already solved these options", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	let late = false;
	arrangeRunsAfter(() => late, [], [SOLVED_RUN]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await dialog.findByLabelText("Solver");
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Run" })).toBeEnabled(),
	);

	late = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await dialog.findByText(REPEATED)).toBeVisible();
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();
	expect(bodies).toEqual([]);
});

test("Run the current version is refused when the current version already has a run with these options", async () => {
	// Arrange
	const tags = arrangeStaleThenQueued();
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler(() =>
			tags.length > 0
				? { ...SOLVED, results_run_id: "r-1" }
				: { ...IBERIA, results_run_id: null },
		),
	);
	arrangeRunsAfter(() => tags.length > 0, [], [SOLVED_RUN]);
	await renderWithRouter({ initialLocation: PAGE });
	const confirm = await openRunDialog();
	await confirm.findByLabelText("Solver");
	await waitFor(() =>
		expect(confirm.getByRole("button", { name: "Run" })).toBeEnabled(),
	);
	await userEvent.click(confirm.getByRole("button", { name: "Run" }));
	await userEvent.click(
		await confirm.findByRole("button", { name: "Run the current version" }),
	);

	// Assert
	expect(await confirm.findByText(REPEATED)).toBeVisible();
	expect(tags).toHaveLength(1);
});

test("the refusal is the description of the disabled Run button", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	arrangeRuns([{ ...SOLVED_RUN, solve_params: { solver: "highs" } }]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const dialog = await openRunDialog();

	// Assert
	await dialog.findByText(REPEATED);
	expect(
		dialog.getByRole("button", { name: "Run" }),
	).toHaveAccessibleDescription(REPEATED);
});

test.each(["failed", "cancelled"] as const)(
	"a %s run with the same options does not block another",
	async (status) => {
		// Arrange
		arrangeNetwork();
		server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
		arrangeRuns([{ ...SOLVED_RUN, status }]);
		const bodies: string[] = [];
		arrangeCreate([], bodies);
		await renderWithRouter({ initialLocation: PAGE });
		const dialog = await openRunDialog();
		await dialog.findByLabelText("Solver");
		await waitFor(() =>
			expect(dialog.getByRole("button", { name: "Run" })).toBeEnabled(),
		);

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Run" }));

		// Assert
		await waitFor(() => expect(bodies).toHaveLength(1));
	},
);

test("a runs read that fails at submit still posts the run", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	let failing = false;
	server.use(
		http.get("*/runs", ({ request }) =>
			failing && new URL(request.url).searchParams.get("limit") !== "1"
				? problemResponse(500, "internal", "The runs could not be read.")
				: HttpResponse.json(runPage([])),
		),
	);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await dialog.findByLabelText("Solver");
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Run" })).toBeEnabled(),
	);
	failing = true;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	await waitFor(() => expect(bodies).toHaveLength(1));
});

test("a repeat on a later page of the runs is found", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	const earlier = Array.from({ length: 200 }, (_, index) =>
		run(`r-${index + 100}`, { status: "failed" }),
	);
	server.use(
		http.get("*/runs", ({ request }) => {
			const url = new URL(request.url);
			if (url.searchParams.get("limit") === "1") {
				return HttpResponse.json(runPage([]));
			}
			return HttpResponse.json(
				url.searchParams.get("offset") === "0"
					? runPage(earlier, { total: 201 })
					: runPage([SOLVED_RUN], { total: 201 }),
			);
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const dialog = await openRunDialog();

	// Assert
	expect(await dialog.findByText(REPEATED)).toBeVisible();
});

test("unsaved changes to a solved version say it changed since the run, and offer Save and run", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler(SOLVED));
	arrangeRuns([SUCCEEDED]);
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 1 },
				before: { p_nom: 3300 },
			},
		],
		{ baseVersion: "v-10" },
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("link", { name: "Changed since the last run" }),
	).toHaveAttribute("href", "/runs/r-1");
	expect(
		await screen.findByRole("button", { name: "Save and run…" }),
	).toBeEnabled();
});

test("a version saved after a run says it changed since the run, and can run", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...IBERIA, version_id: "v-11" }));
	arrangeRuns([SUCCEEDED]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("link", { name: "Changed since the last run" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Run…" })).toBeEnabled();
});

test("a run left in flight on the network page keeps polling from the tree until it lands", async () => {
	// Arrange
	pollEveryTick();
	let landed = false;
	arrangeNetwork({ landed: () => landed });
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		http.get("*/runs", () =>
			HttpResponse.json(runPage(landed ? [SUCCEEDED] : [RUNNING])),
		),
	);
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	expect(await pill()).toHaveTextContent("Running");
	await act(() =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Iberia 2035" },
		}),
	);
	await screen.findByRole("heading", { level: 1, name: "Iberia 2035" });
	expect(
		tree().getByRole("img", { name: "Status: running" }),
	).toBeInTheDocument();

	// Act
	landed = true;
	await tick();

	// Assert
	await waitFor(() =>
		expect(
			tree().queryByRole("img", { name: "Status: running" }),
		).not.toBeInTheDocument(),
	);
});

function preview() {
	return screen.queryByRole("log", { name: "Latest solver output" });
}

function previewLines() {
	return Array.from(
		preview()?.querySelectorAll("li") ?? [],
		(line) => line.textContent,
	);
}

test("hovering over a running run's pill previews its last lines, and they follow the solver", async () => {
	// Arrange
	pollEveryTick();
	arrangeNetwork();
	arrangeRuns([RUNNING]);
	const log = new FakeLog().serve();
	log.numbered(1, 30);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.hover(await pill());
	await tick(1_000);

	// Assert
	await waitFor(() => expect(previewLines()).toHaveLength(20));
	expect(previewLines()[0]).toBe("line 11");
	expect(previewLines().at(-1)).toBe("line 30");
	expect(preview()).toHaveAttribute("aria-live", "off");
	log.numbered(31, 32);
	await tick(2_000);
	await waitFor(() => expect(previewLines().at(-1)).toBe("line 32"));
	expect(previewLines()[0]).toBe("line 13");
});

test("focusing a running run's pill opens the preview, and says when the solver has written nothing", async () => {
	// Arrange
	pollEveryTick();
	arrangeNetwork();
	arrangeRuns([QUEUED]);
	new FakeLog().serve();
	await renderWithRouter({ initialLocation: PAGE });
	const link = await pill();

	// Act
	await act(() => link.focus());
	await tick(1_000);

	// Assert
	await waitFor(() => expect(preview()).toBeInTheDocument());
	expect(preview()).toHaveTextContent("Waiting for the solver to start.");
	expect(link).toHaveFocus();
	expect(link).toHaveAccessibleName("Queued");
});

test("the preview reads the log only while it is open", async () => {
	// Arrange
	pollEveryTick();
	arrangeNetwork();
	arrangeRuns([RUNNING]);
	const log = new FakeLog().serve();
	log.numbered(1, 3);
	await renderWithRouter({ initialLocation: PAGE });
	const link = await pill();
	await tick(10_000);
	expect(log.reads).toHaveLength(0);

	// Act
	await userEvent.hover(link);
	await tick(1_000);
	await waitFor(() => expect(previewLines()).toHaveLength(3));
	await tick(4_000);
	const open = log.reads.length;
	await userEvent.unhover(link);
	await tick(1_000);
	await waitFor(() => expect(preview()).not.toBeInTheDocument());
	const closed = log.reads.length;
	await tick(10_000);

	// Assert
	expect(open).toBeGreaterThan(1);
	expect(log.reads).toHaveLength(closed);
});

test("a finished run's pill shows no preview", async () => {
	// Arrange
	pollEveryTick();
	arrangeNetwork({ landed: () => true });
	arrangeRuns([SUCCEEDED]);
	const log = new FakeLog().serve();
	await renderWithRouter({ initialLocation: PAGE });
	const link = await pill();

	// Act
	await userEvent.hover(link);
	await act(() => link.focus());
	await tick(2_000);

	// Assert
	expect(preview()).not.toBeInTheDocument();
	expect(log.reads).toHaveLength(0);
});

test("clicking a running run's pill opens the run", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([RUNNING]);
	server.use(getGetRunMockHandler(RUNNING));
	new FakeLog().serve();
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(await pill());

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Run r-1" }),
	).toBeInTheDocument();
});

async function openRunDialog() {
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	return within(await screen.findByRole("alertdialog"));
}

async function choose(
	dialog: ReturnType<typeof within>,
	label: string,
	option: string,
) {
	await userEvent.click(await dialog.findByLabelText(label));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

function sentParams(bodies: string[]) {
	return bodies.map((body) => (body === "" ? undefined : JSON.parse(body)));
}

test("Run… pre-fills the solver and method with the published defaults, and keeps the rest under a collapsed Advanced", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const dialog = await openRunDialog();

	// Assert
	expect(await dialog.findByLabelText("Solver")).toHaveTextContent("highs");
	expect(dialog.getByLabelText("Algorithm")).toHaveTextContent("Default");
	expect(dialog.queryByLabelText("Threads")).not.toBeInTheDocument();
	const advanced = dialog.getByRole("button", { name: "Advanced" });
	expect(advanced).toHaveAttribute("aria-expanded", "false");

	// Act
	await userEvent.click(advanced);

	// Assert
	expect(dialog.getByLabelText("Threads")).toHaveValue(null);
	expect(dialog.getByLabelText("Transmission losses")).toHaveValue(0);
	expect(
		dialog.getByRole("checkbox", { name: "Include objective constant" }),
	).not.toBeChecked();
	expect(dialog.getByLabelText("Crossover")).toHaveTextContent("Default");
	expect(
		dialog.queryByText("How many threads HiGHS may use."),
	).not.toBeInTheDocument();
});

test("an untouched Run dialog posts no solve_params, so the solve is today's", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await dialog.findByLabelText("Solver");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(sentParams(bodies)).toEqual([undefined]);
});

test("choosing HiGHS ipm and 4 threads posts exactly those", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Algorithm", "ipm");
	await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
	await userEvent.type(dialog.getByLabelText("Threads"), "4");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(sentParams(bodies)).toEqual([
		{ solve_params: { algorithm: "ipm", threads: 4 } },
	]);
});

test("a raw solver option row and a framework flag are posted, and a value put back to its default is not", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Advanced" }),
	);

	// Act
	await userEvent.click(
		dialog.getByRole("checkbox", { name: "Assign all duals" }),
	);
	const losses = dialog.getByLabelText("Transmission losses");
	await userEvent.clear(losses);
	await userEvent.type(losses, "2");
	await userEvent.clear(losses);
	await userEvent.type(losses, "0");
	await userEvent.click(dialog.getByRole("button", { name: "Add option" }));
	await userEvent.type(dialog.getByLabelText("Option name 1"), "presolve");
	await userEvent.type(dialog.getByLabelText("Option value 1"), "off");
	await userEvent.click(dialog.getByRole("button", { name: "Add option" }));
	await userEvent.type(dialog.getByLabelText("Option name 2"), "random_seed");
	await userEvent.type(dialog.getByLabelText("Option value 2"), "7");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(sentParams(bodies)).toEqual([
		{
			solve_params: {
				solver_options: { presolve: "off", random_seed: 7 },
				assign_all_duals: false,
			},
		},
	]);
});

test("a raw solver option's name offers the keys the framework accepts", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Advanced" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Add option" }));

	// Assert
	const name = dialog.getByLabelText("Option name 1");
	const offered = document.getElementById(name.getAttribute("list") ?? "");
	expect(
		[...(offered?.querySelectorAll("option") ?? [])].map(
			(option) => option.value,
		),
	).toEqual(["presolve", "random_seed"]);
});

test("a solve option's help button shows its description, which the dialog asks the server for", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const methods = pypsaMethods();
	server.use(
		http.get("*/frameworks/:framework/methods", ({ request }) => {
			const asked = new URL(request.url).searchParams.get("descriptions");
			return HttpResponse.json(
				asked === "true"
					? methods
					: {
							items: methods.items.map((method) => ({
								...method,
								description: undefined,
								options: method.options.map((option) => ({
									...option,
									description: undefined,
								})),
							})),
						},
			);
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	const help = await dialog.findByRole("button", { name: "About Solver" });
	expect(
		dialog.queryByText(
			"HiGHS comes with Conductor. Another solver is offered only when it is installed and licensed.",
		),
	).not.toBeInTheDocument();

	// Act
	await userEvent.click(help);

	// Assert
	expect(help).toHaveAttribute("aria-expanded", "true");
	expect(
		await screen.findByRole("dialog", { name: "Solver" }),
	).toHaveTextContent(
		"HiGHS comes with Conductor. Another solver is offered only when it is installed and licensed.",
	);
});

test("HiGHS-only options are unavailable for another solver, and are not posted for it", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	server.use(
		getListFrameworkMethodsMockHandler(pypsaMethods(["highs", "glpk"])),
	);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await choose(dialog, "Algorithm", "ipm");
	await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));
	await userEvent.type(dialog.getByLabelText("Threads"), "4");

	// Act
	await choose(dialog, "Solver", "glpk");

	// Assert
	expect(dialog.getByLabelText("Algorithm")).toBeDisabled();
	expect(dialog.getByLabelText("Threads")).toBeDisabled();
	expect(dialog.getByRole("button", { name: "Add option" })).toBeDisabled();
	expect(
		dialog.getAllByText("Applies only when the solver is highs."),
	).toHaveLength(6);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(sentParams(bodies)).toEqual([{ solve_params: { solver: "glpk" } }]);
});

test("a solve option the server refuses is shown on its field, and the dialog stays open to fix it", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	const keys: (string | null)[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks/:name/runs",
			async ({ request }) => {
				bodies.push(await request.text());
				keys.push(request.headers.get("Idempotency-Key"));
				if (bodies.length > 1) {
					return HttpResponse.json(QUEUED, { status: 202 });
				}
				return HttpResponse.json(
					{
						type: "/problems/invalid-solve-params",
						title: "Invalid solve params",
						status: 422,
						detail: "the solve params hold 1 problem(s)",
						errors: [
							{
								location: "body.solve_params.threads",
								message: "at most 64 threads",
							},
						],
					},
					{
						status: 422,
						headers: { "Content-Type": "application/problem+json" },
					},
				);
			},
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Advanced" }),
	);
	await userEvent.type(dialog.getByLabelText("Threads"), "999");
	await userEvent.click(dialog.getByRole("button", { name: "Advanced" }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await dialog.findByText("at most 64 threads")).toBeInTheDocument();
	expect(dialog.getByLabelText("Threads")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(screen.getByText("Not run yet")).toBeInTheDocument();

	// Act
	const threads = dialog.getByLabelText("Threads");
	await userEvent.clear(threads);
	await userEvent.type(threads, "8");

	// Assert
	expect(dialog.queryByText("at most 64 threads")).not.toBeInTheDocument();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(sentParams(bodies)).toEqual([
		{ solve_params: { threads: 999 } },
		{ solve_params: { threads: 8 } },
	]);
	expect(keys[1]).toMatch(/.+/);
	expect(keys[1]).not.toBe(keys[0]);
});

test("a checkbox option the server refuses carries the refusal as its own description", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/runs", () =>
			HttpResponse.json(
				{
					type: "/problems/invalid-solve-params",
					title: "Invalid solve params",
					status: 422,
					detail: "the solve params hold 1 problem(s)",
					errors: [
						{
							location: "body.solve_params.assign_all_duals",
							message: "not with this solver",
						},
					],
				},
				{
					status: 422,
					headers: { "Content-Type": "application/problem+json" },
				},
			),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Advanced" }),
	);
	await userEvent.click(
		dialog.getByRole("checkbox", { name: "Assign all duals" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	const checkbox = await dialog.findByRole("checkbox", {
		name: "Assign all duals",
		description: "not with this solver",
	});
	expect(checkbox).toHaveAttribute("aria-invalid", "true");
});

test("raw solver options the server refuses carry the refusal on each row's inputs", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/runs", () =>
			HttpResponse.json(
				{
					type: "/problems/invalid-solve-params",
					title: "Invalid solve params",
					status: 422,
					detail: "the solve params hold 1 problem(s)",
					errors: [
						{
							location: "body.solve_params.solver_options",
							message: "presolve takes on or off",
						},
					],
				},
				{
					status: 422,
					headers: { "Content-Type": "application/problem+json" },
				},
			),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Advanced" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Add option" }));
	await userEvent.type(dialog.getByLabelText("Option name 1"), "presolve");
	await userEvent.type(dialog.getByLabelText("Option value 1"), "maybe");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	await dialog.findByText("presolve takes on or off");
	for (const name of ["Option name 1", "Option value 1"]) {
		const input = dialog.getByLabelText(name);
		expect(input).toHaveAccessibleDescription("presolve takes on or off");
		expect(input).toHaveAttribute("aria-invalid", "true");
	}
});

test("a threads count below its minimum is refused before posting", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Advanced" }),
	);

	// Act
	await userEvent.type(dialog.getByLabelText("Threads"), "0");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await dialog.findByText("At least 1.")).toBeInTheDocument();
	expect(bodies).toEqual([]);
});

test("Save and run… posts the run with the options chosen in its dialog", async () => {
	// Arrange
	arrangeNetwork();
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/components\\:batch", () =>
			HttpResponse.json({
				version_id: "v-9",
				components: [],
				warnings: [],
				removed: [],
			}),
		),
	);
	storeDraft([EDIT]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and run" }),
	);

	// Act
	await choose(dialog, "Algorithm", "hipo");
	await userEvent.click(dialog.getByRole("button", { name: "Save and run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(sentParams(bodies)).toEqual([{ solve_params: { algorithm: "hipo" } }]);
});

test("a retry after a post with no answer sends a new key when the options changed", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	const keys: (string | null)[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks/:name/runs",
			async ({ request }) => {
				bodies.push(await request.text());
				keys.push(request.headers.get("Idempotency-Key"));
				if (bodies.length === 1) {
					return new HttpResponse(null, { status: 502 });
				}
				return HttpResponse.json(QUEUED, { status: 202 });
			},
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await userEvent.click(
		await dialog.findByRole("button", { name: "Advanced" }),
	);
	await userEvent.type(dialog.getByLabelText("Threads"), "4");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

	// Act
	await confirmRun();

	// Assert
	expect(sentParams(bodies)).toEqual([
		{ solve_params: { threads: 4 } },
		undefined,
	]);
	expect(keys[1]).toMatch(/.+/);
	expect(keys[1]).not.toBe(keys[0]);
});

test("Save and run… toasts every solve option the server refuses", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/components\\:batch", () =>
			HttpResponse.json({
				version_id: "v-9",
				components: [],
				warnings: [],
				removed: [],
			}),
		),
		http.post("*/projects/:project/networks/:name/runs", () =>
			HttpResponse.json(
				{
					type: "/problems/invalid-solve-params",
					title: "Invalid solve params",
					status: 422,
					detail: "the solve params hold 2 problem(s)",
					errors: [
						{
							location: "body.solve_params.threads",
							message: "at most 64 threads",
						},
						{
							location: "body.solve_params.algorithm",
							message: "not an algorithm of this solver",
						},
					],
				},
				{
					status: 422,
					headers: { "Content-Type": "application/problem+json" },
				},
			),
		),
	);
	storeDraft([EDIT]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save and run…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save and run" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save and run" }));

	// Assert
	expect(
		await screen.findByText(
			"Threads: at most 64 threads; Algorithm: not an algorithm of this solver",
		),
	).toBeInTheDocument();
});

test("a double click on Run sends run_started once, with the framework", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeNetwork();
	arrangeCreate();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	const confirm = within(await screen.findByRole("alertdialog"));

	// Act
	await userEvent.dblClick(confirm.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("run_started", { framework: "pypsa" });
});

test("a run the server refuses sends no run_started", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeNetwork();
	arrangeRuns([]);
	server.use(
		http.post("*/projects/:project/networks/:name/runs", () =>
			problemResponse(422, "network-not-runnable", "The network has no buses."),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));

	// Act
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Run",
		}),
	);

	// Assert
	await screen.findByText("The network has no buses.");
	expect(track).not.toHaveBeenCalled();
});

test("a run started from the network page and never opened sends run_ended once, when the page's poll sees it finish", async () => {
	// Arrange
	pollEveryTick();
	const track = startUserpilot();
	const posted = arrangeCreate();
	arrangeNetwork({ landed: () => posted.length > 0 });
	arrangeRuns([], [RUNNING], [SUCCEEDED]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(await screen.findByRole("button", { name: "Run…" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Run",
		}),
	);
	expect(await pill()).toHaveTextContent("Queued");
	expect(track).not.toHaveBeenCalledWith("run_ended", expect.anything());

	// Act
	await tick();
	await tick();

	// Assert
	expect(await pill()).toHaveTextContent("Succeeded");
	await tick(20_000);
	expect(track.mock.calls.filter(([event]) => event === "run_ended")).toEqual([
		["run_ended", { outcome: "succeeded" }],
	]);
});

test("Run… puts Method on top at the default method, with that method's options, and HiGHS's method reads Algorithm", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const dialog = await openRunDialog();

	// Assert
	const method = await dialog.findByLabelText("Method");
	expect(method).toHaveTextContent("Optimize");
	expect(
		method.compareDocumentPosition(dialog.getByLabelText("Solver")) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(dialog.getByLabelText("Algorithm")).toHaveTextContent("Default");
	expect(dialog.queryByLabelText("X tol")).not.toBeInTheDocument();
});

test("an option shows the label the server gave it, and its name where it gave none", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Method", "Power flow");

	// Assert
	expect(await dialog.findByLabelText("Tolerance")).toBeVisible();
	expect(dialog.queryByLabelText("X tol")).not.toBeInTheDocument();
	expect(dialog.getByRole("checkbox", { name: "Use seed" })).toBeVisible();
});

test("Method's help button shows the chosen method's description", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	const help = await dialog.findByRole("button", { name: "About Method" });
	expect(help).toHaveAttribute("aria-expanded", "false");

	// Act
	await userEvent.click(help);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Method" }),
	).toHaveTextContent(
		"Finds the dispatch, and the capacities marked extendable, that meet demand at the least total cost.",
	);

	// Act
	await userEvent.keyboard("{Escape}");
	await choose(dialog, "Method", "Power flow");
	await userEvent.click(
		await dialog.findByRole("button", { name: "About Method" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Method" }),
	).toHaveTextContent(
		"Finds the voltages and the flows that the set-points give, by a full AC power flow at each timestep.",
	);
});

test("choosing Power flow shows its options in place of optimize's, and posts the method with them", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Method", "Power flow");

	// Assert
	expect(dialog.queryByLabelText("Solver")).not.toBeInTheDocument();
	expect(dialog.queryByLabelText("Algorithm")).not.toBeInTheDocument();
	expect(dialog.getByLabelText("Slack weights")).toBeDisabled();

	// Act
	await userEvent.click(
		dialog.getByRole("checkbox", { name: "Distribute slack" }),
	);
	await choose(dialog, "Slack weights", "p_nom");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await pill()).toHaveTextContent("Queued");
	expect(sentParams(bodies)).toEqual([
		{
			method: "pf",
			solve_params: { distribute_slack: true, slack_weights: "p_nom" },
		},
	]);
});

test("a method the version cannot run is refused on the Method control with its reason, and Run is disabled", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Method", "Fix optimal dispatch");

	// Assert
	expect(await dialog.findByLabelText("Method")).toHaveAccessibleDescription(
		"This version holds no results. Run a method that writes results first.",
	);
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();

	// Act
	await choose(dialog, "Method", "Optimize");

	// Assert
	expect(dialog.getByLabelText("Method")).not.toHaveAccessibleDescription();
	expect(dialog.getByRole("button", { name: "Run" })).toBeEnabled();
	expect(bodies).toEqual([]);
});

test("a fix method on a solved version posts the method, with no solve_params", async () => {
	// Arrange
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }),
		getListNetworkMethodsMockHandler(
			networkMethods({}, pypsaMethods(), "v-10"),
		),
	);
	arrangeRuns([SOLVED_RUN]);
	const bodies: string[] = [];
	arrangeCreate([], bodies);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Method", "Fix optimal capacities");
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	await waitFor(() =>
		expect(sentParams(bodies)).toEqual([{ method: "fix_optimal_capacities" }]),
	);
});

test("a method the server refuses on Run is shown on the Method control, and the dialog stays open", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRuns([]);
	server.use(
		getListNetworkMethodsMockHandler(networkMethods()),
		http.post("*/projects/:project/networks/:name/runs", () =>
			problemResponse(
				409,
				"method-not-applicable",
				"This version holds no results. Run a method that writes results first.",
			),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await choose(dialog, "Method", "Fix optimal capacities");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Run" }));

	// Assert
	expect(await dialog.findByLabelText("Method")).toHaveAccessibleDescription(
		"This version holds no results. Run a method that writes results first.",
	);
	expect(screen.getByRole("alertdialog")).toBeInTheDocument();
});

test("a repeat of the same method and options is refused, while another method on the version is not", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	const pf = run("r-2", {
		status: "succeeded",
		method: "pf",
		network: { project: "Iberia 2035", name: "iberia-base", version_id: "v-8" },
		output_version_id: "v-11",
		solve_params: { x_tol: 0.001 },
	});
	arrangeRuns([pf, SOLVED_RUN]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await dialog.findByText(REPEATED);

	// Act
	await choose(dialog, "Method", "Power flow");

	// Assert
	await waitFor(() => expect(dialog.queryByText(REPEATED)).toBeNull());
	expect(dialog.getByRole("button", { name: "Run" })).toBeEnabled();

	// Act
	await userEvent.clear(dialog.getByLabelText("Tolerance"));
	await userEvent.type(dialog.getByLabelText("Tolerance"), "0.001");

	// Assert
	expect(
		await dialog.findByText(
			"Run r-2 already solved this version with these options.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();
});

function inChain(
	id: string,
	input: string,
	output: string,
	method?: string,
): Run {
	return run(id, {
		status: "succeeded",
		...(method === undefined ? {} : { method }),
		network: {
			project: "Iberia 2035",
			name: "iberia-base",
			version_id: input,
		},
		output_version_id: output,
	});
}

test("a fix run on the same inputs but other results is not a repeat", async () => {
	// Arrange
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler({
			...IBERIA,
			version_id: "v-5",
			status: "succeeded",
			results_run_id: "r-3",
		}),
		getListNetworkMethodsMockHandler(networkMethods({}, pypsaMethods(), "v-5")),
	);
	arrangeRuns([
		inChain("r-3", "v-2", "v-5"),
		inChain("r-2", "v-2", "v-3", "fix_optimal_capacities"),
		inChain("r-1", "v-1", "v-2"),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Method", "Fix optimal capacities");

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Run" })).toBeEnabled(),
	);
	expect(dialog.queryByText(/already solved this version/)).toBeNull();
});

test("a fix run on the same results is a repeat", async () => {
	// Arrange
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler({
			...IBERIA,
			version_id: "v-2",
			status: "succeeded",
			results_run_id: "r-1",
		}),
		getListNetworkMethodsMockHandler(networkMethods({}, pypsaMethods(), "v-2")),
	);
	arrangeRuns([
		inChain("r-2", "v-2", "v-3", "fix_optimal_capacities"),
		inChain("r-1", "v-1", "v-2"),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();

	// Act
	await choose(dialog, "Method", "Fix optimal capacities");

	// Assert
	expect(
		await dialog.findByText(
			"Run r-2 already solved this version with these options.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();
});

test("the runs back along a version's chain stop at the version a fix method wrote", async () => {
	// Arrange
	const optimized = run("r-1", {
		status: "succeeded",
		network: {
			project: "Iberia 2035",
			name: "iberia-base",
			version_id: "v-10",
		},
		output_version_id: "v-11",
	});
	const fixed = run("r-2", {
		status: "succeeded",
		method: "fix_optimal_capacities",
		network: {
			project: "Iberia 2035",
			name: "iberia-base",
			version_id: "v-11",
		},
		output_version_id: "v-12",
	});
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler({
			...IBERIA,
			version_id: "v-12",
			results_run_id: null,
		}),
	);
	arrangeRuns([fixed, optimized]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const dialog = await openRunDialog();
	await dialog.findByLabelText("Solver");

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Run" })).toBeEnabled(),
	);
	expect(dialog.queryByText(/already solved this version/)).toBeNull();
});

test("a run stored with HiGHS's algorithm counts as a repeat of the same Algorithm", async () => {
	// Arrange
	arrangeNetwork();
	server.use(getGetNetworkMockHandler({ ...SOLVED, results_run_id: "r-1" }));
	arrangeRuns([{ ...SOLVED_RUN, solve_params: { algorithm: "ipm" } }]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	await dialog.findByLabelText("Algorithm");
	expect(dialog.queryByText(REPEATED)).toBeNull();

	// Act
	await choose(dialog, "Algorithm", "ipm");

	// Assert
	expect(await dialog.findByText(REPEATED)).toBeVisible();
});

test("a Calliope network offers its own methods, and Operate its window and horizon", async () => {
	// Arrange
	const calliope = {
		items: [
			{
				name: "plan",
				label: "Plan",
				description: "Plans.",
				preconditions: [],
				writes: "results" as const,
				has_objective: true,
				options: [],
			},
			{
				name: "fix_optimal_capacities",
				label: "Fix optimal capacities",
				description: "Fixes.",
				preconditions: ["has_results" as const],
				writes: "inputs" as const,
				has_objective: false,
				options: [],
			},
			{
				name: "operate",
				label: "Operate",
				description: "Operates.",
				preconditions: [
					"fixed_capacities" as const,
					"no_cyclic_storage" as const,
				],
				writes: "results" as const,
				has_objective: true,
				options: [
					{
						name: "window",
						value_type: "string" as const,
						group: { slug: "calliope" as const, label: "Calliope" },
						default: "24h",
						allowed_values: null,
						minimum: null,
						applies_when: [],
					},
					{
						name: "horizon",
						value_type: "string" as const,
						group: { slug: "calliope" as const, label: "Calliope" },
						default: "48h",
						allowed_values: null,
						minimum: null,
						applies_when: [],
					},
				],
			},
		],
	};
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler({ ...IBERIA, framework: "Calliope" }),
		getListFrameworkMethodsMockHandler(calliope),
		getListNetworkMethodsMockHandler(
			networkMethods({ operate: "fixed_capacities" }, calliope),
		),
	);
	arrangeRuns([]);
	await renderWithRouter({ initialLocation: PAGE });
	const dialog = await openRunDialog();
	expect(await dialog.findByLabelText("Method")).toHaveTextContent("Plan");

	// Act
	await choose(dialog, "Method", "Operate");

	// Assert
	expect(dialog.getByLabelText("Window")).toHaveValue("24h");
	expect(dialog.getByLabelText("Horizon")).toHaveValue("48h");
	expect(dialog.getByLabelText("Method")).toHaveAccessibleDescription(
		"This version leaves some capacities free. Fix its capacities first.",
	);
	expect(dialog.getByRole("button", { name: "Run" })).toBeDisabled();
});
