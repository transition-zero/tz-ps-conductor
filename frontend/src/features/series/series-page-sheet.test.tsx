import { getListComponentsQueryKey } from "@tz-ps-conductor/sdk/generated/components/components";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import {
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	createEvent,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { anotherTab, holdElsewhere, holdLockRequests } from "@/test/web-locks";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
];

const generator = (name: string) =>
	({ component_type: "Generator", name, bus: "Z1" }) as ComponentBody;

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["G1", "G2", "G3"].map(generator) },
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const url = new URL(request.url);
			return {
				version_id: url.searchParams.get("version") ?? "v7",
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							url.searchParams
								.getAll("component")
								.map((name) => [name, [0.5, 0.5, 0.5]]),
						),
					},
				},
			};
		}),
	);
});

const PAGE = `${NETWORK}/components/generators/series?attribute=p_max_pu`;

async function open(location = PAGE) {
	const user = userEvent.setup();
	const { queryClient, router } = await renderWithRouter({
		initialLocation: location,
	});
	const grid = await screen.findByRole("grid", { name: "Values" });
	await waitFor(() =>
		expect(
			within(grid).getByTestId(gridTestId.cell("1", "c:G2")),
		).toHaveTextContent("0.5"),
	);
	return { user, grid, queryClient, router };
}

const csv = (lines: readonly string[], name = "sheet.csv") =>
	new File([lines.join("\n")], name, { type: "text/csv" });

const SHEET = csv(
	[
		"timestep,G2,G3",
		"2019-01-07 00:00,0.1,0.4",
		"2019-01-07 01:00,0.2,0.5",
		"2019-01-07 02:00,0.3,0.6",
	],
	"winter.csv",
);

function dragOver(files: File[]) {
	const dataTransfer = { files, types: ["Files"], dropEffect: "none" };
	fireEvent(
		document.body,
		createEvent.dragEnter(document.body, { dataTransfer }),
	);
	fireEvent(
		document.body,
		createEvent.dragOver(document.body, { dataTransfer }),
	);
	return dataTransfer;
}

function dropOnWindow(files: File[]) {
	const dataTransfer = dragOver(files);
	const drop = createEvent.drop(document.body, { dataTransfer });
	fireEvent(document.body, drop);
	return drop;
}

async function storedSeries() {
	await act(async () => draftsSettled());
	return (
		storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
			| { series?: unknown }
			| undefined
	)?.series;
}

const TIMED = [
	"timestep\tG2\tG3",
	"2019-01-07 00:00\t0.1\t0.4",
	"2019-01-07 01:00\t0.2\t0.5",
	"2019-01-07 02:00\t0.5\t0.6",
].join("\n");

test("a .csv dragged over the full page names where it goes", async () => {
	// Arrange
	await open();

	// Act
	dragOver([SHEET]);

	// Assert
	expect(
		await screen.findByText(
			"Drop a CSV to import series into Generators · p_max_pu",
		),
	).toBeVisible();
	expect(
		screen.getByText("a timed table of several columns opens Import a sheet"),
	).toBeVisible();
	expect(
		screen.getByText(
			"one column that fits the axis loads into the filtered component",
		),
	).toBeVisible();
});

test("a .csv dropped on the full page with no dialog open opens Import a sheet with the file", async () => {
	// Arrange
	await open();

	// Act
	const drop = dropOnWindow([SHEET]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByText("winter.csv")).toBeVisible();
	expect(
		await dialog.findByRole("combobox", { name: "G2 goes to" }),
	).toHaveTextContent("G2");
});

test("a .nc dropped on the full page still reaches the network drop", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await open();

	// Act
	dropOnWindow([new File(["x"], "network.nc")]);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New network" }),
	).toBeVisible();
});

test("an earlier version offers no .csv drop", async () => {
	// Arrange
	await open(
		`${NETWORK}/versions/v6/components/generators/series?attribute=p_max_pu`,
	);

	// Act
	dragOver([SHEET]);

	// Assert
	await act(async () => {});
	expect(screen.queryByText(/^Drop a CSV to import series/)).toBeNull();
});

test("a reader offers no .csv drop and takes no paste", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");
	const { user } = await open();
	await screen.findByText("Editing in another tab");
	act(() => (document.activeElement as HTMLElement | null)?.blur());

	// Act
	dragOver([SHEET]);
	await user.paste(TIMED);

	// Assert
	await act(async () => {});
	expect(screen.queryByText(/^Drop a CSV to import series/)).toBeNull();
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(await storedSeries()).toBeUndefined();
});

test("Import a sheet is off while the lock has not answered", async () => {
	// Arrange
	const release = holdLockRequests();
	onTestFinished(release);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Import a sheet" }),
	).toBeDisabled();
});

test("a timed table pasted on the page that fits the axis and names its components lands as cell edits", async () => {
	// Arrange
	const { user } = await open();
	act(() => (document.activeElement as HTMLElement | null)?.blur());

	// Act
	await user.paste(TIMED);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: {
			p_max_pu: {
				G2: { "0": "0.1", "1": "0.2" },
				G3: { "0": "0.4", "2": "0.6" },
			},
		},
	});
	expect(
		await screen.findByText("Pasted 4 changed values into the draft."),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("a timed table pasted into a grid cell is taken whole, not laid out over the cells", async () => {
	// Arrange
	const { user, grid } = await open();
	await user.click(within(grid).getByTestId(gridTestId.cell("1", "c:G2")));

	// Act
	await user.paste(TIMED);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: {
			p_max_pu: {
				G2: { "0": "0.1", "1": "0.2" },
				G3: { "0": "0.4", "2": "0.6" },
			},
		},
	});
});

test("a timed table naming a component that holds no series opens Import a sheet with the paste", async () => {
	// Arrange
	const { user } = await open();
	act(() => (document.activeElement as HTMLElement | null)?.blur());

	// Act
	await user.paste(
		[
			"timestep\tG1",
			"2019-01-07 00:00\t1",
			"2019-01-07 01:00\t2",
			"2019-01-07 02:00\t3",
		].join("\n"),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByText("clipboard.csv")).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a timed table that does not fit the axis opens Import a sheet with the paste", async () => {
	// Arrange
	const { user } = await open();
	act(() => (document.activeElement as HTMLElement | null)?.blur());

	// Act
	await user.paste(
		["timestep\tG2", "2019-01-07 00:00\t1", "2019-01-07 02:00\t3"].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

function fromAnotherTab(record: object, broadcast = true) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		...record,
		stamp: "another tab",
	});
	if (!broadcast) return;
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	channel.close();
}

const blur = () =>
	act(() => (document.activeElement as HTMLElement | null)?.blur());

const timed = (...rows: string[]) => ["timestep\tG2\tG3", ...rows].join("\n");

test("a paste over another tab's value it has not heard of writes nothing, and says so", async () => {
	// Arrange
	const { user } = await open();
	fromAnotherTab(
		{ series: { generators: { p_max_pu: { G2: { "2": "0.9" } } } } },
		false,
	);
	await blur();

	// Act
	await user.paste(TIMED);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { G2: { "2": "0.9" } } },
	});
});

test("a paste that matches what this tab shows writes nothing, so another tab's edit stays", async () => {
	// Arrange
	const { user } = await open();
	fromAnotherTab(
		{ series: { generators: { p_max_pu: { G2: { "2": "0.9" } } } } },
		false,
	);
	await blur();

	// Act
	await user.paste(
		timed(
			"2019-01-07 00:00\t0.5\t0.5",
			"2019-01-07 01:00\t0.5\t0.5",
			"2019-01-07 02:00\t0.5\t0.5",
		),
	);

	// Assert
	expect(
		await screen.findByText("The pasted values match the series."),
	).toBeVisible();
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { G2: { "2": "0.9" } } },
	});
	expect(screen.getByText("The pasted values match the series.")).toBeVisible();
});

test("a paste the draft refuses says so and claims nothing pasted", async () => {
	// Arrange
	const { user } = await open();
	await blur();
	const restore = refuseIndexedDbWrites();

	// Act
	await user.paste(TIMED);
	await act(async () => draftsSettled().catch(() => {}));

	// Assert
	await waitFor(() =>
		expect(
			screen.getAllByText(/./, { selector: "[data-slot=toast] *" }).length,
		).toBeGreaterThan(0),
	);
	expect(screen.queryByText(/^Pasted \d/)).toBeNull();
	restore();
});

test("a menu Paste whose column lost its series while the clipboard was read opens Import a sheet and writes nothing", async () => {
	// Arrange
	const { user, grid } = await open();
	let answer = (_text: string) => {};
	const read = new Promise<string>((resolve) => {
		answer = resolve;
	});
	vi.spyOn(navigator.clipboard, "readText").mockReturnValue(read);
	await user.pointer({
		keys: "[MouseRight]",
		target: within(grid).getByTestId(gridTestId.cell("0", "c:G2")),
	});
	await user.click(await screen.findByRole("menuitem", { name: /^Paste/ }));

	// Act
	fromAnotherTab({ seriesRemoved: { generators: { p_max_pu: { G3: true } } } });
	await waitFor(async () =>
		expect(
			storedInIndexedDb("conductor", DRAFT_STORE, KEY) as object | undefined,
		).toBeDefined(),
	);
	await act(async () => draftsSettled());
	await act(async () => answer(TIMED));
	await act(async () => draftsSettled());

	// Assert
	expect(await storedSeries()).toEqual({});
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
});

test("a timed table pasted with focus on the page's toolbar lands as cell edits", async () => {
	// Arrange
	const { user } = await open();
	act(() => screen.getByRole("button", { name: "Import a sheet" }).focus());

	// Act
	await user.paste(TIMED);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: {
			p_max_pu: {
				G2: { "0": "0.1", "1": "0.2" },
				G3: { "0": "0.4", "2": "0.6" },
			},
		},
	});
});

test("a timed table pasted while a filter matches nothing opens Import a sheet with it", async () => {
	// Arrange
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: `${PAGE}&name=zzz` });
	await screen.findAllByText(/^No generators match/);
	await blur();

	// Act
	await user.paste(TIMED);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
});

test("a heading that could name two components opens Import a sheet", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["gas", "gas [MW]"].map(generator) },
		series: { generators: { p_max_pu: { gas: 3, "gas [MW]": 3 } } },
		timesteps: LABELS,
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("grid", { name: "Values" });
	await blur();

	// Act
	await user.paste(
		[
			"timestep\tgas [MW]",
			"2019-01-07 00:00\t1",
			"2019-01-07 01:00\t2",
			"2019-01-07 02:00\t3",
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("two columns that both resolve to one component open Import a sheet", async () => {
	// Arrange
	const { user } = await open();
	await blur();

	// Act
	await user.paste(
		[
			"timestep\tG2\tG2 [p.u.]",
			"2019-01-07 00:00\t1\t1",
			"2019-01-07 01:00\t2\t2",
			"2019-01-07 02:00\t3\t3",
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("several files dropped on the full page go to the network drop, not Import a sheet", async () => {
	// Arrange
	await open();

	// Act
	dropOnWindow([SHEET, csv(["timestep,G3"], "b.csv")]);

	// Assert
	await act(async () => {});
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("a .csv dropped on a page with no timesteps opens Import a sheet, which says why it cannot fit", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["G1", "G2"].map(generator) },
		series: { generators: { p_max_pu: {} } },
		timesteps: [],
	});
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("button", { name: "Import a sheet" });

	// Act
	dropOnWindow([SHEET]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByText("winter.csv")).toBeVisible();
	expect(
		dialog.getByText("No row of the file is on the network's timesteps."),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: /^Import/ })).toBeDisabled();
});

test("a pasted 0.1 over a typed 0.10 counts as a change, as the draft writes it", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.10" } } } },
	});
	const { user } = await open();
	await blur();

	// Act
	await user.paste(
		[
			"timestep\tG2",
			"2019-01-07 00:00\t0.1",
			"2019-01-07 01:00\t0.5",
			"2019-01-07 02:00\t0.5",
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByText("Pasted 1 changed value into the draft."),
	).toBeVisible();
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.1" } } },
	});
});

test("a pasted heading guarded against formulas is read once, so it names no other component", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["G2", "=G2"].map(generator) },
		series: { generators: { p_max_pu: { G2: 3, "=G2": 3 } } },
		timesteps: LABELS,
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("grid", { name: "Values" });
	await blur();

	// Act
	await user.paste(
		[
			"timestep\t''=G2",
			"2019-01-07 00:00\t1",
			"2019-01-07 01:00\t2",
			"2019-01-07 02:00\t3",
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a timed table whose first label is mistyped, pasted on a cell, opens Import a sheet rather than filling cells", async () => {
	// Arrange
	const { user, grid } = await open();
	await user.click(within(grid).getByTestId(gridTestId.cell("0", "c:G2")));

	// Act
	await user.paste(
		[
			"timestep\tG2",
			"2019-01-07 0l:00\t1",
			"2019-01-07 01:00\t2",
			"2019-01-07 02:00\t3",
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a pasted column headed in another unit lands as cell edits, read by its name", async () => {
	// Arrange
	const { user } = await open();
	await blur();

	// Act
	await user.paste(
		[
			"timestep\tG2 [MW]",
			"2019-01-07 00:00\t0.1",
			"2019-01-07 01:00\t0.2",
			"2019-01-07 02:00\t0.5",
		].join("\n"),
	);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.1", "1": "0.2" } } },
	});
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("on a numbered axis, a column that only looks like the times is not taken as them", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["timestep", "G2"].map(generator) },
		series: { generators: { p_max_pu: { timestep: 3, G2: 3 } } },
		timesteps: ["0", "1", "2"],
	});
	server.use(
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const url = new URL(request.url);
			return {
				version_id: url.searchParams.get("version") ?? "v7",
				timesteps: ["0", "1", "2"],
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							url.searchParams
								.getAll("component")
								.map((name) => [name, [0.5, 0.5, 0.5]]),
						),
					},
				},
			};
		}),
	);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("grid", { name: "Values" });
	await blur();

	// Act
	await user.paste(["timestep\tG2", "5\t0", "6\t1", "7\t2"].join("\n"));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a guarded heading pasted over two header rows is read once, so it names no other component", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["G2", "=G2 wind"].map(generator) },
		series: { generators: { p_max_pu: { G2: 3, "=G2 wind": 3 } } },
		timesteps: LABELS,
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("grid", { name: "Values" });
	await blur();

	// Act
	await user.paste(
		[
			"\t''=G2",
			"timestep\twind",
			"2019-01-07 00:00\t1",
			"2019-01-07 01:00\t2",
			"2019-01-07 02:00\t3",
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a time heading over two header rows marks a timed table pasted on a cell, though its first time is mistyped", async () => {
	// Arrange
	const { user, grid } = await open();
	await user.click(within(grid).getByTestId(gridTestId.cell("0", "c:G2")));

	// Act
	await user.paste(
		[
			"name\tZ1",
			"snapshot\twind",
			"2019-01-07 0l:00\t1",
			"2019-01-07 01:00\t2",
			"2019-01-07 02:00\t3",
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

async function openNumbered(names = ["G2", "G3"]) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: names.map(generator) },
		series: {
			generators: {
				p_max_pu: Object.fromEntries(names.map((name) => [name, 3])),
			},
		},
		timesteps: ["0", "1", "2"],
	});
	server.use(
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const url = new URL(request.url);
			return {
				version_id: url.searchParams.get("version") ?? "v7",
				timesteps: ["0", "1", "2"],
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							url.searchParams
								.getAll("component")
								.map((name) => [name, [0.5, 0.5, 0.5]]),
						),
					},
				},
			};
		}),
	);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const grid = await screen.findByRole("grid", { name: "Values" });
	await waitFor(() =>
		expect(
			within(grid).getByTestId(gridTestId.cell("0", "c:G2")),
		).toHaveTextContent("0.5"),
	);
	return { user, grid };
}

test("on a numbered axis, a blank time column beside a component's column of numbers opens Import a sheet", async () => {
	// Arrange
	const { user } = await openNumbered();
	await blur();

	// Act
	await user.paste(
		["timestep\tG2\tG3", "\t0\t0.1", "\t1\t0.2", "\t2\t0.3"].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a time heading beside a numeric heading, pasted on a cell, opens Import a sheet rather than filling cells", async () => {
	// Arrange
	const { user, grid } = await openNumbered();
	await user.click(within(grid).getByTestId(gridTestId.cell("0", "c:G2")));

	// Act
	await user.paste(["timestep\t123", "0\t0.1", "1\t0.2", "2\t0.3"].join("\n"));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("on a numbered axis, a bad row read as a second header row sends the paste to Import a sheet", async () => {
	// Arrange
	const { user } = await openNumbered(["G2", "G2 wind"]);
	await blur();

	// Act
	await user.paste(
		["timestep\tG2", "BROKEN\twind", "0\t1", "1\t2", "2\t3"].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a timed table with a broken quote, pasted on a cell, opens Import a sheet, which says what is wrong", async () => {
	// Arrange
	const { user, grid } = await open();
	await user.click(within(grid).getByTestId(gridTestId.cell("0", "c:G2")));

	// Act
	await user.paste('timestep\tG2\tG3\n2019-01-07 00:00\t0.1\t"0.2');

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByRole("alert")).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a timed table whose time column has no heading lands as cell edits", async () => {
	// Arrange
	const { user } = await open();
	await blur();

	// Act
	await user.paste(
		[
			"\tG2",
			"2019-01-07 00:00\t0.1",
			"2019-01-07 01:00\t0.2",
			"2019-01-07 02:00\t0.5",
		].join("\n"),
	);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.1", "1": "0.2" } } },
	});
});

test("a quoted time heading over a broken quote, pasted on a cell, opens Import a sheet, which says what is wrong", async () => {
	// Arrange
	const { user, grid } = await open();
	await user.click(within(grid).getByTestId(gridTestId.cell("0", "c:G2")));

	// Act
	await user.paste('"timestep"\tG2\tG3\n2019-01-07 00:00\t0.1\t"0.2');

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByRole("alert")).toBeVisible();
	expect(await storedSeries()).toBeUndefined();
});

test("a timed table over two header rows that fits the axis lands as cell edits", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["Z1 wind", "G2"].map(generator) },
		series: { generators: { p_max_pu: { "Z1 wind": 3, G2: 3 } } },
		timesteps: LABELS,
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("grid", { name: "Values" });
	await blur();

	// Act
	await user.paste(
		[
			"name\tZ1",
			"snapshot\twind",
			"2019-01-07 00:00\t0.1",
			"2019-01-07 01:00\t0.2",
			"2019-01-07 02:00\t0.5",
		].join("\n"),
	);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { "Z1 wind": { "0": "0.1", "1": "0.2" } } },
	});
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("a pasted heading that is a component's whole name, brackets and all, lands as cell edits", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["wind [north]", "G2"].map(generator) },
		series: { generators: { p_max_pu: { "wind [north]": 3, G2: 3 } } },
		timesteps: LABELS,
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("grid", { name: "Values" });
	await blur();

	// Act
	await user.paste(
		[
			"timestep\twind [north]",
			"2019-01-07 00:00\t0.1",
			"2019-01-07 01:00\t0.2",
			"2019-01-07 02:00\t0.5",
		].join("\n"),
	);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { "wind [north]": { "0": "0.1", "1": "0.2" } } },
	});
});

const ONE_COLUMN = csv(
	[
		"timestep,value",
		"2019-01-07 00:00,0.1",
		"2019-01-07 01:00,0.2",
		"2019-01-07 02:00,0.3",
	],
	"g2.csv",
);

async function storedValues() {
	await act(async () => draftsSettled());
	return (
		storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
			| {
					values?: Record<string, Record<string, Record<string, Float64Array>>>;
			  }
			| undefined
	)?.values;
}

test("a .csv of one column dropped on a page filtered to one component opens Load CSV for it, which loads it into the draft", async () => {
	// Arrange
	const { user } = await open(`${PAGE}&component=G2`);

	// Act
	dropOnWindow([ONE_COLUMN]);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for G2" }),
	);
	expect(await dialog.findByText("g2.csv")).toBeVisible();
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
	expect(
		Array.from((await storedValues())?.generators?.p_max_pu?.G2 ?? []),
	).toEqual([0.1, 0.2, 0.3]);
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("a .csv still being read when the tab becomes a reader and writes again opens nothing", async () => {
	// Arrange
	await open(`${PAGE}&component=G2`);
	let reading = false;
	let finishReading = () => {};
	const slow = csv(
		[
			"timestep,value",
			"2019-01-07 00:00,0.1",
			"2019-01-07 01:00,0.2",
			"2019-01-07 02:00,0.3",
		],
		"slow.csv",
	);
	const text = slow.text.bind(slow);
	Object.defineProperty(slow, "text", {
		value: () =>
			new Promise<string>((resolve) => {
				reading = true;
				finishReading = () => void text().then(resolve);
			}),
	});
	dropOnWindow([slow]);
	await waitFor(() => expect(reading).toBe(true));
	let giveBack = () => {};
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() =>
					new Promise<void>((resolve) => {
						giveBack = resolve;
					}),
			)
			.catch(() => undefined);
	});
	await screen.findByText("Editing in another tab");
	await act(async () => giveBack());
	await waitFor(() =>
		expect(screen.queryByText("Editing in another tab")).toBeNull(),
	);

	// Act
	await act(async () => finishReading());

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
	expect(screen.queryByRole("dialog", { name: /^Load / })).toBeNull();
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("a column whose read finishes after another tab took the network over opens nothing", async () => {
	// Arrange
	await open(`${PAGE}&component=G2`);
	const text = await ONE_COLUMN.text();
	let answer = () => {};
	const late = new File([text], ONE_COLUMN.name, { type: "text/csv" });
	late.text = () =>
		new Promise<string>((resolve) => {
			answer = () => resolve(text);
		});
	dropOnWindow([late]);

	// Act
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() => new Promise<void>(() => {}),
			)
			.catch(() => undefined);
	});
	await screen.findByText("Editing in another tab");
	await act(async () => answer());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("a column whose read finishes while the page is behind opens nothing, then or once the page catches up", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({
		initialLocation: `${PAGE}&component=G2`,
	});
	await screen.findByRole("grid", { name: "Values" });
	const text = await ONE_COLUMN.text();
	let answer = () => {};
	const late = new File([text], ONE_COLUMN.name, { type: "text/csv" });
	late.text = () =>
		new Promise<string>((resolve) => {
			answer = () => resolve(text);
		});
	dropOnWindow([late]);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["G1", "G2", "G3"].map(generator) },
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
		currentVersion: "v8",
	});
	await act(async () => queryClient.invalidateQueries());

	// Act
	await act(async () => answer());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: "v8",
			items: ["G1", "G2", "G3"].map(generator),
			total: 3,
			limit: null,
			offset: 0,
		})),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v8",
			series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		}),
	);
	await act(async () => queryClient.invalidateQueries());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
	expect(screen.queryByRole("dialog", { name: "Import p_max_pu" })).toBeNull();
});

test("a column whose read finishes once the page shows another type's component of the same name opens nothing", async () => {
	// Arrange
	const store = (name: string) =>
		({ component_type: "StorageUnit", name, bus: "Z1" }) as ComponentBody;
	arrange({
		fields: { generators: FIELDS, storage_units: FIELDS },
		rows: {
			generators: ["G1", "G2", "G3"].map(generator),
			storage_units: ["G2"].map(store),
		},
		series: {
			generators: { p_max_pu: { G2: 3, G3: 3 } },
			storage_units: { p_max_pu: { G2: 3 } },
		},
		timesteps: LABELS,
	});
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}&component=G2`,
	});
	await screen.findByRole("grid", { name: "Values" });
	const text = await ONE_COLUMN.text();
	let answer = () => {};
	const late = new File([text], ONE_COLUMN.name, { type: "text/csv" });
	late.text = () =>
		new Promise<string>((resolve) => {
			answer = () => resolve(text);
		});
	dropOnWindow([late]);
	await act(async () =>
		router.navigate({
			href: `${NETWORK}/components/storage_units/series?attribute=p_max_pu&component=G2`,
		}),
	);
	await screen.findByRole("grid", { name: "Values" });

	// Act
	await act(async () => answer());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

test("a bare column dropped on a page whose name filter matches one component opens Load CSV for it", async () => {
	// Arrange
	await open(`${PAGE}&name=G2`);

	// Act
	dropOnWindow([csv(["0.1", "0.2", "0.3"], "bare.csv")]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for G2" }),
	);
	expect(await dialog.findByText("bare.csv")).toBeVisible();
});

test("a .csv of several value columns dropped on a page filtered to one component opens Import a sheet", async () => {
	// Arrange
	await open(`${PAGE}&component=G2`);

	// Act
	dropOnWindow([SHEET]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByText("winter.csv")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

test("a .csv of one column dropped on a page showing several components opens Import a sheet", async () => {
	// Arrange
	await open();

	// Act
	dropOnWindow([ONE_COLUMN]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByText("g2.csv")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

test("a dropped column with a value that is not a number is refused by Load CSV, as in the panel", async () => {
	// Arrange
	await open(`${PAGE}&component=G2`);

	// Act
	dropOnWindow([
		csv(
			[
				"timestep,value",
				"2019-01-07 00:00,0.1",
				"2019-01-07 01:00,high",
				"2019-01-07 02:00,0.3",
			],
			"bad.csv",
		),
	]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for G2" }),
	);
	expect(
		await dialog.findByText("Row 3 holds no number in value."),
	).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Load into draft" }),
	).toBeDisabled();
	expect(await storedValues()).toBeUndefined();
});

test("a .csv of one column dropped on a component whose Load is off opens Import a sheet, which says why", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	await open(`${PAGE}&component=G2`);

	// Act
	dropOnWindow([ONE_COLUMN]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(await dialog.findByText("g2.csv")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

for (const heading of ["Hour", "utc_timestamp"])
	test(`a timed table whose times are headed ${heading} lands as cell edits, the times read by their content`, async () => {
		// Arrange
		const { user } = await open();
		await blur();

		// Act
		await user.paste(
			[
				`${heading}\tG2`,
				"2019-01-07 00:00\t0.1",
				"2019-01-07 01:00\t0.2",
				"2019-01-07 02:00\t0.5",
			].join("\n"),
		);

		// Assert
		expect(await storedSeries()).toEqual({
			generators: { p_max_pu: { G2: { "0": "0.1", "1": "0.2" } } },
		});
	});

test("a single headed column as long as the axis lands as cell edits, one value per timestep", async () => {
	// Arrange
	const { user } = await open();
	await blur();

	// Act
	await user.paste(["G2", "0.1", "0.2", "0.5"].join("\n"));

	// Assert
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.1", "1": "0.2" } } },
	});
});

test("a component whose name holds a time word takes a timed paste as cell edits", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["night time wind", "G2"].map(generator) },
		series: { generators: { p_max_pu: { "night time wind": 3, G2: 3 } } },
		timesteps: LABELS,
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("grid", { name: "Values" });
	await blur();

	// Act
	await user.paste(
		[
			"timestep\tnight time wind",
			"2019-01-07 00:00\t0.1",
			"2019-01-07 01:00\t0.2",
			"2019-01-07 02:00\t0.5",
		].join("\n"),
	);

	// Assert
	expect(await storedSeries()).toEqual({
		generators: { p_max_pu: { "night time wind": { "0": "0.1", "1": "0.2" } } },
	});
});

test("a column dropped on one component is put aside when the network moves to another version before the load", async () => {
	// Arrange
	const { queryClient } = await open(`${PAGE}&component=G2`);
	dropOnWindow([ONE_COLUMN]);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for G2" }),
	);
	await dialog.findByText("g2.csv");

	// Act
	const rows = ["G1", "G2", "G3"].map(generator);
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: "v8",
			items: rows,
			total: rows.length,
			limit: null,
			offset: 0,
		})),
	);
	await act(async () => queryClient.invalidateQueries());

	// Assert
	expect(await screen.findByText(CLEARED)).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});

const BUSES = `${NETWORK}/components/buses/series?attribute=p_max_pu`;

function withBuses() {
	arrange({
		fields: { generators: FIELDS, buses: FIELDS },
		rows: {
			generators: ["G1", "G2", "G3"].map(generator),
			buses: [{ component_type: "Bus", name: "Z1" } as ComponentBody],
		},
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
	});
}

// The overview and the rows both move to `version`.
function moveTo(version: string) {
	const rows = ["G1", "G2", "G3"].map(generator);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: rows },
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
		currentVersion: version,
	});
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: version,
			items: rows,
			total: rows.length,
			limit: null,
			offset: 0,
		})),
	);
}

const CLEARED =
	"The network moved to another version or time axis, so the file was cleared. Choose it again.";

function slowColumn() {
	const slow = csv(["0.9", "0.9", "0.9"], "slow.csv");
	let finish: (text: string) => void = () => {};
	Object.defineProperty(slow, "text", {
		value: () =>
			new Promise<string>((resolve) => {
				finish = resolve;
			}),
	});
	return { slow, finish: (text: string) => finish(text) };
}

test("an earlier drop whose read ends after a later drop's does not replace it", async () => {
	// Arrange
	await open(`${PAGE}&component=G2`);
	const { slow, finish } = slowColumn();
	dropOnWindow([slow]);
	dropOnWindow([ONE_COLUMN]);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for G2" }),
	);
	await dialog.findByText("g2.csv");

	// Act
	await act(async () => finish("0.9\n0.9\n0.9"));

	// Assert
	expect(dialog.getByText("g2.csv")).toBeVisible();
	expect(dialog.queryByText("slow.csv")).toBeNull();
});

test("a dropped column is put aside once the network reports another version, though the rows still read the old one", async () => {
	// Arrange
	const { queryClient } = await open(`${PAGE}&component=G2`);
	dropOnWindow([ONE_COLUMN]);
	await screen.findByRole("dialog", { name: "Load p_max_pu for G2" });

	// Act
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["G1", "G2", "G3"].map(generator) },
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
		currentVersion: "v8",
	});
	await act(async () => queryClient.invalidateQueries());

	// Assert
	expect(await screen.findByText(CLEARED)).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});

test("a column whose read ends after the network moves is put aside, not opened", async () => {
	// Arrange
	const { queryClient } = await open(`${PAGE}&component=G2`);
	const { slow, finish } = slowColumn();
	dropOnWindow([slow]);
	moveTo("v8");
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() =>
		expect(
			queryClient.getQueryData<{ version_id: string }>(
				getListComponentsQueryKey("gb", "zonal", "generators", {
					outputs: true,
				}),
			)?.version_id,
		).toBe("v8"),
	);

	// Act
	await act(async () => finish("0.9\n0.9\n0.9"));

	// Assert
	expect(await screen.findByText(CLEARED)).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

test("a dropped column is put aside without a word when the page moves to another type, and stays aside on the way back", async () => {
	// Arrange
	withBuses();
	const { router } = await open(`${PAGE}&component=G2`);
	dropOnWindow([ONE_COLUMN]);
	await screen.findByRole("dialog", { name: "Load p_max_pu for G2" });

	// Act
	await act(async () => router.history.push(BUSES));
	await screen.findByRole("grid", { name: "Values" });
	await act(async () => router.history.push(`${PAGE}&component=G2`));
	await screen.findByRole("grid", { name: "Values" });

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
	expect(screen.queryByText(CLEARED)).toBeNull();
});

test("a drop still being read when the page moves to another type and back does not open", async () => {
	// Arrange
	withBuses();
	const { user, router } = await open(`${PAGE}&component=G2`);
	// Load read once, so a dialog the read wrongly opens draws at once.
	dropOnWindow([ONE_COLUMN]);
	const first = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for G2" }),
	);
	await user.click(first.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
	const { slow, finish } = slowColumn();
	dropOnWindow([slow]);
	await act(async () => router.history.push(BUSES));
	await screen.findByRole("grid", { name: "Values" });
	await act(async () => router.history.push(`${PAGE}&component=G2`));
	await screen.findByRole("grid", { name: "Values" });

	// Act
	await act(async () => finish("0.9\n0.9\n0.9"));

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});
