import type { QueryClient } from "@tanstack/react-query";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
} from "@/features/components/utils";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
} from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import {
	abortIndexedDbCommits,
	deleteInIndexedDb,
	heldIndexedDbRequests,
	holdIndexedDbReads,
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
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

const BUSES = [
	{ component_type: "Bus", name: "Z1", v_nom: 400 },
	{ component_type: "Bus", name: "Z2", v_nom: 400 },
	{ component_type: "Bus", name: "Z3", v_nom: 275 },
] as ComponentBody[];

const BUS_FIELDS: FieldDescription[] = [
	field("v_nom", { unit: "kV", default: 1, rank: 1 }),
];

// A Shape's idx names a component of the type its `component` field holds.
const SHAPE_FIELDS: FieldDescription[] = [
	field("component", { value_type: "string", rank: 1 }),
	{
		...field("idx", { value_type: "string", rank: 2 }),
		references: {
			kind: "component",
			component_types: [],
			type_from_field: "component",
			component_type: null,
			strength: null,
			also_catalogue: false,
		},
	},
];

const SHAPES = [
	{ component_type: "Shape", name: "S-line", component: "Line", idx: "L1" },
	{ component_type: "Shape", name: "S-bus", component: "Bus", idx: "Z1" },
] as ComponentBody[];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { buses: BUS_FIELDS, shapes: SHAPE_FIELDS },
		rows: { buses: BUSES, shapes: SHAPES },
		referencedBy: {
			buses: [
				{ component_type: "Generator", field: "bus", pattern: null },
				{ component_type: "Link", field: "bus", pattern: "^bus\\d+$" },
				{ component_type: "Shape", field: "idx", pattern: null },
			],
		},
	});
});

async function open(type = "buses", first = "Z1", search = "") {
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/${type}${search}`,
	});
	await screen.findByTestId(
		gridTestId.cell(first, "name"),
		{},
		{ timeout: 5000 },
	);
	// A query that answers later rebuilds the edit scope, which closes an open editor.
	await waitFor(() => expect(rendered.queryClient.isFetching()).toBe(0), {
		timeout: 5000,
	});
	return rendered;
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

const marked = (row: string, column: string) =>
	cell(row, column).querySelector("[data-drafted]") !== null;

async function rename(row: string, to: string) {
	await userEvent.dblClick(cell(row, "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, `${to}{Enter}`);
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

async function storedBecomes(expected: object) {
	await waitFor(async () => expect(await stored()).toMatchObject(expected));
}

// Each entry's fields as given, compared whole, so a pin left in a patch fails.
async function entriesBecome(expected: object[]) {
	await waitFor(async () =>
		expect(
			((await stored()) as { entries?: unknown[] } | undefined)?.entries,
		).toEqual(expected.map((each) => expect.objectContaining(each))),
	);
}

async function retype(row: string, to: string) {
	await userEvent.dblClick(cell(row, "component"));
	const input = await screen.findByRole("textbox", {
		name: `Component of ${row}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${to}{Enter}`);
}

const SHAPE_ROWS = "*/projects/:project/networks/:name/components/shapes";

let openHeldRead = () => {};

// Runs before setup's afterEach, which waits for every rename to settle: a test that
// fails before it answers the held read would otherwise time out that hook.
afterEach(() => {
	openHeldRead();
	openHeldRead = () => {};
});

// The saved Shapes at v7 are read only once the returned function runs, which resolves
// when that read has answered and every rename waiting on it has settled.
function holdShapeRows() {
	const gate = new Promise<void>((resolve) => {
		openHeldRead = resolve;
	});
	server.use(
		http.get(SHAPE_ROWS, async () => {
			await gate;
		}),
	);
	return async (queryClient: QueryClient) => {
		openHeldRead();
		await waitFor(
			() =>
				expect(
					queryClient.getQueryState(
						componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
					)?.status,
				).toBe("success"),
			{ timeout: 5000 },
		);
		await act(() => draftsSettled());
	};
}

const anotherTab = (record: object | undefined) => {
	if (record === undefined) deleteInIndexedDb("conductor", DRAFT_STORE, KEY);
	else storeInIndexedDb("conductor", DRAFT_STORE, KEY, record);
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(KEY);
	channel.close();
};

// The framework's types are read again after the page has drawn, and never answer.
async function holdTypes(queryClient: QueryClient) {
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await delay("infinite");
			throw new Error("never answered");
		}),
	);
	// The query tells the page on a timer, so the page draws without the types only after.
	await act(async () => {
		void queryClient.resetQueries({
			queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

// A drafted Shape whose patch names Z3 but not its type, which only its saved row holds.
const SHAPE_NAMING_Z3 = {
	op: "update",
	type: "shapes",
	name: "S-bus",
	patch: { idx: "Z3" },
	before: { idx: "Z1" },
};

const renamed = (from: string, to: string) => ({
	op: "update",
	type: "buses",
	name: from,
	patch: { name: to },
	before: { name: from },
});

test("renaming a component shows the new name and marks it as changed", async () => {
	// Arrange
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	expect(marked("Z3", "name")).toBe(true);
	expect(
		within(cell("Z3", "name")).getByTitle("Draft · saved value Z3"),
	).toBeVisible();
	expect(marked("Z1", "name")).toBe(false);
	await storedBecomes({ entries: [renamed("Z3", "Z9")] });
});

test("a rename changes the references to it in the draft's other entries", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z3" },
				before: { bus: "Z1" },
			},
			{
				op: "create",
				type: "generators",
				name: "Z3 solar",
				body: { bus: "Z3", carrier: "Z3" },
			},
			{
				op: "create",
				type: "links",
				name: "Z2-Z3",
				body: { bus0: "Z2", bus1: "Z3" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	await storedBecomes({
		entries: [
			{ op: "update", name: "Z1 gas", patch: { bus: "Z9" } },
			{ op: "create", name: "Z3 solar", body: { bus: "Z9", carrier: "Z3" } },
			{ op: "create", name: "Z2-Z3", body: { bus0: "Z2", bus1: "Z9" } },
			renamed("Z3", "Z9"),
		],
	});
});

test("a reference a Revert of the name takes back to its saved value leaves the draft", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			renamed("Z1", "Z5"),
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z5" },
				before: { bus: "Z1" },
			},
		],
		series: {},
	});
	await open();
	await waitFor(() => expect(cell("Z1", "name")).toHaveTextContent("Z5"));

	// Act
	await userEvent.click(
		within(cell("Z1", "name")).getByRole("button", {
			name: "Revert Name of Z1",
		}),
	);

	// Assert
	await waitFor(() => expect(cell("Z1", "name")).toHaveTextContent("Z1"));
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("a reference a rename takes to its saved value, which named another component, stays for a Revert", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z3" },
				before: { bus: "Z9" },
			},
		],
		series: {},
	});
	await open();
	await rename("Z3", "Z9");
	await storedBecomes({
		entries: [{ name: "Z1 gas", patch: { bus: "Z9" } }, renamed("Z3", "Z9")],
	});

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	await storedBecomes({
		entries: [{ name: "Z1 gas", patch: { bus: "Z3" }, before: { bus: "Z9" } }],
	});
});

test("a Revert of one name leaves a reference another rename kept for its own Revert", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			renamed("Z1", "Z5"),
			{
				op: "update",
				type: "links",
				name: "Z1-Z3",
				patch: { bus0: "Z3", bus1: "Z5" },
				before: { bus0: "Z9", bus1: "Z1" },
			},
		],
		series: {},
	});
	await open();
	await waitFor(() => expect(cell("Z1", "name")).toHaveTextContent("Z5"));
	await rename("Z3", "Z9");
	await storedBecomes({
		entries: [
			renamed("Z1", "Z5"),
			{ name: "Z1-Z3", patch: { bus0: "Z9", bus1: "Z5" } },
			renamed("Z3", "Z9"),
		],
	});
	await userEvent.click(
		within(cell("Z1", "name")).getByRole("button", {
			name: "Revert Name of Z1",
		}),
	);
	await storedBecomes({
		entries: [
			{ name: "Z1-Z3", patch: { bus0: "Z9" }, before: { bus0: "Z9" } },
			renamed("Z3", "Z9"),
		],
	});

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	await storedBecomes({
		entries: [{ name: "Z1-Z3", patch: { bus0: "Z3" }, before: { bus0: "Z9" } }],
	});
});

test("a Shape's idx a rename takes to its saved value, under another type, stays for a Revert", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S-line",
				patch: { component: "Bus", idx: "Z3" },
				before: { component: "Line", idx: "L1" },
			},
		],
		series: {},
	});
	await open();
	await rename("Z3", "L1");
	await storedBecomes({
		entries: [
			{ name: "S-line", patch: { component: "Bus", idx: "L1" } },
			renamed("Z3", "L1"),
		],
	});

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	await storedBecomes({
		entries: [{ name: "S-line", patch: { component: "Bus", idx: "Z3" } }],
	});
});

test("a Shape's idx a Revert takes back to its saved value, under another type, stays", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			renamed("Z3", "Z5"),
			{
				op: "update",
				type: "shapes",
				name: "S-line-z3",
				patch: { component: "Bus", idx: "Z5" },
				before: { component: "Line", idx: "Z3" },
			},
		],
		series: {},
	});
	await open();
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z5"));

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	await storedBecomes({
		entries: [{ name: "S-line-z3", patch: { component: "Bus", idx: "Z3" } }],
	});
});

test("a rename follows a Shape whose patch retargets only its type onto the renamed one, and a Revert takes it back", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			buses: BUSES,
			shapes: [
				...SHAPES,
				{
					component_type: "Shape",
					name: "S-line-z3",
					component: "Line",
					idx: "Z3",
				},
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S-line-z3",
				patch: { component: "Bus" },
				before: { component: "Line" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	await storedBecomes({
		entries: [
			{
				name: "S-line-z3",
				patch: { component: "Bus", idx: "Z9" },
				before: { component: "Line", idx: "Z3" },
			},
			renamed("Z3", "Z9"),
		],
	});
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);
	await entriesBecome([
		{
			name: "S-line-z3",
			patch: { component: "Bus" },
			before: { component: "Line" },
		},
	]);
});

test("a rename holds a Shape whose patch retargets only its type away from the renamed one, and a Revert lets it go", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S-bus",
				patch: { component: "Line" },
				before: { component: "Bus" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await rename("Z1", "Z8");

	// Assert
	await storedBecomes({
		entries: [
			{
				name: "S-bus",
				patch: { component: "Line", idx: "Z1" },
				before: { component: "Bus", idx: "Z1" },
			},
			renamed("Z1", "Z8"),
		],
	});
	await userEvent.click(
		within(cell("Z1", "name")).getByRole("button", {
			name: "Revert Name of Z1",
		}),
	);
	await entriesBecome([
		{
			name: "S-bus",
			patch: { component: "Line" },
			before: { component: "Bus" },
		},
	]);
});

const S_BUS_ON_LINE_PINNED = {
	op: "update",
	type: "shapes",
	name: "S-bus",
	patch: { component: "Line", idx: "Z1" },
	before: { component: "Bus", idx: "Z1" },
};

async function retypeAfterRename() {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [renamed("Z1", "Z8")],
		series: {},
	});
	const rendered = await open("shapes", "S-line");
	await retype("S-bus", "Line");
	await entriesBecome([renamed("Z1", "Z8"), S_BUS_ON_LINE_PINNED]);
	return rendered;
}

test("a Shape retyped off a type after a rename there holds its idx", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [renamed("Z1", "Z8")],
		series: {},
	});
	await open("shapes", "S-line");

	// Act
	await retype("S-bus", "Line");

	// Assert
	await entriesBecome([renamed("Z1", "Z8"), S_BUS_ON_LINE_PINNED]);
});

test("a Revert of an idx a rename holds keeps it held", async () => {
	// Arrange
	await retypeAfterRename();

	// Act
	await userEvent.click(
		within(cell("S-bus", "idx")).getByRole("button", {
			name: "Revert Idx of S-bus",
		}),
	);

	// Assert
	await act(() => draftsSettled());
	await entriesBecome([renamed("Z1", "Z8"), S_BUS_ON_LINE_PINNED]);
});

test("a Revert of the type lets go of the idx a rename held", async () => {
	// Arrange
	await retypeAfterRename();

	// Act
	await userEvent.click(
		within(cell("S-bus", "component")).getByRole("button", {
			name: "Revert Component of S-bus",
		}),
	);

	// Assert
	await entriesBecome([renamed("Z1", "Z8")]);
});

test("a Revert of the name lets go of the idx a retype held", async () => {
	// Arrange
	const { router } = await retypeAfterRename();
	await act(() => router.navigate({ href: `${NETWORK}/components/buses` }));
	await screen.findByTestId(gridTestId.cell("Z1", "name"));

	// Act
	await userEvent.click(
		within(cell("Z1", "name")).getByRole("button", {
			name: "Revert Name of Z1",
		}),
	);

	// Assert
	await entriesBecome([
		{
			name: "S-bus",
			patch: { component: "Line" },
			before: { component: "Bus" },
		},
	]);
});

test("an idx the user sets over a pin stays theirs through a Revert of the name", async () => {
	// Arrange
	const { router } = await retypeAfterRename();
	await userEvent.dblClick(cell("S-bus", "idx"));
	const input = await screen.findByRole("textbox", { name: "Idx of S-bus" });
	await userEvent.clear(input);
	await userEvent.type(input, "L1{Enter}");
	const theirs = {
		name: "S-bus",
		patch: { component: "Line", idx: "L1" },
		before: { component: "Bus", idx: "Z1" },
	};
	await entriesBecome([renamed("Z1", "Z8"), theirs]);
	await act(() => router.navigate({ href: `${NETWORK}/components/buses` }));
	await screen.findByTestId(gridTestId.cell("Z1", "name"));

	// Act
	await userEvent.click(
		within(cell("Z1", "name")).getByRole("button", {
			name: "Revert Name of Z1",
		}),
	);

	// Assert
	await waitFor(() => expect(cell("Z1", "name")).toHaveTextContent("Z1"));
	await entriesBecome([theirs]);
});

async function openPinnedWhileTypesHeld() {
	arrange({
		fields: {
			buses: BUS_FIELDS,
			shapes: [...SHAPE_FIELDS, field("weight", { rank: 3 })],
		},
		rows: { buses: BUSES, shapes: SHAPES },
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [renamed("Z1", "Z8"), { ...S_BUS_ON_LINE_PINNED, pins: ["idx"] }],
		series: {},
	});
	const { queryClient } = await open("shapes", "S-line");
	await holdTypes(queryClient);
}

test("an edit to a pinned Shape while the framework's types are read keeps its pin", async () => {
	// Arrange
	await openPinnedWhileTypesHeld();

	// Act
	await userEvent.dblClick(cell("S-bus", "weight"));
	const input = await screen.findByRole("textbox", {
		name: "Weight of S-bus",
	});
	await userEvent.type(input, "2{Enter}");

	// Assert
	await entriesBecome([
		renamed("Z1", "Z8"),
		{
			name: "S-bus",
			patch: { component: "Line", idx: "Z1", weight: 2 },
			before: { component: "Bus", idx: "Z1", weight: null },
			pins: ["idx"],
		},
	]);
});

test("a Revert of a pinned idx while the framework's types are read keeps its pin", async () => {
	// Arrange
	await openPinnedWhileTypesHeld();

	// Act
	await userEvent.click(
		within(cell("S-bus", "idx")).getByRole("button", {
			name: "Revert Idx of S-bus",
		}),
	);

	// Assert
	await act(() => draftsSettled());
	await entriesBecome([
		renamed("Z1", "Z8"),
		{ ...S_BUS_ON_LINE_PINNED, pins: ["idx"] },
	]);
	expect(cell("S-bus", "idx")).toHaveTextContent("Z1");
});

test("a Shape retyped onto a type after a rename there follows it", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			buses: BUSES,
			shapes: [
				...SHAPES,
				{
					component_type: "Shape",
					name: "S-line-z3",
					component: "Line",
					idx: "Z3",
				},
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [renamed("Z3", "Z9")],
		series: {},
	});
	await open("shapes", "S-line");

	// Act
	await retype("S-line-z3", "Bus");

	// Assert
	await entriesBecome([
		renamed("Z3", "Z9"),
		{
			name: "S-line-z3",
			patch: { component: "Bus", idx: "Z9" },
			before: { component: "Line", idx: "Z3" },
		},
	]);
});

test("a rename survives a reload", async () => {
	// Arrange
	const first = await open();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	await stored();
	first.unmount();
	forgetLoadedDrafts();

	// Act
	await open();

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	expect(marked("Z3", "name")).toBe(true);
});

test("Undo takes a rename back", async () => {
	// Arrange
	await open();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
	expect(marked("Z3", "name")).toBe(false);
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("a renamed name's Revert puts the saved name back", async () => {
	// Arrange
	await open();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("a renamed name's Revert takes the references to it back too", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z3" },
				before: { bus: "Z1" },
			},
		],
		series: {},
	});
	await open();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
	await storedBecomes({
		entries: [{ op: "update", name: "Z1 gas", patch: { bus: "Z3" } }],
	});
});

test("a name already in use is refused with its reason", async () => {
	// Arrange
	await open();

	// Act
	await rename("Z3", "Z2");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Z2 is already in use.",
	);
	expect(await stored()).toBeUndefined();
});

test("a name another rename gave up stays taken until the save", async () => {
	// Arrange
	await open();
	await rename("Z3", "Z9");
	await storedBecomes({ entries: [renamed("Z3", "Z9")] });

	// Act
	await rename("Z1", "Z3");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Z3 is already in use.",
	);
});

test("an empty name is refused with its reason", async () => {
	// Arrange
	await open();

	// Act
	await rename("Z3", " ");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"A name is required.",
	);
	expect(await stored()).toBeUndefined();
});

test("a rename follows a Shape's idx only where its component names the renamed type", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S-line",
				patch: { idx: "Z3" },
				before: { idx: "L1" },
			},
			{
				op: "update",
				type: "shapes",
				name: "S-bus",
				patch: { idx: "Z3" },
				before: { idx: "Z1" },
			},
			{
				op: "create",
				type: "shapes",
				name: "S-new-line",
				body: { component: "Line", idx: "Z3" },
			},
			{
				op: "create",
				type: "shapes",
				name: "S-new-bus",
				body: { component: "Bus", idx: "Z3" },
			},
			{
				op: "create",
				type: "shapes",
				name: "S-padded-bus",
				body: { component: " bus ", idx: "Z3" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	await storedBecomes({
		entries: [
			{ name: "S-line", patch: { idx: "Z3" } },
			{ name: "S-bus", patch: { idx: "Z9" } },
			{ name: "S-new-line", body: { idx: "Z3" } },
			{ name: "S-new-bus", body: { idx: "Z9" } },
			{ name: "S-padded-bus", body: { idx: "Z9" } },
			renamed("Z3", "Z9"),
		],
	});
});

test("a Shape's idx, whose type its component field names, takes a typed value", async () => {
	// Arrange
	await open("shapes", "S-line");

	// Act
	await userEvent.dblClick(cell("S-line", "idx"));
	const input = await screen.findByRole("textbox", { name: "Idx of S-line" });
	await userEvent.clear(input);
	await userEvent.type(input, "L2{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S-line",
				patch: { idx: "L2" },
				before: { idx: "L1" },
			},
		],
	});
});

test("a rename another tab's rename took the name from is refused as a conflict", async () => {
	// Arrange
	await open();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [renamed("Z1", "Z9")],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await rename("Z3", "Z9");

	// Assert
	expect(
		await screen.findByText(
			"Z9 is already in use, so the rename of Z3 was not kept.",
		),
	).toBeVisible();
	await storedBecomes({ entries: [renamed("Z1", "Z9")] });
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
});

test("Enter on a renamed name opens its editor with the draft's name", async () => {
	// Arrange
	await open();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	const user = userEvent.setup();
	await user.click(cell("Z3", "name"));

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue(
		"Z9",
	);
	await storedBecomes({ entries: [renamed("Z3", "Z9")] });
});

test("renaming a component the draft adds takes the creates that name it along", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "Z4", body: { v_nom: 132 } },
			{ op: "create", type: "generators", name: "G4", body: { bus: "Z4" } },
		],
		series: {},
	});
	await open();
	await waitFor(() => expect(cell("Z4", "name")).toHaveTextContent("Z4"));

	// Act
	await rename("Z4", "Z5");

	// Assert
	await storedBecomes({
		entries: [
			{ op: "create", type: "buses", name: "Z5", body: { v_nom: 132 } },
			{ op: "create", type: "generators", name: "G4", body: { bus: "Z5" } },
		],
	});
});

test.each([".", ".."])(
	"the name %s is refused with its reason",
	async (name) => {
		// Arrange
		await open();

		// Act
		await rename("Z3", name);

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			`A component cannot be named ${name}.`,
		);
		expect(await stored()).toBeUndefined();
	},
);

test("a row the draft deletes opens no name editor", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "Z2",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();

	// Act
	await userEvent.dblClick(cell("Z2", "name"));

	// Assert
	expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
});

test("an earlier version reads no referring type's description", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS, shapes: SHAPE_FIELDS },
		rows: { buses: BUSES, shapes: SHAPES },
		versionRows: { buses: BUSES },
		referencedBy: {
			buses: [
				{ component_type: "Generator", field: "bus", pattern: null },
				{ component_type: "Link", field: "bus", pattern: "^bus\\d+$" },
				{ component_type: "Shape", field: "idx", pattern: null },
			],
		},
	});
	const read = new Set<string>();
	server.use(
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) => {
			read.add(String(params.type));
			return undefined;
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/buses`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1", "name"),
		{},
		{ timeout: 5000 },
	);
	await act(() => draftsSettled());

	// Assert
	expect([...read]).toContain("buses");
	expect(
		[...read].filter((each) =>
			["generators", "links", "shapes"].includes(each),
		),
	).toEqual([]);
});

test("the current version reads each referring type's description up front, so a rename is in the draft at once while a later read is slow", async () => {
	// Arrange
	const read = new Set<string>();
	let slow = false;
	server.use(
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) => {
			read.add(String(params.type));
			return slow ? delay("infinite") : undefined;
		}),
	);
	await open();
	await waitFor(() =>
		expect([...read]).toEqual(
			expect.arrayContaining(["generators", "links", "shapes"]),
		),
	);
	slow = true;

	// Act
	await rename("Z3", "Z9");

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	await storedBecomes({ entries: [renamed("Z3", "Z9")] });
});

test.each(["failing", "held"])(
	"a rename from an empty draft lands at once while a referrer's description is %s",
	async (state) => {
		// Arrange
		const { queryClient } = await open();
		const gate = new Promise<void>((resolve) => {
			openHeldRead = resolve;
		});
		server.use(
			http.get(
				"*/frameworks/:framework/component-types/:type",
				async ({ params }) => {
					if (params.type !== "generators") return undefined;
					if (state === "failing")
						return HttpResponse.json({}, { status: 500 });
					await gate;
					return undefined;
				},
			),
		);
		queryClient.removeQueries({
			queryKey: componentTypeQueryOptions("pypsa", "generators").queryKey,
		});

		// Act
		await rename("Z3", "Z9");

		// Assert
		await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
		await waitFor(() =>
			expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
				entries: [renamed("Z3", "Z9")],
			}),
		);
		expect(
			screen.queryByText("The components that name it could not be read."),
		).toBeNull();
	},
);

test("a rename replayed on another tab's draft that names it in another field reads that field first", async () => {
	// Arrange
	await open();
	const release = holdIndexedDbReads();
	await rename("Z3", "Z9");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z3" },
				before: { bus: "Z1" },
			},
		],
		series: {},
		stamp: "another-tab",
	});

	// Act
	release();

	// Assert
	await storedBecomes({
		entries: [{ name: "Z1 gas", patch: { bus: "Z9" } }, renamed("Z3", "Z9")],
	});
});

const DISCARDED =
	"The draft was discarded or replaced while the components that name it were read.";

test("a rename that waits on a read is refused by a Discard", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined(),
	);

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText("Couldn't rename Z3.")).toBeVisible();
	expect(screen.getByText(DISCARDED)).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

async function discardHeld(failing: boolean) {
	const release = holdIndexedDbWrites();
	const stop = abortIndexedDbCommits();
	if (!failing) stop();
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	stop();
	return release;
}

test("a rename whose read answers while a Discard is stored applies once the Discard is refused", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const release = await discardHeld(true);

	// Act
	const answered = answer(queryClient);
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	release();
	await answered;

	// Assert
	expect(
		await screen.findByText(
			"The draft could not be discarded. It is still in this browser.",
		),
	).toBeVisible();
	expect(screen.queryByText(DISCARDED)).toBeNull();
	expect(await stored()).toMatchObject({
		entries: [{ name: "S-bus", patch: { idx: "Z9" } }, renamed("Z3", "Z9")],
	});
});

test("a rename whose read answers while a Discard is stored is refused once the Discard lands", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const release = await discardHeld(false);

	// Act
	const answered = answer(queryClient);
	await waitFor(() =>
		expect(
			queryClient.getQueryState(
				componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
			)?.status,
		).toBe("success"),
	);
	release();
	await answered;

	// Assert
	expect(await screen.findByText(DISCARDED)).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a rename that waits on a read is refused by a Discard in another tab", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	anotherTab(undefined);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Discard" })).toBeNull(),
	);

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText(DISCARDED)).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a rename that waits on a read writes nothing back once another tab discards over a refused write", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			SHAPE_NAMING_Z3,
			{
				op: "update",
				type: "buses",
				name: "Z2",
				patch: { v_nom: 132 },
				before: { v_nom: 400 },
			},
		],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const stop = abortIndexedDbCommits();
	await userEvent.click(
		within(cell("Z2", "v_nom")).getByRole("button", {
			name: "Revert V nom of Z2",
		}),
	);
	expect(
		await screen.findByText("This browser would not store your draft."),
	).toBeVisible();
	stop();
	anotherTab(undefined);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Discard" })).toBeNull(),
	);

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText(DISCARDED)).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
	expect(cell("Z2", "v_nom")).toHaveTextContent("400");
});

test("a rename that waits on a read is refused once another tab starts a new draft", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "first",
		life: "first",
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const fresh = {
		baseVersion: "v7",
		entries: [renamed("Z1", "Z5")],
		series: {},
		stamp: "second",
		life: "second",
	};
	anotherTab(fresh);
	await waitFor(() => expect(cell("Z1", "name")).toHaveTextContent("Z5"));

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText(DISCARDED)).toBeVisible();
	expect(await stored()).toMatchObject({ entries: [renamed("Z1", "Z5")] });
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a rename that waits on a read is refused once another tab renames the component", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "first",
		life: "first",
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const theirs = [
		{ ...SHAPE_NAMING_Z3, patch: { idx: "Z8" } },
		renamed("Z3", "Z8"),
	];
	anotherTab({
		baseVersion: "v7",
		entries: theirs,
		series: {},
		stamp: "second",
		life: "first",
	});
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z8"));

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText("Couldn't rename Z3.")).toBeVisible();
	expect(
		screen.getByText(
			"It was renamed again while the components that name it were read.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({ entries: theirs });
	expect(cell("Z3", "name")).toHaveTextContent("Z8");
});

test("a rename that waits on a read settles quietly once another tab gives the component the same name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "first",
		life: "first",
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const theirs = [
		{ ...SHAPE_NAMING_Z3, patch: { idx: "Z9" } },
		renamed("Z3", "Z9"),
	];
	anotherTab({
		baseVersion: "v7",
		entries: theirs,
		series: {},
		stamp: "second",
		life: "first",
	});
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));

	// Act
	await answer(queryClient);

	// Assert
	expect(screen.queryByText("Couldn't rename Z3.")).toBeNull();
	expect(await stored()).toMatchObject({ entries: theirs });
	expect(cell("Z3", "name")).toHaveTextContent("Z9");
});

test("a name Revert that waits on a read settles quietly once another tab puts the name back", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{ ...SHAPE_NAMING_Z3, patch: { idx: "Z9" } },
			renamed("Z3", "Z9"),
		],
		series: {},
		stamp: "first",
		life: "first",
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);
	anotherTab({
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "second",
		life: "first",
	});
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));

	// Act
	await answer(queryClient);

	// Assert
	expect(screen.queryByText("Couldn't put back the name of Z9.")).toBeNull();
	expect(await stored()).toMatchObject({ entries: [SHAPE_NAMING_Z3] });
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a rename that waits on a read still applies after a Revert empties the draft before its first write", async () => {
	// Arrange
	const { queryClient, router } = await open("shapes", "S-line");
	const release = holdIndexedDbReads();
	await userEvent.dblClick(cell("S-bus", "idx"));
	const input = await screen.findByRole("textbox", { name: "Idx of S-bus" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z3{Enter}");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	await act(() => router.navigate({ href: `${NETWORK}/components/buses` }));
	await screen.findByTestId(gridTestId.cell("Z3", "name"));
	queryClient.removeQueries({
		queryKey: componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
	});
	const answer = holdShapeRows();
	await rename("Z3", "Z9");
	await act(() => router.navigate({ href: `${NETWORK}/components/shapes` }));
	await screen.findByTestId(gridTestId.cell("S-bus", "idx"));
	await userEvent.click(
		within(cell("S-bus", "idx")).getByRole("button", {
			name: "Revert Idx of S-bus",
		}),
	);
	release();
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(0));
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();

	// Act
	await answer(queryClient);

	// Assert
	expect(screen.queryByText(DISCARDED)).toBeNull();
	expect(await stored()).toMatchObject({ entries: [renamed("Z3", "Z9")] });
});

test("a rename whose first write fails reads the referrer another tab adds before writes recover", async () => {
	// Arrange
	await open();
	const stop = abortIndexedDbCommits();
	await rename("Z3", "Z9");
	expect(
		await screen.findByText("This browser would not store your draft."),
	).toBeVisible();
	stop();
	anotherTab({
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "another-tab",
	});
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));

	// Act
	await userEvent.dblClick(cell("Z1", "v_nom"));
	const input = await screen.findByRole("textbox", { name: "V nom of Z1" });
	await userEvent.clear(input);
	await userEvent.type(input, "132{Enter}");

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	expect(await stored()).toMatchObject({
		entries: expect.arrayContaining([
			expect.objectContaining({ name: "S-bus", patch: { idx: "Z9" } }),
			expect.objectContaining(renamed("Z3", "Z9")),
			expect.objectContaining({ name: "Z1", patch: { v_nom: 132 } }),
		]),
	});
});

test("a rename that waits on a read still applies after Undo empties the draft", async () => {
	// Arrange
	const { queryClient, router } = await open("shapes", "S-line");
	await userEvent.dblClick(cell("S-bus", "idx"));
	const input = await screen.findByRole("textbox", { name: "Idx of S-bus" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z3{Enter}");
	await storedBecomes({ entries: [SHAPE_NAMING_Z3] });
	await act(() => router.navigate({ href: `${NETWORK}/components/buses` }));
	await screen.findByTestId(gridTestId.cell("Z3", "name"));
	queryClient.removeQueries({
		queryKey: componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
	});
	const answer = holdShapeRows();
	await rename("Z3", "Z9");
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined(),
	);

	// Act
	await answer(queryClient);

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	expect(screen.queryByText(DISCARDED)).toBeNull();
	expect(await stored()).toMatchObject({ entries: [renamed("Z3", "Z9")] });
});

test("a rename that waits on a read is refused once an edit in another tab empties the draft", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "first",
		life: "first",
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	// The other tab's Revert of the last entry stores no draft, and so no life.
	anotherTab(undefined);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Discard" })).toBeNull(),
	);

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText(DISCARDED)).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test.each([
	["not yet stored", holdIndexedDbReads],
	[
		"whose write aborts",
		() => {
			const release = holdIndexedDbWrites();
			const stop = abortIndexedDbCommits();
			return () => {
				release();
				stop();
			};
		},
	],
])(
	"a rename that waits on a read still applies after Undo takes back an edit %s",
	async (_, hold) => {
		// Arrange
		const { queryClient, router } = await open("shapes", "S-line");
		const release = hold();
		await userEvent.dblClick(cell("S-bus", "idx"));
		const input = await screen.findByRole("textbox", { name: "Idx of S-bus" });
		await userEvent.clear(input);
		await userEvent.type(input, "Z3{Enter}");
		await act(() => router.navigate({ href: `${NETWORK}/components/buses` }));
		await screen.findByTestId(gridTestId.cell("Z3", "name"));
		queryClient.removeQueries({
			queryKey: componentRowsQueryOptions("gb", "zonal", "shapes", "v7")
				.queryKey,
		});
		const answer = holdShapeRows();
		await rename("Z3", "Z9");
		await userEvent.click(
			screen.getByRole("button", { name: "Undo last edit" }),
		);
		release();

		// Act
		await answer(queryClient);

		// Assert
		await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
		expect(screen.queryByText(DISCARDED)).toBeNull();
		expect(await stored()).toMatchObject({ entries: [renamed("Z3", "Z9")] });
	},
);

test("leaving the page asks first while a rename waits on a read", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const leaving = new Event("beforeunload", { cancelable: true });

	// Act
	window.dispatchEvent(leaving);

	// Assert
	expect(leaving.defaultPrevented).toBe(true);
	await answer(queryClient);
	await storedBecomes({
		entries: [{ name: "S-bus", patch: { idx: "Z9" } }, renamed("Z3", "Z9")],
	});
});

test("a second rename of a component the draft adds, made while the first waits, is refused", async () => {
	// Arrange
	const namingZ4 = { ...SHAPE_NAMING_Z3, patch: { idx: "Z4" } };
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "Z4", body: { v_nom: 132 } },
			namingZ4,
		],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await waitFor(() => expect(cell("Z4", "name")).toHaveTextContent("Z4"));
	await rename("Z4", "Z5");
	await rename("Z4", "Z6");

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText("Couldn't rename Z4.")).toBeVisible();
	expect(
		screen.getByText(
			"It was renamed again while the components that name it were read.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "create", type: "buses", name: "Z5" },
			{ name: "S-bus", patch: { idx: "Z5" } },
		],
	});
});

test("a rename of a component the draft adds is dropped once another tab takes the add away", async () => {
	// Arrange
	const namingZ4 = { ...SHAPE_NAMING_Z3, patch: { idx: "Z4" } };
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "Z4", body: { v_nom: 132 } },
			namingZ4,
		],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await waitFor(() => expect(cell("Z4", "name")).toHaveTextContent("Z4"));
	await rename("Z4", "Z5");
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [namingZ4],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await answer(queryClient);

	// Assert
	expect(await stored()).toEqual(
		expect.objectContaining({ entries: [namingZ4] }),
	);
});

const ADDED_Z4 = {
	op: "create",
	type: "buses",
	name: "Z4",
	id: "c1",
	body: { v_nom: 132 },
};
const ADDED_Z7 = {
	op: "create",
	type: "buses",
	name: "Z7",
	id: "c2",
	body: { v_nom: 33 },
};
const NAMING_Z4 = { ...SHAPE_NAMING_Z3, patch: { idx: "Z4" } };

test("two quick renames of a component the draft adds, made while a read is held, land on its create or are refused with their toast", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [ADDED_Z4, ADDED_Z7, NAMING_Z4],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await waitFor(() => expect(cell("Z4", "name")).toHaveTextContent("Z4"));
	await rename("Z4", "Z5");
	await rename("Z4", "Z6");

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText("Couldn't rename Z4.")).toBeVisible();
	expect(
		screen.getByText(
			"It was renamed again while the components that name it were read.",
		),
	).toBeVisible();
	await entriesBecome([
		{ ...ADDED_Z4, name: "Z5" },
		ADDED_Z7,
		{ name: "S-bus", patch: { idx: "Z5" } },
	]);
});

test("a rename of a component the draft adds, waiting on a read, is refused once another tab renames it away and gives its name to another add", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [ADDED_Z4, ADDED_Z7, NAMING_Z4],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await waitFor(() => expect(cell("Z4", "name")).toHaveTextContent("Z4"));
	await rename("Z4", "Z5");
	const theirs = [
		{ ...ADDED_Z4, name: "Z6" },
		{ ...ADDED_Z7, name: "Z4" },
		{ ...SHAPE_NAMING_Z3, patch: { idx: "Z6" } },
	];
	anotherTab({
		baseVersion: "v7",
		entries: theirs,
		series: {},
		stamp: "another-tab",
	});

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText("Couldn't rename Z4.")).toBeVisible();
	expect(
		screen.getByText(
			"It was renamed again while the components that name it were read.",
		),
	).toBeVisible();
	await entriesBecome(theirs);
});

test("an edit to a component the draft adds writes nothing once another tab renames it away and gives its name to another add", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [ADDED_Z4, ADDED_Z7],
		series: {},
	});
	await open();
	await userEvent.dblClick(cell("Z4", "v_nom"));
	const input = await screen.findByRole("textbox", { name: "V nom of Z4" });
	await userEvent.clear(input);
	await userEvent.type(input, "66");
	const theirs = {
		baseVersion: "v7",
		entries: [
			{ ...ADDED_Z4, name: "Z6" },
			{ ...ADDED_Z7, name: "Z4" },
		],
		series: {},
		stamp: "another-tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, theirs);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await stored()).toEqual(theirs);
});

test("renaming a component the draft adds pins a saved Shape the draft retyped onto it, through each rename", async () => {
	// Arrange
	const addedL1 = { ...ADDED_Z4, name: "L1" };
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			addedL1,
			{
				op: "update",
				type: "shapes",
				name: "S-line",
				patch: { component: "Bus" },
				before: { component: "Line" },
			},
		],
		series: {},
	});
	await open();
	await waitFor(() => expect(cell("L1", "name")).toHaveTextContent("L1"));
	await rename("L1", "Z9");
	await entriesBecome([
		{ ...addedL1, name: "Z9" },
		{
			name: "S-line",
			patch: { component: "Bus", idx: "Z9" },
			before: { component: "Line", idx: "L1" },
			pins: ["idx"],
		},
	]);

	// Act
	await rename("Z9", "Z10");

	// Assert
	await entriesBecome([
		{ ...addedL1, name: "Z10" },
		{
			name: "S-line",
			patch: { component: "Bus", idx: "Z10" },
			before: { component: "Line", idx: "L1" },
			pins: ["idx"],
		},
	]);
});

const ADDED_L1 = { ...ADDED_Z4, name: "L1" };
const S_LINE_ON_Z9 = {
	name: "S-line",
	patch: { component: "Bus", idx: "Z9" },
	before: { component: "Line", idx: "L1" },
	pins: ["idx"],
};

// A saved Shape retyped onto Bus whose idx a rename of the create L1 to Z9 pinned.
async function pinnedOntoRenamedCreate() {
	arrange({
		fields: {
			buses: BUS_FIELDS,
			lines: [field("length", { unit: "km", default: 0, rank: 1 })],
			shapes: [
				...SHAPE_FIELDS,
				field("carrier", { value_type: "string", rank: 3 }),
			],
		},
		rows: {
			buses: BUSES,
			lines: [{ component_type: "Line", name: "L1" }] as ComponentBody[],
			shapes: SHAPES,
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
			lines: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			ADDED_L1,
			{
				op: "update",
				type: "shapes",
				name: "S-line",
				patch: { component: "Bus" },
				before: { component: "Line" },
			},
		],
		series: {},
	});
	const rendered = await open();
	await waitFor(() => expect(cell("L1", "name")).toHaveTextContent("L1"));
	await rename("L1", "Z9");
	await entriesBecome([{ ...ADDED_L1, name: "Z9" }, S_LINE_ON_Z9]);
	return rendered;
}

async function goTo(
	router: Awaited<ReturnType<typeof open>>["router"],
	type: string,
	first: string,
) {
	await act(() => router.navigate({ href: `${NETWORK}/components/${type}` }));
	await screen.findByTestId(
		gridTestId.cell(first, "name"),
		{},
		{ timeout: 5000 },
	);
}

test("a pin onto a renamed create holds through a rename of the saved component the Shape named", async () => {
	// Arrange
	const { router } = await pinnedOntoRenamedCreate();
	await goTo(router, "lines", "L1");

	// Act
	await rename("L1", "L7");

	// Assert
	await entriesBecome([
		{ ...ADDED_L1, name: "Z9" },
		S_LINE_ON_Z9,
		{ op: "update", type: "lines", name: "L1", patch: { name: "L7" } },
	]);
});

test("a pin onto a renamed create holds through an edit of another of the Shape's fields", async () => {
	// Arrange
	const { router } = await pinnedOntoRenamedCreate();
	await goTo(router, "shapes", "S-line");

	// Act
	await userEvent.dblClick(cell("S-line", "carrier"));
	const input = await screen.findByRole("textbox", {
		name: "Carrier of S-line",
	});
	await userEvent.type(input, "AC{Enter}");

	// Assert
	await entriesBecome([
		{ ...ADDED_L1, name: "Z9" },
		{
			...S_LINE_ON_Z9,
			patch: { ...S_LINE_ON_Z9.patch, carrier: "AC" },
			before: { ...S_LINE_ON_Z9.before, carrier: null },
		},
	]);
});

test("a pin onto a renamed create holds through a Revert of the Shape's idx", async () => {
	// Arrange
	const { router } = await pinnedOntoRenamedCreate();
	await goTo(router, "shapes", "S-line");

	// Act
	await userEvent.click(
		within(cell("S-line", "idx")).getByRole("button", {
			name: "Revert Idx of S-line",
		}),
	);

	// Assert
	await act(() => draftsSettled());
	await entriesBecome([{ ...ADDED_L1, name: "Z9" }, S_LINE_ON_Z9]);
});

test("an idx the user types over a pin onto a renamed create stays theirs, and follows a rename", async () => {
	// Arrange
	const { router } = await pinnedOntoRenamedCreate();
	await rename("Z2", "L1");
	const busL1 = {
		op: "update",
		type: "buses",
		name: "Z2",
		patch: { name: "L1" },
	};
	await entriesBecome([{ ...ADDED_L1, name: "Z9" }, S_LINE_ON_Z9, busL1]);
	await goTo(router, "shapes", "S-line");
	await userEvent.dblClick(cell("S-line", "idx"));
	const input = await screen.findByRole("textbox", { name: "Idx of S-line" });
	await userEvent.clear(input);

	// Act
	await userEvent.type(input, "L1{Enter}");

	// Assert
	await entriesBecome([
		{ ...ADDED_L1, name: "Z9" },
		{
			name: "S-line",
			patch: { component: "Bus", idx: "L1" },
			before: { component: "Line", idx: "L1" },
		},
		busL1,
	]);
	expect(cell("S-line", "idx")).toHaveTextContent("L1");
	await goTo(router, "buses", "Z1");
	await rename("Z2", "Z8");
	await goTo(router, "shapes", "S-line");
	await waitFor(() => expect(cell("S-line", "idx")).toHaveTextContent("Z8"));
});

test("a pin onto a renamed create holds through a change of case in the Shape's type", async () => {
	// Arrange
	const { router } = await pinnedOntoRenamedCreate();
	await goTo(router, "shapes", "S-line");

	// Act
	await retype("S-line", "bus");

	// Assert
	await entriesBecome([
		{ ...ADDED_L1, name: "Z9" },
		{ ...S_LINE_ON_Z9, patch: { component: "bus", idx: "Z9" } },
	]);
	expect(cell("S-line", "idx")).toHaveTextContent("Z9");
});

test("a pin a rename of the saved component needed lets go once that rename is reverted", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			lines: [field("length", { unit: "km", default: 0, rank: 1 })],
			shapes: SHAPE_FIELDS,
		},
		rows: {
			buses: BUSES,
			lines: [{ component_type: "Line", name: "L1" }] as ComponentBody[],
			shapes: SHAPES,
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
			lines: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	const sLineOnBus = {
		op: "update",
		type: "shapes",
		name: "S-line",
		patch: { component: "Bus" },
		before: { component: "Line" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [ADDED_L1, sLineOnBus],
		series: {},
	});
	const { router } = await open();
	await goTo(router, "lines", "L1");
	await rename("L1", "L7");
	await entriesBecome([
		ADDED_L1,
		{
			...sLineOnBus,
			patch: { component: "Bus", idx: "L1" },
			before: { component: "Line", idx: "L1" },
			pins: ["idx"],
		},
		{ op: "update", type: "lines", name: "L1", patch: { name: "L7" } },
	]);

	// Act
	await userEvent.click(
		within(cell("L1", "name")).getByRole("button", {
			name: "Revert Name of L1",
		}),
	);

	// Assert
	await entriesBecome([ADDED_L1, sLineOnBus]);
	await goTo(router, "shapes", "S-line");
	expect(cell("S-line", "idx")).toHaveTextContent("L1");
	expect(marked("S-line", "idx")).toBe(false);
});

test("a pin onto a renamed create is recomputed when the Shape is retyped onto another type with a create of that name", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			lines: [field("length", { unit: "km", default: 0, rank: 1 })],
			links: [field("efficiency", { default: 1, rank: 1 })],
			shapes: SHAPE_FIELDS,
		},
		rows: { buses: BUSES, lines: [], links: [], shapes: SHAPES },
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
			lines: [{ component_type: "Shape", field: "idx", pattern: null }],
			links: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	const line = { op: "create", type: "lines", name: "Z1", id: "cl", body: {} };
	const link = { op: "create", type: "links", name: "Z9", id: "ck", body: {} };
	const sBus = { op: "update", type: "shapes", name: "S-bus" };
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			line,
			link,
			{ ...sBus, patch: { component: "Line" }, before: { component: "Bus" } },
		],
		series: {},
	});
	const { router } = await open("lines", "Z1");
	await rename("Z1", "Z9");
	await entriesBecome([
		{ ...line, name: "Z9" },
		link,
		{
			...sBus,
			patch: { component: "Line", idx: "Z9" },
			before: { component: "Bus", idx: "Z1" },
			pins: ["idx"],
		},
	]);
	await goTo(router, "shapes", "S-line");

	// Act
	await retype("S-bus", "Link");

	// Assert
	await entriesBecome([
		{ ...line, name: "Z9" },
		link,
		{ ...sBus, patch: { component: "Link" }, before: { component: "Bus" } },
	]);
	expect(cell("S-bus", "idx")).toHaveTextContent("Z1");
});

test("a rename reads the saved rows it needs at the draft's base version", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS, shapes: SHAPE_FIELDS },
		rows: {
			buses: BUSES,
			shapes: [
				SHAPES[0],
				{
					component_type: "Shape",
					name: "S-bus",
					component: "Line",
					idx: "L1",
				},
			] as ComponentBody[],
		},
		versionRows: { buses: BUSES, shapes: SHAPES },
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	await storedBecomes({
		entries: [{ name: "S-bus", patch: { idx: "Z9" } }, renamed("Z3", "Z9")],
	});
});

test("a rename is refused when another tab moves the draft to another version during its read", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v8",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await answer(queryClient);

	// Assert
	expect(
		await screen.findByText(
			"The draft moved to another version while the components that name it were read.",
		),
	).toBeVisible();
	expect(await stored()).toEqual(
		expect.objectContaining({ baseVersion: "v8", entries: [SHAPE_NAMING_Z3] }),
	);
});

test("a rename is refused when another tab moves the draft to another version, though it needs no saved rows there", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const moved = {
		baseVersion: "v8",
		entries: [renamed("Z1", "Z5")],
		series: {},
		stamp: "another-tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, moved);

	// Act
	await answer(queryClient);

	// Assert
	expect(await screen.findByText("Couldn't rename Z3.")).toBeVisible();
	expect(
		screen.getByText(
			"The draft moved to another version while the components that name it were read.",
		),
	).toBeVisible();
	expect(await stored()).toEqual(moved);
});

test("a rename reads again the saved rows another tab's draft came to need during its read", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS, shapes: SHAPE_FIELDS, carriers: SHAPE_FIELDS },
		rows: {
			buses: BUSES,
			shapes: SHAPES,
			carriers: [
				{ component_type: "Carrier", name: "C1", component: "Bus", idx: "Z1" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [
				{ component_type: "Shape", field: "idx", pattern: null },
				{ component_type: "Carrier", field: "idx", pattern: null },
			],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const carrierNamingZ3 = {
		op: "update",
		type: "carriers",
		name: "C1",
		patch: { idx: "Z3" },
		before: { idx: "Z1" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3, carrierNamingZ3],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await answer(queryClient);

	// Assert
	await storedBecomes({
		entries: [
			{ name: "S-bus", patch: { idx: "Z9" } },
			{ name: "C1", patch: { idx: "Z9" } },
			renamed("Z3", "Z9"),
		],
	});
	expect(screen.queryByText("Couldn't rename Z3.")).toBeNull();
});

test("a rename whose saved rows cannot be read is refused with its reason", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	server.use(
		http.get(SHAPE_ROWS, () => HttpResponse.json({}, { status: 500 })),
	);
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	expect(await screen.findByText("Couldn't rename Z3.")).toBeVisible();
	expect(
		screen.getByText("The components that name it could not be read."),
	).toBeVisible();
	expect(await stored()).toMatchObject({ entries: [SHAPE_NAMING_Z3] });
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a renamed row stays shown under the saved name ?only= picked", async () => {
	// Arrange
	await open("buses", "Z3", "?only=Z3");
	expect(screen.queryByTestId(gridTestId.cell("Z1", "name"))).toBeNull();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.type(filter, "Q");
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z3", "name"))).toBeNull(),
	);

	// Act
	await userEvent.clear(filter);

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
});

test("a name opens no editor while the framework's types are read, and a value edits", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [renamed("Z2", "Z8")],
		series: {},
	});
	const { queryClient } = await open();
	await holdTypes(queryClient);

	// Act
	await userEvent.dblClick(cell("Z3", "name"));
	const named = screen.queryByRole("textbox", { name: "Name" });
	await userEvent.keyboard("{Escape}");
	await userEvent.dblClick(cell("Z1", "v_nom"));
	const input = await screen.findByRole("textbox", { name: "V nom of Z1" });
	await userEvent.clear(input);
	await userEvent.type(input, "132{Enter}");

	// Assert
	expect(named).toBeNull();
	expect(
		within(cell("Z2", "name")).queryByRole("button", {
			name: "Revert Name of Z2",
		}),
	).toBeNull();
	await storedBecomes({
		entries: [
			renamed("Z2", "Z8"),
			{
				op: "update",
				type: "buses",
				name: "Z1",
				patch: { v_nom: 132 },
				before: { v_nom: 400 },
			},
		],
	});
});

test.each(["Delete", "Backspace"])(
	"%s on a renamed name changes nothing, nor the references to it",
	async (key) => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [
				{
					op: "update",
					type: "generators",
					name: "Z1 gas",
					patch: { bus: "Z3" },
					before: { bus: "Z1" },
				},
			],
			series: {},
		});
		await open();
		await rename("Z3", "Z9");
		const renamedEntries = {
			entries: [
				{
					op: "update",
					type: "generators",
					name: "Z1 gas",
					patch: { bus: "Z9" },
					before: { bus: "Z1" },
				},
				renamed("Z3", "Z9"),
			],
		};
		await storedBecomes(renamedEntries);
		await userEvent.click(cell("Z3", "name"));

		// Act
		await userEvent.keyboard(`{${key}}`);

		// Assert
		expect(await stored()).toEqual(expect.objectContaining(renamedEntries));
		expect(cell("Z3", "name")).toHaveTextContent("Z9");
		expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
	},
);

test.each(["Delete", "Backspace"])(
	"%s on a name that was not renamed changes nothing and warns of nothing",
	async (key) => {
		// Arrange
		const warn = vi.spyOn(console, "warn");
		onTestFinished(() => warn.mockRestore());
		await open();
		await rename("Z3", "Z9");
		await storedBecomes({ entries: [renamed("Z3", "Z9")] });
		await userEvent.click(cell("Z1", "name"));

		// Act
		await userEvent.keyboard(`{${key}}`);

		// Assert
		expect(await stored()).toMatchObject({ entries: [renamed("Z3", "Z9")] });
		expect(cell("Z1", "name")).toHaveTextContent("Z1");
		expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
		expect(warn).not.toHaveBeenCalled();
	},
);

test("a name Revert whose reads fail says so", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			renamed("Z3", "Z9"),
			{ ...SHAPE_NAMING_Z3, patch: { idx: "Z9" } },
		],
		series: {},
	});
	server.use(
		http.get(SHAPE_ROWS, () => HttpResponse.json({}, { status: 500 })),
	);
	await open();
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	expect(
		await screen.findByText("Couldn't put back the name of Z9."),
	).toBeVisible();
	expect(cell("Z3", "name")).toHaveTextContent("Z9");
});
