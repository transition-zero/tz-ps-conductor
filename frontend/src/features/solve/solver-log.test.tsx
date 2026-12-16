import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	Run,
	RunLogAttempt,
	RunLogLine,
	RunLogPage,
	RunMethod,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SETTLE_MS } from "@/features/product-tips/track-settled";
import { captureDownloads } from "@/test/download";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const SOLVE = "/projects/gb/networks/zonal/solve";
const STARTED = "2026-11-25T10:00:00Z";

const OPTIMISE = {
	name: "optimize",
	label: "Optimise",
	description: "Optimise the network.",
	preconditions: [],
	writes: "results",
	has_objective: true,
	is_offered: true,
	options: [],
} as RunMethod;

let shown: Run;

function run(status: Run["status"], extra: Partial<Run> = {}): Run {
	return getGetRunResponseMock({
		id: "r1",
		status,
		method: "optimize",
		solve_params: {},
		output_version_id: null,
		started_at: status === "queued" ? null : STARTED,
		...extra,
		network: { project: "gb", name: "zonal", version_id: "id5" },
	}) as Run;
}

class FakeLog {
	lines: RunLogLine[] = [];
	attempt: RunLogAttempt | null = null;
	ended = false;
	failing: number | undefined;
	held: Promise<void> | undefined;
	onRead: ((params: URLSearchParams) => void) | undefined;
	reads: URLSearchParams[] = [];
	private seq = 0;

	write(texts: string[], { source = "solver" as RunLogLine["source"] } = {}) {
		this.attempt ??= { job_id: "j1", attempt: 1, restart: 0 };
		for (const text of texts) {
			this.seq += 1;
			this.lines.push({
				seq: this.seq,
				at: new Date(Date.parse(STARTED) + this.seq * 100).toISOString(),
				source,
				text,
			});
		}
	}

	numbered(from: number, to: number) {
		this.write(
			Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`),
		);
	}

	newAttempt(attempt: RunLogAttempt) {
		this.attempt = attempt;
		this.lines = [];
	}

	page(params: URLSearchParams): RunLogPage {
		const limit = Number(params.get("limit") ?? 1000);
		const after = params.get("after");
		const lines =
			after === null
				? this.lines.slice(-limit)
				: this.lines.filter((line) => line.seq > Number(after)).slice(0, limit);
		const last = lines.at(-1)?.seq;
		const reached = last ?? (after === null ? undefined : Number(after));
		return {
			lines,
			next_after: last ?? (after === null ? null : Number(after)),
			complete:
				this.ended &&
				(this.lines.length === 0 || reached === this.lines.at(-1)?.seq),
			attempt: this.attempt,
		};
	}

	serve() {
		server.use(
			// The generated handler answers only a page, so this one counts and holds
			// every read and answers the error status, and otherwise falls through.
			http.get("*/runs/:id/log", async ({ request }) => {
				const params = new URL(request.url).searchParams;
				this.reads.push(params);
				await this.held;
				this.onRead?.(params);
				if (this.failing === undefined) return;
				return HttpResponse.json(
					{ type: "about:blank", title: "Refused", status: this.failing },
					{ status: this.failing },
				);
			}),
			getGetRunLogMockHandler(({ request }) =>
				this.page(new URL(request.url).searchParams),
			),
		);
		return this;
	}
}

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	shown = run("succeeded");
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				framework: "PyPSA",
				version_id: "id5",
				results_run_id: null,
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: 5,
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetCapabilitiesMockHandler(),
		getListRunsMockHandler(() => ({
			items: [shown],
			total: 1,
			limit: 1,
			offset: 0,
		})),
		getListFrameworkMethodsMockHandler({ items: [OPTIMISE] }),
		getListNetworkMethodsMockHandler({
			version_id: "id5",
			items: [
				{
					name: "optimize",
					is_available: true,
					reason: null,
					warnings: [],
					detail: "This method can run on this version.",
				},
			],
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function openPage() {
	const rendered = await renderWithRouter({ initialLocation: SOLVE });
	await screen.findByRole("region", { name: "Run" });
	return rendered;
}

const viewport = () =>
	log().closest("[data-slot=scroll-area-viewport]") as HTMLElement;

const card = () => within(screen.getByRole("region", { name: "Run" }));

const log = () => screen.getByRole("log", { name: "Solver log" });

function shownLines() {
	// A role query over 2,000 lines is slow enough to time out under load.
	return Array.from(
		log().querySelectorAll("li"),
		(line) => line.lastElementChild?.textContent,
	);
}

async function tick(ms: number) {
	await act(async () => vi.advanceTimersByTimeAsync(ms));
}

test("a live log polls every 2 s from its cursor until it is complete, under Streaming", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.write(["Running HiGHS 1.8.0", "Presolving model"]);
	await openPage();
	await waitFor(() =>
		expect(shownLines()).toEqual(["Running HiGHS 1.8.0", "Presolving model"]),
	);
	expect(card().getByText("Streaming")).toBeVisible();

	// Act
	fake.write(["Solving the presolved LP"]);
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	shown = run("succeeded");
	fake.write(["Model status        : Optimal"]);
	fake.ended = true;
	await tick(5_000);
	await waitFor(() => expect(shownLines()).toHaveLength(4));
	const reads = fake.reads.length;
	await tick(20_000);

	// Assert
	expect(fake.reads).toHaveLength(reads);
	expect(fake.reads.slice(0, 3).map((read) => read.get("after"))).toEqual([
		null,
		"2",
		"3",
	]);
	await waitFor(() => expect(card().queryByText("Streaming")).toBeNull());
});

test("each line shows the seconds since the run started", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.write(["Running HiGHS 1.8.0"]);
	fake.ended = true;

	// Act
	await openPage();

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(1));
	expect(log().querySelector("li")?.firstElementChild).toHaveTextContent(
		"0.10s",
	);
});

test("a new attempt replaces the lines of the one before, under a restart marker", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.write(["first try"]);
	await openPage();
	await waitFor(() => expect(shownLines()).toEqual(["first try"]));
	expect(
		card().queryByText(/Run restarted on a new worker/),
	).not.toBeInTheDocument();

	// Act
	fake.newAttempt({ job_id: "j1", attempt: 2, restart: 0 });
	fake.write(["second try"]);
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines()).toEqual(["second try"]));
	expect(
		card().getByText("Run restarted on a new worker (attempt 2)"),
	).toBeVisible();
});

test("a long log shows its last 2,000 lines as more arrive, and says earlier ones are hidden", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 2_500);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(2_000));
	expect(shownLines()[0]).toBe("line 501");

	// Act
	fake.numbered(2_501, 2_510);
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines().at(-1)).toBe("line 2510"));
	expect(shownLines()).toHaveLength(2_000);
	expect(shownLines()[0]).toBe("line 511");
	expect(
		card().getByText(
			"Earlier lines are hidden. Download the log to read all of it.",
		),
	).toBeVisible();
});

test("a short log says nothing about hidden lines", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.numbered(1, 3);
	fake.ended = true;

	// Act
	await openPage();

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	expect(card().queryByText(/Earlier lines are hidden/)).toBeNull();
});

test("the level filter keeps the lines of that level, read from each line's text", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.write([
		"INFO:linopy.model:Creating model",
		"WARNING: Coefficient ranges are large",
		"WARN some bounds are tight",
		"ERROR:pypsa.optimization:Infeasible",
		"An ERROR inside a line is not one",
	]);
	fake.ended = true;
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(5));

	// Act
	await userEvent.click(card().getByRole("button", { name: "Error" }));

	// Assert
	expect(shownLines()).toEqual(["ERROR:pypsa.optimization:Infeasible"]);
	await userEvent.click(card().getByRole("button", { name: "Warn" }));
	expect(shownLines()).toEqual([
		"WARNING: Coefficient ranges are large",
		"WARN some bounds are tight",
	]);
	await userEvent.click(card().getByRole("button", { name: "Info" }));
	expect(shownLines()).toEqual([
		"INFO:linopy.model:Creating model",
		"An ERROR inside a line is not one",
	]);
});

test("search narrows the lines, says when none match, and its clear button shows them all again", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.write(["Writing objective.", "Presolving model", "Optimal objective"]);
	fake.ended = true;
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	const search = card().getByRole("searchbox", { name: "Search log" });

	// Act
	await userEvent.type(search, "OBJECTIVE");

	// Assert
	expect(shownLines()).toEqual(["Writing objective.", "Optimal objective"]);
	await userEvent.type(search, " nowhere");
	expect(shownLines()).toEqual([]);
	expect(card().getByText("No lines match")).toBeVisible();
	await userEvent.click(card().getByRole("button", { name: "Clear search" }));
	expect(search).toHaveValue("");
	expect(shownLines()).toHaveLength(3);
});

test("the log follows new lines until scrolled up, and Jump to latest returns to them", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 3);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	const box = viewport();
	let height = 300;
	Object.defineProperty(box, "clientHeight", { value: 100 });
	Object.defineProperty(box, "scrollHeight", { get: () => height });
	fake.numbered(4, 6);
	height = 600;
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(6));
	expect(box.scrollTop).toBe(600);

	// Act
	box.scrollTop = 200;
	fireEvent.scroll(box);
	fake.numbered(7, 9);
	height = 900;
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(9));

	// Assert
	expect(box.scrollTop).toBe(200);
	await userEvent.click(card().getByRole("button", { name: "Jump to latest" }));
	expect(box.scrollTop).toBe(900);
	expect(card().queryByRole("button", { name: "Jump to latest" })).toBeNull();
});

test("a finished run's log opens at its first line", async () => {
	// Arrange
	vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
	const fake = new FakeLog().serve();
	fake.numbered(1, 30);
	fake.ended = true;

	// Act
	await openPage();

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(30));
	expect(viewport().scrollTop).toBe(0);
});

test("a log of exactly 2,000 lines says nothing about hidden lines", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.numbered(1, 2_000);
	fake.ended = true;

	// Act
	await openPage();

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(2_000));
	expect(shownLines()[0]).toBe("line 1");
	expect(card().queryByText(/Earlier lines are hidden/)).toBeNull();
});

test("the log's lines are a list inside the log", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.numbered(1, 2);
	fake.ended = true;

	// Act
	await openPage();

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(2));
	expect(
		within(within(log()).getByRole("list")).getAllByRole("listitem"),
	).toHaveLength(2);
});

test("a finished run's last lines still scroll in until its log is complete, with Jump to latest", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.numbered(1, 3);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	const box = viewport();
	let height = 300;
	Object.defineProperty(box, "clientHeight", { value: 100 });
	Object.defineProperty(box, "scrollHeight", { get: () => height });

	// Act
	box.scrollTop = 100;
	fireEvent.scroll(box);
	await userEvent.click(card().getByRole("button", { name: "Jump to latest" }));
	fake.numbered(4, 6);
	fake.ended = true;
	height = 600;
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(6));
	expect(box.scrollTop).toBe(600);
});

test("a long quiet run keeps the lines it wrote", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 3);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(3));

	// Act
	for (let poll = 0; poll < 2_010; poll += 1) await tick(2_000);

	// Assert
	expect(fake.reads.length).toBeGreaterThan(2_000);
	expect(shownLines()).toEqual(["line 1", "line 2", "line 3"]);
	expect(
		card().getByRole("button", { name: "Download the log" }),
	).toBeEnabled();
}, 120_000);

test("a new solve's log starts with its filter and search cleared", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.write(["INFO: start", "ERROR: Infeasible"]);
	fake.ended = true;
	const { queryClient } = await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(2));
	await userEvent.click(card().getByRole("button", { name: "Error" }));
	await userEvent.type(
		card().getByRole("searchbox", { name: "Search log" }),
		"infeasible",
	);

	// Act
	shown = run("running", { id: "r2" });
	await act(async () => queryClient.refetchQueries());

	// Assert
	await waitFor(() => expect(card().getByText("Streaming")).toBeVisible());
	expect(card().getByRole("button", { name: "All" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(card().getByRole("searchbox", { name: "Search log" })).toHaveValue("");
});

test("a poll refused after lines showed says so, and its Try again reads on and polls again", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.write(["one"]);
	await openPage();
	await waitFor(() => expect(shownLines()).toEqual(["one"]));
	fake.failing = 422;
	await tick(2_000);
	expect(
		await card().findByText("Could not refresh the solver's output."),
	).toBeVisible();
	const reads = fake.reads.length;
	await tick(10_000);
	expect(fake.reads).toHaveLength(reads);

	// Act
	fake.failing = undefined;
	fake.write(["two"]);
	await userEvent.click(card().getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() => expect(shownLines()).toEqual(["one", "two"]));
	expect(
		card().queryByText("Could not refresh the solver's output."),
	).toBeNull();
	fake.write(["three"]);
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toEqual(["one", "two", "three"]));
});

test("a log whose last line was read before the run ended completes on the next poll", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 3);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(3));

	// Act
	fake.ended = true;
	shown = run("succeeded");
	await tick(2_000);
	await waitFor(() => expect(fake.reads.at(-1)?.get("after")).toBe("3"));
	const reads = fake.reads.length;
	await tick(20_000);

	// Assert
	expect(fake.reads).toHaveLength(reads);
	expect(shownLines()).toEqual(["line 1", "line 2", "line 3"]);
});

test("a finished run whose log is not yet complete waits for output", async () => {
	// Arrange
	new FakeLog().serve();

	// Act
	await openPage();

	// Assert
	expect(await card().findByText("Waiting for output…")).toBeVisible();
	expect(card().queryByText("The solver wrote no output.")).toBeNull();
});

test("a complete log stops following once its last lines are in", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 3);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	const box = viewport();
	let height = 300;
	Object.defineProperty(box, "clientHeight", { value: 100 });
	Object.defineProperty(box, "scrollHeight", { get: () => height });
	fake.numbered(4, 6);
	fake.ended = true;
	height = 600;
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(6));
	expect(box.scrollTop).toBe(600);

	// Act
	height = 900;
	await userEvent.type(
		card().getByRole("searchbox", { name: "Search log" }),
		"line 2",
	);
	box.scrollTop = 100;
	fireEvent.scroll(box);

	// Assert
	expect(shownLines()).toEqual(["line 2"]);
	expect(card().queryByRole("button", { name: "Jump to latest" })).toBeNull();
});

// Each poll writes one line, so every page the log keeps holds one line.
async function onePagePerLine(fake: FakeLog, from: number, to: number) {
	for (let line = from; line <= to; line += 1) {
		fake.numbered(line, line);
		await tick(2_000);
	}
}

test("a log of 2,000 one-line pages keeps its first line through an empty poll and its end", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 1);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(1));
	await onePagePerLine(fake, 2, 2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(2_000));
	const reads = fake.reads.length;

	// Act
	await tick(2_000);
	fake.ended = true;
	await tick(2_000);

	// Assert
	await waitFor(() =>
		expect(fake.reads.length).toBeGreaterThanOrEqual(reads + 2),
	);
	expect(shownLines()[0]).toBe("line 1");
	expect(card().queryByText(/Earlier lines are hidden/)).toBeNull();
}, 300_000);

test("with the card and the sheet both showing an unfinished log, an empty poll leaves every line shown", async () => {
	// Arrange
	shown = run("succeeded");
	const fake = new FakeLog().serve();
	fake.write(["line 1"]);
	await openPage();
	await waitFor(() => expect(shownLines()).toEqual(["line 1"]));
	fake.write(["line 2"]);
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toEqual(["line 1", "line 2"]));
	await userEvent.click(
		await screen.findByRole("button", { name: /^Succeeded/ }),
	);
	const sheet = within(
		await screen.findByRole("region", { name: "Solver logs" }),
	);
	await sheet.findByText("line 2");
	const reads = fake.reads.length;
	// The reads after the empty one are held, so none can put back a page it trimmed.
	let release = () => {};
	fake.onRead = () => {
		fake.onRead = undefined;
		fake.held = new Promise((resolve) => {
			release = resolve;
		});
	};

	try {
		// Act
		await tick(2_000);
		await waitFor(() => expect(fake.reads.length).toBeGreaterThan(reads + 1));

		// Assert
		for (const where of [card(), sheet]) {
			expect(where.getByText("line 1")).toBeVisible();
			expect(where.getByText("line 2")).toBeVisible();
		}
	} finally {
		release();
	}
});

test("a restart after a long attempt shows its one line without saying earlier ones are hidden", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 1);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(1));
	await onePagePerLine(fake, 2, 2_010);
	await waitFor(() => expect(shownLines().at(-1)).toBe("line 2010"));
	expect(card().getByText(/Earlier lines are hidden/)).toBeVisible();

	// Act
	fake.newAttempt({ job_id: "j1", attempt: 1, restart: 1 });
	fake.write(["again"]);
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines()).toEqual(["again"]));
	expect(card().queryByText(/Earlier lines are hidden/)).toBeNull();
}, 300_000);

test("a queued run's log waits for the solver to start", async () => {
	// Arrange
	shown = run("queued");
	new FakeLog().serve();

	// Act
	await openPage();

	// Assert
	expect(
		await card().findByText("Waiting for the solver to start."),
	).toBeVisible();
});

test("a running run that has written nothing waits for output", async () => {
	// Arrange
	shown = run("running");
	new FakeLog().serve();

	// Act
	await openPage();

	// Assert
	expect(await card().findByText("Waiting for output…")).toBeVisible();
});

test("a finished run with no output says the solver wrote none", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.ended = true;

	// Act
	await openPage();

	// Assert
	expect(await card().findByText("The solver wrote no output.")).toBeVisible();
});

test("a log that cannot be read says so, and Try again reads it", async () => {
	// Arrange
	const fake = new FakeLog().serve();
	fake.write(["Running HiGHS 1.8.0"]);
	fake.ended = true;
	fake.failing = 422;
	await openPage();
	expect(
		await card().findByText("Could not read the solver's output."),
	).toBeVisible();
	const reads = fake.reads.length;
	await tick(10_000);
	expect(fake.reads).toHaveLength(reads);

	// Act
	fake.failing = undefined;
	await userEvent.click(card().getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() => expect(shownLines()).toEqual(["Running HiGHS 1.8.0"]));
	expect(card().queryByText("Could not read the solver's output.")).toBeNull();
});

test("a live log whose read failed on the server reads it again at the next poll", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.write(["Running HiGHS 1.8.0"]);
	fake.failing = 503;
	await openPage();
	expect(
		await card().findByText("Could not read the solver's output."),
	).toBeVisible();

	// Act
	fake.failing = undefined;
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines()).toEqual(["Running HiGHS 1.8.0"]));
});

test("a failed read stays said while the log is read again", async () => {
	// Arrange
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.failing = 503;
	await openPage();
	expect(
		await card().findByText("Could not read the solver's output."),
	).toBeVisible();
	let release = () => {};
	fake.held = new Promise((resolve) => {
		release = resolve;
	});
	const reads = fake.reads.length;

	// Act
	await tick(2_000);
	await waitFor(() => expect(fake.reads).toHaveLength(reads + 1));

	// Assert
	expect(card().getByText("Could not read the solver's output.")).toBeVisible();
	release();
});

describe("Copy and Download", () => {
	const downloads = captureDownloads();

	test("Copy puts the lines shown on the clipboard", async () => {
		// Arrange
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const fake = new FakeLog().serve();
		fake.write(["INFO: start", "ERROR: Infeasible", "INFO: end"]);
		fake.ended = true;
		await openPage();
		await waitFor(() => expect(shownLines()).toHaveLength(3));
		await user.click(card().getByRole("button", { name: "Error" }));

		// Act
		await user.click(card().getByRole("button", { name: "Copy the log" }));

		// Assert
		await waitFor(async () =>
			expect(await navigator.clipboard.readText()).toBe("ERROR: Infeasible"),
		);
		expect(await screen.findByText("Copied.")).toBeInTheDocument();
	});

	test("Download reads every page of the log from its first line, as run-<id>.log", async () => {
		// Arrange
		const fake = new FakeLog().serve();
		fake.numbered(1, 10_500);
		fake.ended = true;
		await openPage();
		await waitFor(() => expect(shownLines()).toHaveLength(2_000));
		const shownReads = fake.reads.length;

		// Act
		await userEvent.click(
			card().getByRole("button", { name: "Download the log" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("run-r1.log");
		const text = await (downloads[0]?.text ?? "");
		expect(text.split("\n")).toEqual(
			Array.from({ length: 10_500 }, (_, i) => `line ${i + 1}`),
		);
		expect(
			fake.reads.slice(shownReads).map((read) => read.get("after")),
		).toEqual(["0", "10000"]);
	});
	test("Download sends run_log_downloaded once the file is saved", async () => {
		// Arrange
		const track = startUserpilot();
		const fake = new FakeLog().serve();
		fake.numbered(1, 3);
		fake.ended = true;
		await openPage();
		await waitFor(() => expect(shownLines()).toHaveLength(3));

		// Act
		await userEvent.click(
			card().getByRole("button", { name: "Download the log" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(track.mock.calls).toEqual([["run_log_downloaded"]]);
	});

	test("a Download that cannot read the log sends nothing", async () => {
		// Arrange
		const track = startUserpilot();
		const fake = new FakeLog().serve();
		fake.numbered(1, 3);
		fake.ended = true;
		await openPage();
		await waitFor(() => expect(shownLines()).toHaveLength(3));
		fake.failing = 503;

		// Act
		await userEvent.click(
			card().getByRole("button", { name: "Download the log" }),
		);

		// Assert
		expect(
			await screen.findByText("Could not download the log."),
		).toBeVisible();
		expect(track).not.toHaveBeenCalled();
	});

	test("Download that sees the attempt change starts again from the new attempt's first line", async () => {
		// Arrange
		const fake = new FakeLog().serve();
		fake.numbered(1, 10_500);
		fake.ended = true;
		await openPage();
		await waitFor(() => expect(shownLines()).toHaveLength(2_000));
		const shownReads = fake.reads.length;
		fake.onRead = (params) => {
			if (params.get("after") !== "10000") return;
			fake.onRead = undefined;
			fake.newAttempt({ job_id: "j1", attempt: 1, restart: 1 });
			fake.write(["again 1", "again 2"]);
		};

		// Act
		await userEvent.click(
			card().getByRole("button", { name: "Download the log" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(await (downloads[0]?.text ?? "")).toBe("again 1\nagain 2");
		expect(
			fake.reads.slice(shownReads).map((read) => read.get("after")),
		).toEqual(["0", "10000", "0"]);
	});
});

const logUses = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "log_used");

test("levels picked in a run send log_used once they settle, with the last level", async () => {
	// Arrange
	const track = startUserpilot();
	const fake = new FakeLog().serve();
	fake.write(["WARN tight", "ERROR:pypsa:Infeasible"]);
	fake.ended = true;
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(2));

	// Act
	await userEvent.click(card().getByRole("button", { name: "Error" }));
	await userEvent.click(card().getByRole("button", { name: "Warn" }));
	await tick(SETTLE_MS);

	// Assert
	expect(logUses(track)).toEqual([
		["log_used", { action: "level_filter", level: "warn", where: "run_card" }],
	]);
	await userEvent.click(card().getByRole("button", { name: "All" }));
	await tick(SETTLE_MS);
	expect(logUses(track).at(-1)).toEqual([
		"log_used",
		{ action: "level_filter", where: "run_card" },
	]);
});

test("a search sends log_used once typing settles, without its text", async () => {
	// Arrange
	const track = startUserpilot();
	const fake = new FakeLog().serve();
	fake.write(["Writing objective.", "Presolving model"]);
	fake.ended = true;
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(2));

	// Act
	await userEvent.type(
		card().getByRole("searchbox", { name: "Search log" }),
		"objective",
	);
	await tick(SETTLE_MS);

	// Assert
	expect(logUses(track)).toEqual([
		["log_used", { action: "search", where: "run_card" }],
	]);
});

test("Copy the log sends log_used once the lines are copied", async () => {
	// Arrange
	const track = startUserpilot();
	const fake = new FakeLog().serve();
	fake.write(["line 1"]);
	fake.ended = true;
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(1));

	// Act
	await userEvent.click(card().getByRole("button", { name: "Copy the log" }));
	await screen.findByText("Copied.");
	await tick(SETTLE_MS);

	// Assert
	expect(logUses(track)).toEqual([
		["log_used", { action: "copy", where: "run_card" }],
	]);
});

test("Wrap lines in the sheet sends log_used from the sheet", async () => {
	// Arrange
	const track = startUserpilot();
	const fake = new FakeLog().serve();
	fake.write(["line 1"]);
	fake.ended = true;
	await openPage();
	await userEvent.click(
		await screen.findByRole("button", { name: /^Succeeded/ }),
	);
	const sheet = within(
		await screen.findByRole("region", { name: "Solver logs" }),
	);

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Wrap lines" }));
	await tick(SETTLE_MS);

	// Assert
	expect(logUses(track)).toEqual([
		["log_used", { action: "wrap", where: "sheet" }],
	]);
});

test("Jump to latest sends log_used", async () => {
	// Arrange
	const track = startUserpilot();
	shown = run("running");
	const fake = new FakeLog().serve();
	fake.numbered(1, 3);
	await openPage();
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	const box = viewport();
	let height = 300;
	Object.defineProperty(box, "clientHeight", { value: 100 });
	Object.defineProperty(box, "scrollHeight", { get: () => height });
	box.scrollTop = 0;
	fireEvent.scroll(box);
	fake.numbered(4, 6);
	height = 600;
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(6));

	// Act
	await userEvent.click(card().getByRole("button", { name: "Jump to latest" }));
	await tick(SETTLE_MS);

	// Assert
	expect(logUses(track)).toEqual([
		["log_used", { action: "jump_to_latest", where: "run_card" }],
	]);
});
