import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { axisFingerprint } from "@/features/drafts/series-draft";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const KEY = draftKey("gb", "zonal");

const TIMESTEPS = ["2019-01-01 00:00", "2019-01-01 01:00", "2019-01-01 02:00"];

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
	field("p_set", { group: "operation", required: true, series: "optional" }),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", p_nom: 900 }),
	generator("Z3 solar", { bus: "Z3", p_nom: 300, p_max_pu: 0.8 }),
];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
		timesteps: TIMESTEPS,
	});
});

function storeDraft(record: object) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		...record,
	});
}

const DRAFT_ONLY = {
	values: {
		generators: { p_max_pu: { "Z1 gas": new Float64Array(24).fill(0.5) } },
	},
};

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
}

const cell = (row: string, column: string) =>
	screen.getByTestId(gridTestId.cell(row, column));

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: unknown[] }
		| undefined;
}

test("a series only the draft holds shows its steps, marked as a draft edit over the saved value", async () => {
	// Arrange
	storeDraft(DRAFT_ONLY);

	// Act
	await open();

	// Assert
	const held = cell("Z1 gas", "p_max_pu");
	expect(held).toHaveTextContent("24 steps");
	expect(within(held).getByText("Edited in your draft")).toBeInTheDocument();
	expect(within(held).getByTitle("Draft · saved value 1")).toBeVisible();
	expect(
		within(cell("Z2 wind", "p_max_pu")).queryByText("Edited in your draft"),
	).toBeNull();
	expect((await axe.run(held)).violations).toEqual([]);
});

test("a series only the draft holds shows as an amber chip, and a saved series as a plain one", async () => {
	// Arrange
	storeDraft(DRAFT_ONLY);

	// Act
	await open();

	// Assert
	const chipIn = (row: string) =>
		within(cell(row, "p_max_pu")).getByText(/^[\d,]+ steps?$/).parentElement;
	expect(chipIn("Z1 gas")).toHaveClass("border-warning", "bg-warning/10");
	expect(chipIn("Z2 wind")).toHaveClass("border-border-strong");
	expect(chipIn("Z2 wind")).not.toHaveClass("border-warning");
});

test("a required field a draft-created component holds only as a series shows the series, not a missing value", async () => {
	// Arrange
	storeDraft({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "New gen",
				id: "gen-1",
				body: { bus: "Z1" },
			},
		],
		values: {
			generators: { p_set: { "New gen": new Float64Array(24).fill(5) } },
		},
	});

	// Act
	await open();

	// Assert
	const held = cell("New gen", "p_set");
	expect(held).toHaveTextContent("24 steps");
	expect(held).not.toHaveTextContent("—");
});

test("a series only the draft holds offers no Revert, which only takes back component edits", async () => {
	// Arrange
	storeDraft(DRAFT_ONLY);

	// Act
	await open();

	// Assert
	expect(
		within(cell("Z1 gas", "p_max_pu")).queryByRole("button", {
			name: /^Revert/,
		}),
	).toBeNull();
});

test("a series only the draft holds as typed cells counts the network's timesteps", async () => {
	// Arrange
	storeDraft({
		series: { generators: { p_max_pu: { "Z3 solar": { "0": "0.5" } } } },
	});

	// Act
	await open();

	// Assert
	const held = cell("Z3 solar", "p_max_pu");
	expect(held).toHaveTextContent("3 steps");
	expect(within(held).getByTitle("Draft · saved value 0.8")).toBeVisible();
});

test("a series only the draft holds as typed cells counts its series base's time axis", async () => {
	// Arrange
	storeDraft({
		series: { generators: { p_max_pu: { "Z3 solar": { "0": "0.5" } } } },
		seriesBaseAxis: { count: 5, first: "a", last: "e", digest: "x" },
	});

	// Act
	await open();

	// Assert
	expect(cell("Z3 solar", "p_max_pu")).toHaveTextContent("5 steps");
});

test("a series only the draft holds as typed cells, on a version the network has moved past, shows no count and opens no editor", async () => {
	// Arrange
	storeDraft({
		baseVersion: "v6",
		series: { generators: { p_max_pu: { "Z3 solar": { "0": "0.5" } } } },
	});
	await open();
	const held = cell("Z3 solar", "p_max_pu");

	// Act
	await userEvent.dblClick(held);

	// Assert
	expect(held).toHaveTextContent("Series");
	expect(held).not.toHaveTextContent(/step/);
	expect(
		screen.queryByRole("textbox", { name: "P max pu of Z3 solar" }),
	).toBeNull();
});

test("a series only the draft holds opens no editor and takes no typed value", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft(DRAFT_ONLY);
	await open();

	// Act
	await user.dblClick(cell("Z1 gas", "p_max_pu"));
	const opened = screen.queryByRole("textbox", { name: "P max pu of Z1 gas" });
	await user.click(cell("Z1 gas", "p_max_pu"));
	await user.keyboard("0.5{Enter}");

	// Assert
	expect(opened).toBeNull();
	expect(
		screen.queryByRole("textbox", { name: "P max pu of Z1 gas" }),
	).toBeNull();
	expect((await stored())?.entries).toEqual([]);
	expect(cell("Z1 gas", "p_max_pu")).toHaveTextContent("24 steps");
});

test("a paste over a series only the draft holds writes nothing there, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft(DRAFT_ONLY);
	await open();
	await user.click(cell("Z1 gas", "p_max_pu"));

	// Act
	await user.paste("0.5");

	// Assert
	expect(await screen.findByText("p_max_pu is a series")).toBeVisible();
	expect((await stored())?.entries).toEqual([]);
	expect(cell("Z1 gas", "p_max_pu")).toHaveTextContent("24 steps");
});

test("Delete removes a series only the draft holds without marking it removed, and removes a saved one with a marker", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft(DRAFT_ONLY);
	await open();
	await user.click(cell("Z1 gas", "p_max_pu"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await screen.findByText("Removed 2 series")).toBeVisible();
	const record = (await stored()) as {
		values?: object;
		seriesRemoved?: object;
	};
	expect(record.seriesRemoved).toEqual({
		generators: { p_max_pu: { "Z2 wind": true } },
	});
	expect(JSON.stringify(record.values ?? {})).not.toContain("Z1 gas");
});

test("Delete removes no series from a draft on another time axis, and says why", async () => {
	// Arrange
	const user = userEvent.setup();
	storeDraft({
		series: { generators: { p_max_pu: { "Z3 solar": { "0": "0.5" } } } },
		seriesBaseAxis: axisFingerprint(["a", "b"]),
	});
	await open();
	await user.click(cell("Z2 wind", "p_max_pu"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(
		await screen.findByText(
			"Changes are off: the draft rests on another version or time axis. Save or discard the draft first.",
		),
	).toBeVisible();
	expect(
		((await stored()) as { seriesRemoved?: object } | undefined)?.seriesRemoved,
	).toBeUndefined();
});

test("Delete removes no series while the time axis cannot be read, and says why", async () => {
	// Arrange
	const user = userEvent.setup();
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw HttpResponse.json({ title: "Down" }, { status: 500 });
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v7",
				status: "not_run",
				timesteps: TIMESTEPS,
				component_counts: { generators: GENERATORS.length },
				derived_values: [],
				results_run_id: null,
				constraints: [],
			});
		}),
	);
	await open();
	await user.click(cell("Z2 wind", "p_max_pu"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(
		await screen.findByText(
			"The series were not removed: the time axis could not be read.",
		),
	).toBeVisible();
	expect(cell("Z2 wind", "p_max_pu")).toHaveTextContent("24 steps");
});

test("an import leaves the cell of a series only the draft holds as it is", async () => {
	// Arrange
	storeDraft(DRAFT_ONLY);
	await open();
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import CSV…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import generators" }),
	);
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (input === null) throw new Error("No file input");

	// Act
	await userEvent.upload(
		input,
		new File(["name,p_nom,p_max_pu\nZ1 gas,1800,0.5\n"], "gen.csv", {
			type: "text/csv",
		}),
	);

	// Assert
	expect(
		await dialog.findByText("p_max_pu: 1 series cell is left as it is."),
	).toBeVisible();
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 generator" }),
	);
	expect((await stored())?.entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "Z1 gas",
			patch: { p_nom: 1800 },
			before: { p_nom: 1600 },
		},
	]);
});

test("the version chip counts a series only the draft holds and one it removes", async () => {
	// Arrange
	storeDraft({
		...DRAFT_ONLY,
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});

	// Act
	await open();

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "V3 · Draft · 2 changes, open versions",
		}),
	).toHaveTextContent("V3 · Draft · 2 changes");
});

test("Changed counts and shows the rows whose only change is a series the draft adds or removes", async () => {
	// Arrange
	storeDraft({
		...DRAFT_ONLY,
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Changed · 2" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Z3 solar", "name")),
		).toBeNull(),
	);
	expect(cell("Z1 gas", "name")).toBeVisible();
	expect(cell("Z2 wind", "name")).toBeVisible();
});
