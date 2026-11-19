import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { captureDownloads } from "#/test/download";
import { run } from "#/test/fixtures";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { FakeLog } from "#/test/run-log";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const ID = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
const PAGE = `/runs/${ID}`;

const QUEUED = run(ID, { submitted_at: "2026-10-07T14:02:11Z" });
const RUNNING: Run = {
	...QUEUED,
	status: "running",
	started_at: "2026-10-07T14:02:12Z",
};
const FAILED: Run = {
	...RUNNING,
	status: "failed",
	finished_at: "2026-10-07T14:06:40Z",
	failure_reason: "infeasible",
	error: "Model status        : Infeasible",
};

afterEach(() => {
	vi.useRealTimers();
});

function arrangeRun(...answers: Run[]) {
	let reads = 0;
	server.use(
		http.get("*/runs/:id", () => {
			reads += 1;
			return HttpResponse.json(answers[Math.min(reads, answers.length) - 1]);
		}),
	);
}

async function renderRun() {
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { level: 1 });
}

function output() {
	return screen.getByRole("log", { name: "Solver output" });
}

function shownLines() {
	// A role query over 2,000 lines is slow enough to time out under load.
	return Array.from(
		output().querySelectorAll("li"),
		(line) => line.textContent,
	);
}

function section() {
	return within(screen.getByRole("region", { name: "Solver output" }));
}

async function tick(ms: number) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

test("a running run's output appends live as the solver writes it, in a log that does not announce each line", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(RUNNING);
	const log = new FakeLog().serve();
	log.write(["Running HiGHS 1.11.0", "Presolving model"]);
	await renderRun();
	await waitFor(() =>
		expect(shownLines()).toEqual(["Running HiGHS 1.11.0", "Presolving model"]),
	);

	// Act
	log.write(["Solving the presolved LP"]);
	await tick(2_000);
	log.write(["Iteration 10", "Iteration 20"]);
	await tick(2_000);

	// Assert
	await waitFor(() =>
		expect(shownLines()).toEqual([
			"Running HiGHS 1.11.0",
			"Presolving model",
			"Solving the presolved LP",
			"Iteration 10",
			"Iteration 20",
		]),
	);
	expect(output()).toHaveAttribute("aria-live", "off");
	expect(log.reads.map((read) => read.get("after"))).toEqual([null, "2", "3"]);
});

test("polling the log stops once the run has ended and its log is complete", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(RUNNING, FAILED);
	const log = new FakeLog().serve();
	log.write(["Running HiGHS 1.11.0"]);
	await renderRun();
	await waitFor(() => expect(shownLines()).toHaveLength(1));

	// Act
	log.write(["Model status        : Infeasible"]);
	log.ended = true;
	await tick(5_000);
	await waitFor(() =>
		expect(shownLines()).toEqual([
			"Running HiGHS 1.11.0",
			"Model status        : Infeasible",
		]),
	);
	const reads = log.reads.length;
	await tick(20_000);

	// Assert
	expect(log.reads).toHaveLength(reads);
	expect(await screen.findByText("Failed · infeasible")).toBeInTheDocument();
});

test("a failed run shows the tail of its output, and says that earlier lines are hidden", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(FAILED);
	const log = new FakeLog().serve();
	log.numbered(1, 2_500);
	log.ended = true;

	// Act
	await renderRun();

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(2_000));
	expect(shownLines()[0]).toBe("line 501");
	expect(shownLines().at(-1)).toBe("line 2500");
	expect(section().getByText(/Earlier lines are hidden/)).toBeInTheDocument();
	await tick(10_000);
	expect(log.reads).toHaveLength(1);
});

test("the output keeps its last 2,000 lines as more arrive", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(RUNNING);
	const log = new FakeLog().serve();
	log.numbered(1, 1_998);
	await renderRun();
	await waitFor(() => expect(shownLines()).toHaveLength(1_998));
	expect(section().queryByText(/Earlier lines are hidden/)).toBeNull();

	// Act
	log.numbered(1_999, 2_005);
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines().at(-1)).toBe("line 2005"));
	expect(shownLines()).toHaveLength(2_000);
	expect(shownLines()[0]).toBe("line 6");
	expect(section().getByText(/Earlier lines are hidden/)).toBeInTheDocument();
});

test("a short log says nothing about hidden lines", async () => {
	// Arrange
	arrangeRun(FAILED);
	const log = new FakeLog().serve();
	log.numbered(1, 3);
	log.ended = true;

	// Act
	await renderRun();

	// Assert
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	expect(section().queryByText(/Earlier lines are hidden/)).toBeNull();
});

test("a queued run waits for the solver to start, then shows its first lines", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(QUEUED, RUNNING);
	const log = new FakeLog().serve();
	await renderRun();
	expect(
		await section().findByText("Waiting for the solver to start."),
	).toBeInTheDocument();

	// Act
	await tick(2_000);
	log.write(["Running HiGHS 1.11.0"]);
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines()).toEqual(["Running HiGHS 1.11.0"]));
	expect(section().queryByText("Waiting for the solver to start.")).toBeNull();
	expect(log.reads.every((read) => read.get("after") === null)).toBe(true);
});

test("a running run whose log cannot be read says so, not that the solver has yet to start", async () => {
	// Arrange
	arrangeRun(RUNNING);
	server.use(
		http.get("*/runs/:id/log", () =>
			HttpResponse.json({ status: 500 }, { status: 500 }),
		),
	);

	// Act
	await renderRun();

	// Assert
	expect(
		await section().findByText("Could not read the solver's output."),
	).toBeInTheDocument();
	expect(section().queryByText("Waiting for the solver to start.")).toBeNull();
});

test("a log that stops refreshing keeps its lines and says it could not refresh them", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(RUNNING);
	new FakeLog().serve().write(["Running HiGHS 1.11.0"]);
	await renderRun();
	await waitFor(() => expect(shownLines()).toEqual(["Running HiGHS 1.11.0"]));
	server.use(
		http.get("*/runs/:id/log", () =>
			HttpResponse.json({ status: 500 }, { status: 500 }),
		),
	);

	// Act
	await tick(2_000);

	// Assert
	expect(
		await section().findByText("Could not refresh the solver's output."),
	).toBeInTheDocument();
	expect(shownLines()).toEqual(["Running HiGHS 1.11.0"]);
});

test("status changes are announced politely, apart from the log", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(QUEUED, RUNNING, FAILED);
	const log = new FakeLog().serve();
	await renderRun();
	const status = section().getByRole("status");
	expect(status).toHaveTextContent("The run is queued.");

	// Act
	await tick(5_000);
	await waitFor(() =>
		expect(status).toHaveTextContent("The solver is running."),
	);
	log.ended = true;
	await tick(5_000);

	// Assert
	await waitFor(() => expect(status).toHaveTextContent("The run failed."));
	expect(status).toHaveAttribute("aria-live", "polite");
	expect(output()).not.toContainElement(status);
});

test("a new attempt replaces the lines of the one before, and is labelled", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(RUNNING);
	const log = new FakeLog().serve();
	log.write(["first try"]);
	await renderRun();
	await waitFor(() => expect(shownLines()).toEqual(["first try"]));
	expect(section().queryByText(/^Attempt/)).toBeNull();

	// Act
	log.retry("job-1", 2);
	log.write(["Restarted after a recovery."], "conductor");
	log.write(["second try"]);
	await tick(2_000);

	// Assert
	await waitFor(() =>
		expect(shownLines()).toEqual(["Restarted after a recovery.", "second try"]),
	);
	expect(section().getByText("Attempt 2")).toBeInTheDocument();
	expect(
		within(output()).getByText("Restarted after a recovery."),
	).toHaveAttribute("data-source", "conductor");
});

test("a restart of the same attempt drops the lines read before it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(RUNNING);
	const log = new FakeLog().serve();
	log.write(["first try"]);
	await renderRun();
	await waitFor(() => expect(shownLines()).toEqual(["first try"]));

	// Act
	const restart = "Starting over.";
	log.restart(restart);
	log.write(["second try"]);
	await tick(2_000);

	// Assert
	await waitFor(() => expect(shownLines()).toEqual([restart, "second try"]));
});

test("the output follows new lines until scrolled up, and Jump to latest returns to them", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeRun(RUNNING);
	const log = new FakeLog().serve();
	log.numbered(1, 3);
	await renderRun();
	await waitFor(() => expect(shownLines()).toHaveLength(3));
	const box = output();
	let height = 300;
	Object.defineProperty(box, "clientHeight", { value: 100 });
	Object.defineProperty(box, "scrollHeight", { get: () => height });
	log.numbered(4, 6);
	height = 600;
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(6));
	expect(box.scrollTop).toBe(600);

	// Act
	box.scrollTop = 200;
	fireEvent.scroll(box);
	log.numbered(7, 9);
	height = 900;
	await tick(2_000);
	await waitFor(() => expect(shownLines()).toHaveLength(9));

	// Assert
	expect(box.scrollTop).toBe(200);
	await userEvent.click(
		section().getByRole("button", { name: "Jump to latest" }),
	);
	expect(box.scrollTop).toBe(900);
	expect(
		section().queryByRole("button", { name: "Jump to latest" }),
	).toBeNull();
});

describe("Copy and Download", () => {
	const downloads = captureDownloads();

	test("Copy puts the shown output on the clipboard", async () => {
		// Arrange
		const user = userEvent.setup();
		arrangeRun(FAILED);
		const log = new FakeLog().serve();
		log.write(["Running HiGHS 1.11.0", "Model status        : Infeasible"]);
		log.ended = true;
		await renderRun();
		await waitFor(() => expect(shownLines()).toHaveLength(2));

		// Act
		await user.click(section().getByRole("button", { name: "Copy" }));

		// Assert
		expect(await navigator.clipboard.readText()).toBe(
			"Running HiGHS 1.11.0\nModel status        : Infeasible",
		);
		expect(await screen.findByText("Copied.")).toBeInTheDocument();
	});

	test("Download saves the whole log, read from its first line, as run-<id>.log", async () => {
		// Arrange
		arrangeRun(FAILED);
		const log = new FakeLog().serve();
		log.numbered(1, 2_500);
		log.ended = true;
		await renderRun();
		await waitFor(() => expect(shownLines()).toHaveLength(2_000));
		const shownReads = log.reads.length;

		// Act
		await userEvent.click(section().getByRole("button", { name: "Download" }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe(`run-${ID}.log`);
		const text = await (downloads[0]?.text ?? "");
		expect(text.split("\n")).toEqual(
			Array.from({ length: 2_500 }, (_, i) => `line ${i + 1}`),
		);
		expect(
			log.reads.slice(shownReads).map((read) => read.get("after")),
		).toEqual(["0"]);
	});
});

describe("usage events", () => {
	const downloads = captureDownloads();

	test("Download of the log sends run_log_downloaded once, with no properties", async () => {
		// Arrange
		const track = startUserpilot();
		arrangeRun(FAILED);
		const log = new FakeLog().serve();
		log.write(["Running HiGHS 1.11.0"]);
		log.ended = true;
		await renderRun();
		await waitFor(() => expect(shownLines()).toHaveLength(1));

		// Act
		await userEvent.click(section().getByRole("button", { name: "Download" }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(
			track.mock.calls.filter(([event]) => event === "run_log_downloaded"),
		).toEqual([["run_log_downloaded"]]);
	});
});
