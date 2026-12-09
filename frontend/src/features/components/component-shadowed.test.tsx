import type { QueryClient } from "@tanstack/react-query";
import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	clearSaved,
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	readDraftRecord,
	updateDraft,
} from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { cellOf, checkboxOf, findCellOf } from "@/test/grid-rows";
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

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 4,
	}),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const CREATED = {
	op: "create",
	type: "generators",
	name: "Z1 gas",
	id: "cg",
	body: { bus: "Z1", carrier: "tidal", p_nom: 5 },
};

const SAVED_Z1 = generator("Z1 gas", {
	bus: "Z1",
	carrier: "gas",
	p_nom: 1600,
});
const Z2 = generator("Z2 wind", { bus: "Z2", carrier: "wind", p_nom: 900 });

const TIMESTEPS = ["2019-01-07 00:00", "2019-01-07 01:00"];

const serve = (generators: ComponentBody[], series = {}) =>
	arrange({
		fields: { generators: FIELDS },
		rows: { generators },
		series,
		timesteps: TIMESTEPS,
	});

beforeEach(() => {
	localStorage.clear();
	serve([SAVED_Z1, Z2]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [CREATED],
		series: {},
	});
});

async function open() {
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await findCellOf("Z2 wind", "name");
	return rendered;
}

// The saved Z1 gas holds a series, so a Series panel that took it up would stay open.
function serveSavedZ1() {
	serve([SAVED_Z1, Z2], { generators: { p_max_pu: { "Z1 gas": 2 } } });
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: TIMESTEPS,
			series: { generators: { p_max_pu: { "Z1 gas": [0.5, 0.5] } } },
		})),
	);
}

// A save elsewhere brings a Z1 gas after the page has read the rows without one.
async function savedArrives(queryClient: QueryClient, expected = SHADOWED) {
	serveSavedZ1();
	await act(async () => queryClient.invalidateQueries());
	await shows(...expected);
}

const rowIdOf = (name: string) =>
	checkboxOf(name).closest("[row-id]")?.getAttribute("row-id");

async function discard() {
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Discard changes",
		}),
	);
}

async function settles() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: unknown[]; values?: Record<string, unknown> }
		| undefined;
}

function shownNames() {
	const at = (cell: HTMLElement) =>
		Number(cell.closest("[role=row]")?.getAttribute("aria-rowindex"));
	return screen
		.queryAllByRole("gridcell")
		.filter((cell) => cell.getAttribute("col-id") === "name")
		.sort((a, b) => at(a) - at(b))
		.map((cell) => cell.textContent);
}

const shows = (...names: string[]) =>
	waitFor(() => expect(shownNames()).toEqual(names));

const SHADOWED = ["Z2 wind", "Added in your draftZ1 gas"];

test("a saved row whose name a draft's create holds is left out, and the create shows in its place", async () => {
	// Act
	await open();

	// Assert
	await shows(...SHADOWED);
	expect(
		cellOf("Z1 gas", "name").closest("[row-id]")?.getAttribute("row-id"),
	).toBe("c:cg");
	expect(cellOf("Z1 gas", "carrier")).toHaveTextContent("tidal");
});

test("Edit… then Apply on the row writes the create, and adds no update", async () => {
	// Arrange
	await open();
	await shows(...SHADOWED);
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cellOf("Z1 gas", "p_nom"),
	});
	const menu = within(await screen.findByRole("menu"));

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Edit…" }));
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	const input = panel.getByLabelText("p_nom", {
		exact: false,
		selector: "input",
	});
	expect(input).toHaveValue("5");
	await userEvent.clear(input);
	await userEvent.type(input, "7");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{ ...CREATED, body: { ...CREATED.body, p_nom: 7 } },
		]),
	);
	await shows(...SHADOWED);
});

test("Add series on the row opens the create, the one row with that name", async () => {
	// Arrange
	await open();
	await shows(...SHADOWED);
	const add = screen.getAllByRole("button", {
		name: "Add series for p_max_pu of Z1 gas",
	});
	expect(add).toHaveLength(1);

	// Act
	await userEvent.click(add[0] as HTMLElement);

	// Assert
	const panel = within(await screen.findByRole("region", { name: "Z1 gas" }));
	await panel.findByRole("grid", { name: "Values of p_max_pu" });
	await shows(...SHADOWED);
	expect(cellOf("Z1 gas", "carrier")).toHaveTextContent("tidal");
});

test("a column filter counts and keeps the create alone", async () => {
	// Arrange
	await open();
	await shows(...SHADOWED);
	await userEvent.click(
		screen.getByRole("button", { name: /^Filter carrier\b/ }),
	);
	const popover = within(
		await screen.findByRole("dialog", { name: "Filter carrier" }),
	);
	expect(
		popover
			.getAllByRole("checkbox")
			.map((box) => box.closest("label")?.textContent),
	).toEqual(["Select all2", "tidal1", "wind1"]);

	// Act
	await userEvent.click(popover.getByRole("checkbox", { name: /^wind/ }));

	// Assert
	await shows("Added in your draftZ1 gas");
	expect(popover.getByText("1 of 2 rows")).toBeVisible();
});

test("a rename of the create shows the saved row again", async () => {
	// Arrange
	await open();
	await shows(...SHADOWED);

	// Act
	await userEvent.dblClick(cellOf("Z1 gas", "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z9 gas{Enter}");

	// Assert
	await waitFor(() =>
		expect([...shownNames()].sort()).toEqual([
			"Added in your draftZ9 gas",
			"Z1 gas",
			"Z2 wind",
		]),
	);
	expect(cellOf("Z1 gas", "carrier")).toHaveTextContent("gas");
});

test("a discard of the draft shows the saved row again", async () => {
	// Arrange
	await open();
	await shows(...SHADOWED);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Discard changes",
		}),
	);

	// Assert
	await shows("Z1 gas", "Z2 wind");
	expect(cellOf("Z1 gas", "carrier")).toHaveTextContent("gas");
});

test("a tick on the create stays off the saved row a discard shows again", async () => {
	// Arrange
	await open();
	await shows(...SHADOWED);
	await userEvent.click(checkboxOf("Z1 gas"));
	await waitFor(() => expect(checkboxOf("Z1 gas")).toBeChecked());

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Discard changes",
		}),
	);

	// Assert
	await shows("Z1 gas", "Z2 wind");
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});
	expect(checkboxOf("Z1 gas")).not.toBeChecked();
});

test("a tick on the create stays off a saved row of its name a re-read brings, when the draft is discarded", async () => {
	// Arrange
	serve([Z2]);
	const { queryClient } = await open();
	await shows(...SHADOWED);
	await userEvent.click(checkboxOf("Z1 gas"));
	await savedArrives(queryClient);
	await waitFor(() => expect(checkboxOf("Z1 gas")).toBeChecked());

	// Act
	await discard();

	// Assert
	await shows("Z1 gas", "Z2 wind");
	await settles();
	expect(checkboxOf("Z1 gas")).not.toBeChecked();
});

// A delete from this page clears every tick, so the create goes by a write from elsewhere,
// as another tab's delete or Undo makes.
test("a tick on the create stays off a saved row of its name a re-read brings, when another write takes the create out", async () => {
	// Arrange
	serve([Z2]);
	const { queryClient } = await open();
	await shows(...SHADOWED);
	await userEvent.click(checkboxOf("Z1 gas"));
	await savedArrives(queryClient);

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: draft.entries.filter((entry) => entry.op !== "create"),
		}));
	});

	// Assert
	await shows("Z1 gas", "Z2 wind");
	await settles();
	expect(checkboxOf("Z1 gas")).not.toBeChecked();
});

test("a Series panel open on the create closes when the draft is discarded, though a re-read brought a saved row of its name", async () => {
	// Arrange
	serve([Z2]);
	const { queryClient } = await open();
	await shows(...SHADOWED);
	await userEvent.click(
		screen.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);
	await screen.findByRole("region", { name: "Z1 gas" });
	await savedArrives(queryClient);

	// Act
	await discard();

	// Assert
	await shows("Z1 gas", "Z2 wind");
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull(),
	);
});

test("a Series panel open on the create closes when another write takes the create out, though a re-read brought a saved row of its name", async () => {
	// Arrange
	serve([Z2]);
	const { queryClient } = await open();
	await shows(...SHADOWED);
	await userEvent.click(
		screen.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);
	await screen.findByRole("region", { name: "Z1 gas" });
	await savedArrives(queryClient);

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: draft.entries.filter((entry) => entry.op !== "create"),
		}));
	});

	// Assert
	await shows("Z1 gas", "Z2 wind");
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull(),
	);
});

test("a tick and a Series panel on a create go over to its saved row when a save in another tab clears the draft before the rows land", async () => {
	// Arrange
	serve([Z2]);
	const { queryClient } = await open();
	await shows(...SHADOWED);
	await userEvent.click(checkboxOf("Z1 gas"));
	await userEvent.click(
		screen.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);
	await screen.findByRole("region", { name: "Z1 gas" });

	// Act
	await act(async () => {
		const saved = readDraftRecord("gb", "zonal");
		if (saved !== undefined) await clearSaved("gb", "zonal", saved);
	});
	await shows("Z2 wind");
	await settles();
	await savedArrives(queryClient, ["Z1 gas", "Z2 wind"]);

	// Assert
	await waitFor(() => expect(checkboxOf("Z1 gas")).toBeChecked());
	expect(rowIdOf("Z1 gas")).toBe("Z1 gas");
	expect(screen.getByRole("region", { name: "Z1 gas" })).toBeVisible();
});

test("a tick and a Series panel on a create that shadows a saved row stay off it when a failed save is followed by a discard", async () => {
	// Arrange
	serveSavedZ1();
	const failed = () => {
		throw HttpResponse.json(
			{ type: "/problems/internal", title: "Internal", status: 500 },
			{
				status: 500,
				headers: { "content-type": "application/problem+json" },
			},
		);
	};
	server.use(
		getEditComponentsWithJsonMockHandler(failed),
		getEditComponentsWithFormDataMockHandler(failed),
	);
	await open();
	await shows(...SHADOWED);
	await userEvent.click(checkboxOf("Z1 gas"));
	await userEvent.click(
		within(cellOf("Z1 gas", "p_max_pu")).getByRole("button", {
			name: /^Series · /,
		}),
	);
	await screen.findByRole("region", { name: "Z1 gas" });
	await userEvent.click(screen.getByRole("button", { name: "Save version" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
	await dialog.findByText(/failed|could not|couldn't/i);
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);

	// Act
	await discard();

	// Assert
	await shows("Z1 gas", "Z2 wind");
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull(),
	);
	await settles();
	expect(checkboxOf("Z1 gas")).not.toBeChecked();
});
