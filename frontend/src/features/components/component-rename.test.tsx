import type { QueryClient } from "@tanstack/react-query";
import { getEditComponentsWithJsonMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBatch,
	ComponentBody,
	FieldDescription,
	FieldReference,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import {
	afterEach,
	beforeEach,
	describe,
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
import { cellOf, findCellOf, queryCellOf } from "@/test/grid-rows";
import {
	abortIndexedDbCommits,
	deleteInIndexedDb,
	failIndexedDbReads,
	heldIndexedDbRequests,
	holdIndexedDbReads,
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import { queryObserversNotified } from "@/test/query";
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
	await findCellOf(first, "name");
	await waitFor(() => expect(rendered.queryClient.isFetching()).toBe(0));
	await act(async () => queryObserversNotified());
	return rendered;
}

function cell(row: string, column: string) {
	return cellOf(row, column);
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
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

async function storedBecomes(expected: object) {
	await waitFor(async () => expect(await stored()).toMatchObject(expected));
}

// Each entry's fields as given, compared whole, so a field left in a patch fails.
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
		await waitFor(() =>
			expect(
				queryClient.getQueryState(
					componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
				)?.status,
			).toBe("success"),
		);
		await act(async () => draftsSettled());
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
	await act(async () => {
		void queryClient.resetQueries({
			queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
		});
		await queryObserversNotified();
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
	await entriesBecome([
		{ name: "Z1-Z3", patch: { bus0: "Z9" }, before: { bus0: "Z9" } },
		renamed("Z3", "Z9"),
	]);

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", {
			name: "Revert Name of Z3",
		}),
	);

	// Assert
	await entriesBecome([
		{ name: "Z1-Z3", patch: { bus0: "Z3" }, before: { bus0: "Z9" } },
	]);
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

// The spec's table of a typed reference on a retyped row. Saved: S-line on Line L1,
// S-bus on Bus Z1, S-line-z3 on Line Z3, and Line L1; a Shape's idx names a Bus, a
// Line or a Link.
function arrangeTyped(
	earlierShapes?: ComponentBody[],
	moreShapes: ComponentBody[] = [],
) {
	const rows = {
		buses: BUSES,
		lines: [{ component_type: "Line", name: "L1" }] as ComponentBody[],
		links: [],
		shapes: [
			...SHAPES,
			{
				component_type: "Shape",
				name: "S-line-z3",
				component: "Line",
				idx: "Z3",
			},
			...moreShapes,
		] as ComponentBody[],
	};
	arrange({
		fields: {
			buses: BUS_FIELDS,
			lines: [field("length", { unit: "km", default: 0, rank: 1 })],
			links: [field("efficiency", { default: 1, rank: 1 })],
			shapes: [
				...SHAPE_FIELDS,
				field("carrier", { value_type: "string", rank: 3 }),
			],
		},
		rows,
		...(earlierShapes && { versionRows: { ...rows, shapes: earlierShapes } }),
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
			lines: [{ component_type: "Shape", field: "idx", pattern: null }],
			links: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
}

function storeEntries(entries: object[], baseVersion = "v7") {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion,
		entries,
		series: {},
	});
}

async function goTo(
	router: Awaited<ReturnType<typeof open>>["router"],
	type: string,
	first: string,
) {
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/${type}` }),
	);
	await findCellOf(first, "name");
}

async function editIdx(row: string, to: string) {
	await userEvent.dblClick(cell(row, "idx"));
	const input = await screen.findByRole("textbox", { name: `Idx of ${row}` });
	await userEvent.clear(input);
	await userEvent.type(input, `${to}{Enter}`);
}

async function revertCell(row: string, column: "component" | "idx" | "name") {
	const label = { component: "Component", idx: "Idx", name: "Name" }[column];
	await userEvent.click(
		within(cell(row, column)).getByRole("button", {
			name: `Revert ${label} of ${row}`,
		}),
	);
}

const BUS_L1 = { op: "create", type: "buses", name: "L1", id: "cb", body: {} };
const LINK_Z9 = { op: "create", type: "links", name: "Z9", id: "ck", body: {} };
const LINE_L1_TO_L7 = {
	op: "update",
	type: "lines",
	name: "L1",
	patch: { name: "L7" },
};

// S-line as the draft holds it once retyped to `component`.
const sLineOn = (component: string, idx: string) => ({
	op: "update",
	type: "shapes",
	name: "S-line",
	patch: { component, idx },
	before: { component: "Line", idx: "L1" },
});

// S-line retyped to Bus over a created Bus L1, which is then renamed to Z9.
async function retypedOntoRenamedCreate(more: object[] = []) {
	arrangeTyped();
	storeEntries([BUS_L1, ...more]);
	const rendered = await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await entriesBecome([BUS_L1, ...more, sLineOn("Bus", "L1")]);
	await goTo(rendered.router, "buses", "Z1");
	await rename("L1", "Z9");
	await entriesBecome([
		{ ...BUS_L1, name: "Z9" },
		...more,
		sLineOn("Bus", "Z9"),
	]);
	return rendered;
}

test("a retyped Shape holds its idx, though it is the saved text", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");

	// Act
	await retype("S-line", "Bus");

	// Assert
	await entriesBecome([sLineOn("Bus", "L1")]);
	expect(cell("S-line", "idx")).toHaveTextContent("L1");
});

test("a rename of the saved component a retyped Shape named leaves its held idx", async () => {
	// Arrange
	arrangeTyped();
	const { router } = await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await entriesBecome([sLineOn("Bus", "L1")]);
	await goTo(router, "lines", "L1");

	// Act
	await rename("L1", "L7");

	// Assert
	await entriesBecome([sLineOn("Bus", "L1"), LINE_L1_TO_L7]);
});

test("a held idx follows each rename of a created component of the row's new type", async () => {
	// Arrange
	await retypedOntoRenamedCreate();

	// Act
	await rename("Z9", "Z10");

	// Assert
	await entriesBecome([{ ...BUS_L1, name: "Z10" }, sLineOn("Bus", "Z10")]);
});

test("a held idx does not follow a rename of a component of another type with its name", async () => {
	// Arrange
	const { router } = await retypedOntoRenamedCreate([LINK_Z9]);
	await goTo(router, "links", "Z9");

	// Act
	await rename("Z9", "Z5");

	// Assert
	await entriesBecome([
		{ ...BUS_L1, name: "Z9" },
		{ ...LINK_Z9, name: "Z5" },
		sLineOn("Bus", "Z9"),
	]);
});

test("a held idx keeps its text when the Shape is retyped again", async () => {
	// Arrange
	const { router } = await retypedOntoRenamedCreate([LINK_Z9]);
	await goTo(router, "shapes", "S-line");

	// Act
	await retype("S-line", "Link");

	// Assert
	await entriesBecome([
		{ ...BUS_L1, name: "Z9" },
		LINK_Z9,
		sLineOn("Link", "Z9"),
	]);
	expect(cell("S-line", "idx")).toHaveTextContent("Z9");
});

test("a Revert of the type lets go of an idx held at its saved text", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await entriesBecome([sLineOn("Bus", "L1")]);

	// Act
	await revertCell("S-line", "component");

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("an idx a rename takes to its saved text stays for the rename's Revert through a retype and its Revert", async () => {
	// Arrange
	arrangeTyped(undefined, [
		{ component_type: "Shape", name: "S-z9", component: "Bus", idx: "Z9" },
	] as ComponentBody[]);
	storeEntries([
		{
			op: "update",
			type: "shapes",
			name: "S-z9",
			patch: { idx: "Z3" },
			before: { idx: "Z9" },
		},
	]);
	const { router } = await open();
	await rename("Z3", "Z9");
	await entriesBecome([
		{ name: "S-z9", patch: { idx: "Z9" }, before: { idx: "Z9" } },
		renamed("Z3", "Z9"),
	]);
	await goTo(router, "shapes", "S-line");
	await retype("S-z9", "Line");
	await entriesBecome([
		{ name: "S-z9", patch: { idx: "Z9", component: "Line" } },
		renamed("Z3", "Z9"),
	]);
	await revertCell("S-z9", "component");
	await entriesBecome([
		{ name: "S-z9", patch: { idx: "Z9" }, before: { idx: "Z9" } },
		renamed("Z3", "Z9"),
	]);
	await goTo(router, "buses", "Z1");

	// Act
	await revertCell("Z3", "name");

	// Assert
	await entriesBecome([
		{ name: "S-z9", patch: { idx: "Z3" }, before: { idx: "Z9" } },
	]);
}, 15_000);

test("after a Revert of the type, a rename of the saved component is left to the server", async () => {
	// Arrange
	arrangeTyped();
	const { router } = await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await entriesBecome([sLineOn("Bus", "L1")]);
	await revertCell("S-line", "component");
	await waitFor(async () => expect(await stored()).toBeUndefined());
	await goTo(router, "lines", "L1");

	// Act
	await rename("L1", "L7");

	// Assert
	await entriesBecome([LINE_L1_TO_L7]);
});

test("a Revert of the type keeps a held idx a rename moved, as the user's value", async () => {
	// Arrange
	const { router } = await retypedOntoRenamedCreate();
	await goTo(router, "shapes", "S-line");

	// Act
	await revertCell("S-line", "component");

	// Assert
	await entriesBecome([
		{ ...BUS_L1, name: "Z9" },
		{ name: "S-line", patch: { idx: "Z9" }, before: { idx: "L1" } },
	]);
});

test("an idx the user sets on a retyped Shape is held", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");
	await retype("S-line", "Bus");

	// Act
	await editIdx("S-line", "L2");

	// Assert
	await entriesBecome([sLineOn("Bus", "L2")]);
});

test("an idx the user sets back to its saved text on a retyped Shape stays held", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await editIdx("S-line", "L2");
	await entriesBecome([sLineOn("Bus", "L2")]);

	// Act
	await editIdx("S-line", "L1");

	// Assert
	await entriesBecome([sLineOn("Bus", "L1")]);
});

test("an idx set back to its saved text on a Shape of its saved type leaves the draft", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");
	await editIdx("S-line", "L2");
	await entriesBecome([
		{ name: "S-line", patch: { idx: "L2" }, before: { idx: "L1" } },
	]);

	// Act
	await editIdx("S-line", "L1");

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("a Revert of the idx on a retyped Shape holds its saved text", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await editIdx("S-line", "L2");
	await entriesBecome([sLineOn("Bus", "L2")]);

	// Act
	await revertCell("S-line", "idx");

	// Assert
	await entriesBecome([sLineOn("Bus", "L1")]);
	await waitFor(() => expect(cell("S-line", "idx")).toHaveTextContent("L1"));
});

test("a Shape retyped onto a type after a rename there holds the text it showed", async () => {
	// Arrange
	arrangeTyped();
	storeEntries([renamed("Z3", "Z9")]);
	await open("shapes", "S-line");

	// Act
	await retype("S-line-z3", "Bus");

	// Assert
	await entriesBecome([
		renamed("Z3", "Z9"),
		{
			name: "S-line-z3",
			patch: { component: "Bus", idx: "Z3" },
			before: { component: "Line", idx: "Z3" },
		},
	]);
});

const S_BUS_CASE_ONLY = {
	op: "update",
	type: "shapes",
	name: "S-bus",
	patch: { component: "bus" },
	before: { component: "Bus" },
};

test("a change only of case in a Shape's type holds no idx", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");

	// Act
	await retype("S-bus", "bus");

	// Assert
	await entriesBecome([S_BUS_CASE_ONLY]);
});

test("a rename waits on no read for a Shape whose type changed only in case", async () => {
	// Arrange
	arrangeTyped();
	storeEntries([S_BUS_CASE_ONLY]);
	holdShapeRows();
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	await entriesBecome([S_BUS_CASE_ONLY, renamed("Z3", "Z9")]);
});

test("edits and Reverts hold a retyped Shape's idx while the framework's types are read", async () => {
	// Arrange
	arrangeTyped();
	const { queryClient } = await open("shapes", "S-line");
	await holdTypes(queryClient);
	await retype("S-line", "Bus");
	await entriesBecome([sLineOn("Bus", "L1")]);
	await editIdx("S-line", "L2");
	await entriesBecome([sLineOn("Bus", "L2")]);

	// Act
	await revertCell("S-line", "idx");

	// Assert
	await entriesBecome([sLineOn("Bus", "L1")]);
});

test("a retyped Shape on a draft of an older base holds the saved text the grid shows", async () => {
	// Arrange
	arrangeTyped([
		{ component_type: "Shape", name: "S-line", component: "Line", idx: "L0" },
	]);
	storeEntries([renamed("Z2", "Z8")], "v6");
	await open("shapes", "S-line");

	// Act
	await retype("S-line", "Bus");

	// Assert
	await entriesBecome([renamed("Z2", "Z8"), sLineOn("Bus", "L1")]);
});

const S_LINE_Z3_ON_BUS = {
	op: "update",
	type: "shapes",
	name: "S-line-z3",
	patch: { component: "Bus" },
	before: { component: "Line" },
};

test("a retyped Shape the old app stored with no idx is left to the server by a rename, and held by its next edit", async () => {
	// Arrange
	arrangeTyped();
	storeEntries([S_LINE_Z3_ON_BUS]);
	const { router } = await open();
	await rename("Z3", "Z9");
	await entriesBecome([S_LINE_Z3_ON_BUS, renamed("Z3", "Z9")]);
	await goTo(router, "shapes", "S-line");

	// Act
	await userEvent.click(cell("S-line-z3", "component"));
	await userEvent.keyboard("{Enter}");
	await screen.findByRole("textbox", { name: "Component of S-line-z3" });
	await userEvent.keyboard("{Enter}");

	// Assert
	await entriesBecome([
		{
			...S_LINE_Z3_ON_BUS,
			patch: { component: "Bus", idx: "Z3" },
			before: { component: "Line", idx: "Z3" },
		},
		renamed("Z3", "Z9"),
	]);
});

// S-line-z3 renamed to S-z9 over a retype the old app stored with no idx.
const S_LINE_Z3_RENAMED = {
	...S_LINE_Z3_ON_BUS,
	patch: { component: "Bus", name: "S-z9" },
	before: { component: "Line", name: "S-line-z3" },
};

test("a rename of a retyped Shape the old app stored with no idx holds its idx, which follows a rename of the component it names", async () => {
	// Arrange
	arrangeTyped();
	storeEntries([S_LINE_Z3_ON_BUS]);
	const { router } = await open("shapes", "S-line");
	await rename("S-line-z3", "S-z9");
	await entriesBecome([
		{
			...S_LINE_Z3_ON_BUS,
			patch: { component: "Bus", idx: "Z3", name: "S-z9" },
			before: { component: "Line", idx: "Z3", name: "S-line-z3" },
		},
	]);
	await goTo(router, "buses", "Z1");

	// Act
	await rename("Z3", "Z9");

	// Assert
	await entriesBecome([
		{
			...S_LINE_Z3_ON_BUS,
			patch: { component: "Bus", idx: "Z9", name: "S-z9" },
			before: { component: "Line", idx: "Z3", name: "S-line-z3" },
		},
		renamed("Z3", "Z9"),
	]);
});

test("a Revert of the name of a retyped Shape the old app stored with no idx holds its idx", async () => {
	// Arrange
	arrangeTyped();
	storeEntries([S_LINE_Z3_RENAMED]);
	await open("shapes", "S-line");

	// Act
	await revertCell("S-line-z3", "name");

	// Assert
	await entriesBecome([
		{
			...S_LINE_Z3_ON_BUS,
			patch: { component: "Bus", idx: "Z3" },
			before: { component: "Line", idx: "Z3" },
		},
	]);
});

test("a held idx at its saved text keeps its mark but offers no Revert", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");

	// Act
	await retype("S-line", "Bus");

	// Assert
	await entriesBecome([sLineOn("Bus", "L1")]);
	await waitFor(() => expect(marked("S-line", "idx")).toBe(true));
	expect(
		within(cell("S-line", "idx")).queryByRole("button", {
			name: "Revert Idx of S-line",
		}),
	).toBeNull();
	expect(
		within(cell("S-line", "component")).getByRole("button", {
			name: "Revert Component of S-line",
		}),
	).toBeInTheDocument();
});

const S_BUS_ON_LINE = {
	op: "update",
	type: "shapes",
	name: "S-bus",
	patch: { component: "Line", idx: "Z1" },
	before: { component: "Bus", idx: "Z1" },
};

async function retypeAfterRename() {
	storeEntries([renamed("Z1", "Z8")]);
	const rendered = await open("shapes", "S-line");
	await retype("S-bus", "Line");
	await entriesBecome([renamed("Z1", "Z8"), S_BUS_ON_LINE]);
	return rendered;
}

test("a Shape retyped off a type after a rename there holds its idx", async () => {
	// Arrange
	storeEntries([renamed("Z1", "Z8")]);
	await open("shapes", "S-line");

	// Act
	await retype("S-bus", "Line");

	// Assert
	await entriesBecome([renamed("Z1", "Z8"), S_BUS_ON_LINE]);
});

test("a Revert of the name leaves a retyped Shape's idx held", async () => {
	// Arrange
	const { router } = await retypeAfterRename();
	await goTo(router, "buses", "Z1");

	// Act
	await revertCell("Z1", "name");

	// Assert
	await waitFor(() => expect(cell("Z1", "name")).toHaveTextContent("Z1"));
	await entriesBecome([S_BUS_ON_LINE]);
});

test("an idx the user sets on a retyped Shape stays theirs through a Revert of the name", async () => {
	// Arrange
	const { router } = await retypeAfterRename();
	await editIdx("S-bus", "L1");
	const theirs = { ...S_BUS_ON_LINE, patch: { component: "Line", idx: "L1" } };
	await entriesBecome([renamed("Z1", "Z8"), theirs]);
	await goTo(router, "buses", "Z1");

	// Act
	await revertCell("Z1", "name");

	// Assert
	await waitFor(() => expect(cell("Z1", "name")).toHaveTextContent("Z1"));
	await entriesBecome([theirs]);
});

test("a held idx stays through an edit of another of the Shape's fields", async () => {
	// Arrange
	const { router } = await retypedOntoRenamedCreate();
	await goTo(router, "shapes", "S-line");

	// Act
	await userEvent.dblClick(cell("S-line", "carrier"));
	const input = await screen.findByRole("textbox", {
		name: "Carrier of S-line",
	});
	await userEvent.type(input, "AC{Enter}");

	// Assert
	const held = sLineOn("Bus", "Z9");
	await entriesBecome([
		{ ...BUS_L1, name: "Z9" },
		{
			...held,
			patch: { ...held.patch, carrier: "AC" },
			before: { ...held.before, carrier: null },
		},
	]);
});

test("an idx a rename takes to its saved text stays for its Revert through an edit of another of the Shape's fields", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			shapes: [
				...SHAPE_FIELDS,
				field("carrier", { value_type: "string", rank: 3 }),
			],
		},
		rows: {
			buses: BUSES,
			shapes: [
				{
					component_type: "Shape",
					name: "S-bus",
					component: "Bus",
					idx: "Z9",
					carrier: "AC",
				},
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	storeEntries([
		{
			op: "update",
			type: "shapes",
			name: "S-bus",
			patch: { idx: "Z3" },
			before: { idx: "Z9" },
		},
	]);
	const { router } = await open();
	await rename("Z3", "Z9");
	await goTo(router, "shapes", "S-bus");
	await userEvent.dblClick(cell("S-bus", "carrier"));
	const input = await screen.findByRole("textbox", {
		name: "Carrier of S-bus",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "DC{Enter}");
	await storedBecomes({ entries: [{ patch: { carrier: "DC" } }, {}] });
	await goTo(router, "buses", "Z1");

	// Act
	await revertCell("Z3", "name");

	// Assert
	await entriesBecome([
		{
			op: "update",
			type: "shapes",
			name: "S-bus",
			patch: { idx: "Z3", carrier: "DC" },
			before: { idx: "Z9", carrier: "AC" },
		},
	]);
});

test("an idx the user sets on a retyped Shape follows a rename of the component it names", async () => {
	// Arrange
	arrangeTyped();
	const { router } = await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await editIdx("S-line", "Z2");
	await entriesBecome([sLineOn("Bus", "Z2")]);
	await goTo(router, "buses", "Z1");

	// Act
	await rename("Z2", "Z8");

	// Assert
	await entriesBecome([sLineOn("Bus", "Z8"), renamed("Z2", "Z8")]);
	await goTo(router, "shapes", "S-line");
	await waitFor(() => expect(cell("S-line", "idx")).toHaveTextContent("Z8"));
});

test("a held idx stays through a change of case in the Shape's new type", async () => {
	// Arrange
	const { router } = await retypedOntoRenamedCreate();
	await goTo(router, "shapes", "S-line");

	// Act
	await retype("S-line", "bus");

	// Assert
	await entriesBecome([{ ...BUS_L1, name: "Z9" }, sLineOn("bus", "Z9")]);
	expect(cell("S-line", "idx")).toHaveTextContent("Z9");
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

const BUS_REFERENCE: FieldReference = {
	kind: "component",
	component_types: ["Bus"],
	type_from_field: null,
	component_type: null,
	strength: null,
	also_catalogue: false,
};

test("a saved reference to a renamed component shows the new name, marked, until Undo takes the rename back", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			generators: [
				{
					...field("bus", { value_type: "string", rank: 1 }),
					references: BUS_REFERENCE,
				},
			],
		},
		rows: {
			buses: BUSES,
			generators: [
				{ component_type: "Generator", name: "G-z3", bus: "Z3" },
				{ component_type: "Generator", name: "G-z1", bus: "Z1" },
			] as ComponentBody[],
		},
		referencedBy: {
			buses: [{ component_type: "Generator", field: "bus", pattern: null }],
		},
	});
	const { router } = await open();
	await rename("Z3", "Z9");
	await entriesBecome([renamed("Z3", "Z9")]);

	// Act
	await goTo(router, "generators", "G-z3");

	// Assert
	expect(cell("G-z3", "bus")).toHaveTextContent("Z9");
	expect(marked("G-z3", "bus")).toBe(true);
	expect(
		within(cell("G-z3", "bus")).queryByRole("button", {
			name: "Revert Bus of G-z3",
		}),
	).toBeNull();
	expect(cell("G-z1", "bus")).toHaveTextContent("Z1");
	expect(marked("G-z1", "bus")).toBe(false);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() => expect(cell("G-z3", "bus")).toHaveTextContent("Z3"));
	expect(marked("G-z3", "bus")).toBe(false);
});

test("a saved idx follows a rename only where its saved row's component names the renamed type", async () => {
	// Arrange
	arrangeTyped(undefined, [
		{ component_type: "Shape", name: "S-z3", component: "Bus", idx: "Z3" },
	] as ComponentBody[]);
	storeEntries([S_LINE_Z3_ON_BUS, renamed("Z3", "Z9")]);

	// Act
	await open("shapes", "S-line");

	// Assert
	expect(cell("S-z3", "idx")).toHaveTextContent("Z9");
	expect(marked("S-z3", "idx")).toBe(true);
	expect(cell("S-line-z3", "idx")).toHaveTextContent("Z3");
	expect(marked("S-line-z3", "idx")).toBe(false);
	expect(cell("S-line", "idx")).toHaveTextContent("L1");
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

test("Tab on a name already in use keeps the editor open with its reason", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z3", "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z2");

	// Act
	await userEvent.tab();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Z2 is already in use.",
	);
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Z2");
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
			"Another tab changed this draft, so your change was not stored.",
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

test("a name editor left open while the row's earlier rename lands writes nothing until it closes", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	await userEvent.dblClick(cell("Z3", "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z7");

	// Act
	await answer(queryClient);

	// Assert
	await entriesBecome([
		{ name: "S-bus", patch: { idx: "Z9" } },
		renamed("Z3", "Z9"),
	]);
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Z7");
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
	await findCellOf("Z1", "name");
	await act(async () => draftsSettled());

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

test("a rename is refused when another tab's draft names it in another field during its read", async () => {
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
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [{ name: "Z1 gas", patch: { bus: "Z3" } }],
	});
});

const DISCARDED =
	"The draft was saved, discarded or replaced while the components that name it were read.";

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
	holdShapeRows();
	await open();
	await rename("Z3", "Z9");
	const release = await discardHeld(true);

	// Act
	openHeldRead();
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	release();
	await act(async () => draftsSettled());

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
	holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	const release = await discardHeld(false);

	// Act
	openHeldRead();
	await waitFor(() =>
		expect(
			queryClient.getQueryState(
				componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
			)?.status,
		).toBe("success"),
	);
	release();
	await act(async () => draftsSettled());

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
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/buses` }),
	);
	await findCellOf("Z3", "name");
	queryClient.removeQueries({
		queryKey: componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
	});
	const answer = holdShapeRows();
	await rename("Z3", "Z9");
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/shapes` }),
	);
	await findCellOf("S-bus", "idx");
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

test("a rename whose first write failed is not stored once another tab's write supersedes its draft, and a later edit is", async () => {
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
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [SHAPE_NAMING_Z3, { name: "Z1", patch: { v_nom: 132 } }],
		}),
	);
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a rename over another tab's draft it has not heard of, after a write the browser refused, stores neither", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "ours",
	});
	await open();
	const stop = abortIndexedDbCommits();
	await userEvent.dblClick(cell("Z2", "v_nom"));
	const input = await screen.findByRole("textbox", { name: "V nom of Z2" });
	await userEvent.clear(input);
	await userEvent.type(input, "66{Enter}");
	expect(
		await screen.findByText("This browser would not store your draft."),
	).toBeVisible();
	stop();
	const theirs = {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
		stamp: "another-tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, theirs);

	// Act
	await rename("Z3", "Z9");
	await act(async () => draftsSettled());

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
	expect(((await stored()) as { entries: unknown[] }).entries).toEqual([
		SHAPE_NAMING_Z3,
	]);
});

test("leaving the page asks nothing once a rename whose first write failed is refused over another tab's draft", async () => {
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
	await userEvent.dblClick(cell("Z1", "v_nom"));
	const input = await screen.findByRole("textbox", { name: "V nom of Z1" });
	await userEvent.clear(input);
	await userEvent.type(input, "132{Enter}");
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
			entries: [SHAPE_NAMING_Z3, { name: "Z1", patch: { v_nom: 132 } }],
		}),
	);
	const leaving = new Event("beforeunload", { cancelable: true });

	// Act
	window.dispatchEvent(leaving);

	// Assert
	expect(leaving.defaultPrevented).toBe(false);
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a rename that waits on a read still applies after Undo empties the draft", async () => {
	// Arrange
	const { queryClient, router } = await open("shapes", "S-line");
	await userEvent.dblClick(cell("S-bus", "idx"));
	const input = await screen.findByRole("textbox", { name: "Idx of S-bus" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z3{Enter}");
	await storedBecomes({ entries: [SHAPE_NAMING_Z3] });
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/buses` }),
	);
	await findCellOf("Z3", "name");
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

test("Enter on a name whose rename was not stored stores it as one step for Undo, and leaving asks nothing", async () => {
	// Arrange
	await open();
	const stop = abortIndexedDbCommits();
	await rename("Z3", "Z9");
	expect(
		await screen.findByText("This browser would not store your draft."),
	).toBeVisible();
	stop();
	const refused = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(refused);
	expect(refused.defaultPrevented).toBe(false);
	await userEvent.click(cell("Z3", "name"));
	await userEvent.keyboard("{Enter}");
	expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue(
		"Z9",
	);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
			entries: [renamed("Z3", "Z9")],
		}),
	);
	const leaving = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(leaving);
	expect(leaving.defaultPrevented).toBe(false);
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	expect(await stored()).toBeUndefined();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

test("a rename that waits on a read still applies after Undo empties a draft whose first read failed", async () => {
	// Arrange
	const stopReads = failIndexedDbReads();
	const { queryClient, router } = await open("shapes", "S-line");
	await userEvent.dblClick(cell("S-bus", "idx"));
	const input = await screen.findByRole("textbox", { name: "Idx of S-bus" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z3{Enter}");
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/buses` }),
	);
	await findCellOf("Z3", "name");
	queryClient.removeQueries({
		queryKey: componentRowsQueryOptions("gb", "zonal", "shapes", "v7").queryKey,
	});
	const answer = holdShapeRows();
	await rename("Z3", "Z9");
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	stopReads();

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
		await act(async () =>
			router.navigate({ href: `${NETWORK}/components/buses` }),
		);
		await findCellOf("Z3", "name");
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
		expect(
			screen.queryByText(
				"Another tab changed the draft, so Undo was not applied.",
			),
		).toBeNull();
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

test("a second rename of a component the draft adds to the same name, made while the first waits, settles quietly", async () => {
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
	await rename("Z4", "Z5");

	// Act
	await answer(queryClient);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "create", type: "buses", name: "Z5" },
			{ name: "S-bus", patch: { idx: "Z5" } },
		],
	});
	expect(screen.queryByText("Couldn't rename Z4.")).toBeNull();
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
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	await entriesBecome(theirs);
});

test("a rename of a component the old app added with no id, waiting on a read, is refused once another tab takes the add away and adds another under its name", async () => {
	// Arrange
	const { id: _, ...withoutId } = ADDED_Z4;
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [withoutId, NAMING_Z4],
		series: {},
	});
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await waitFor(() => expect(cell("Z4", "name")).toHaveTextContent("Z4"));
	await rename("Z4", "Z5");
	const theirs = [{ ...ADDED_Z7, name: "Z4" }, NAMING_Z4];
	anotherTab({
		baseVersion: "v7",
		entries: theirs,
		series: {},
		stamp: "another-tab",
	});

	// Act
	await answer(queryClient);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	await entriesBecome(theirs);
});

test("a rename that waits on a read is refused once another tab deletes the component", async () => {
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
		SHAPE_NAMING_Z3,
		{
			op: "delete",
			type: "buses",
			name: "Z3",
			cascade: false,
			referrers: [],
		},
	];
	anotherTab({
		baseVersion: "v7",
		entries: theirs,
		series: {},
		stamp: "second",
		life: "first",
	});

	// Act
	await answer(queryClient);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({ entries: theirs });
});

test("a rename of a component the draft adds, committed from an editor opened before another tab renames it away and gives its name to another add, renames neither", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [ADDED_Z4, ADDED_Z7],
		series: {},
	});
	await open();
	await userEvent.dblClick(cell("Z4", "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z5");
	const theirs = {
		baseVersion: "v7",
		entries: [
			{ ...ADDED_Z4, name: "Z6" },
			{ ...ADDED_Z7, name: "Z4" },
		],
		series: {},
		stamp: "another-tab",
	};
	anotherTab(theirs);
	await waitFor(() => expect(cell("Z6", "name")).toHaveTextContent("Z6"));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await stored()).toEqual(theirs);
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

test("a rename reads the saved rows it needs at the draft's base version", async () => {
	// Arrange
	const onLine = [
		SHAPES[0],
		{
			component_type: "Shape",
			name: "S-bus",
			component: "Line",
			idx: "L1",
		},
	] as ComponentBody[];
	arrange({
		fields: { buses: BUS_FIELDS, shapes: SHAPE_FIELDS },
		rows: { buses: BUSES, shapes: onLine },
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	// Only v7 holds S-bus on Bus, so a read at any other version, or at none, misses it.
	server.use(
		http.get(SHAPE_ROWS, ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			const items = version === "v7" ? SHAPES : onLine;
			return HttpResponse.json({
				version_id: version ?? "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			});
		}),
	);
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
			"Another tab changed this draft, so your change was not stored.",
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
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await stored()).toEqual(moved);
});

test("a rename is refused when another tab's draft comes to name it during its read", async () => {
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
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [SHAPE_NAMING_Z3, carrierNamingZ3],
	});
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
	await entriesBecome([SHAPE_NAMING_Z3]);
	expect(cell("Z3", "name")).toHaveTextContent("Z3");
});

test("a renamed row stays shown under the saved name ?only= picked", async () => {
	// Arrange
	await open("buses", "Z3", "?only=Z3");
	expect(queryCellOf("Z1", "name")).toBeNull();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.type(filter, "Q");
	await waitFor(() => expect(queryCellOf("Z3", "name")).toBeNull());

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

function savesBatches() {
	const batches: ComponentBatch[] = [];
	server.use(
		getEditComponentsWithJsonMockHandler(async ({ request }) => {
			batches.push(await request.json());
			return {
				version_id: "v8",
				components: [],
				warnings: [],
				removed: [],
			};
		}),
	);
	return batches;
}

async function saveVersion() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
}

test("Save sends a rename first, before the edits that name it", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{ ...SHAPE_NAMING_Z3, patch: { idx: "Z9" } },
			renamed("Z3", "Z9"),
		],
		series: {},
	});
	const batches = savesBatches();
	await open();

	// Act
	await saveVersion();

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(batches).toHaveLength(1);
	expect(batches[0]?.operations).toEqual([
		{ op: "update", type: "buses", name: "Z3", body: { name: "Z9" } },
		{ op: "update", type: "shapes", name: "S-bus", body: { idx: "Z9" } },
	]);
});

test("Save waits for a rename still reading what names it, and sends it", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [SHAPE_NAMING_Z3],
		series: {},
	});
	const batches = savesBatches();
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await rename("Z3", "Z9");
	await saveVersion();

	// Act
	await answer(queryClient);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(batches).toHaveLength(1);
	expect(batches[0]?.operations).toEqual([
		{ op: "update", type: "buses", name: "Z3", body: { name: "Z9" } },
		{ op: "update", type: "shapes", name: "S-bus", body: { idx: "Z9" } },
	]);
});

test("Save sends every name-only operation first, then the rest of a renamed row under its new name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				...SHAPE_NAMING_Z3,
				patch: { name: "S-new", component: "Bus", idx: "Z3" },
				before: { name: "S-bus", component: "Line", idx: "Z1" },
			},
			renamed("Z3", "Z9"),
		],
		series: {},
	});
	const batches = savesBatches();
	await open();

	// Act
	await saveVersion();

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	expect(batches[0]?.operations).toEqual([
		{ op: "update", type: "shapes", name: "S-bus", body: { name: "S-new" } },
		{ op: "update", type: "buses", name: "Z3", body: { name: "Z9" } },
		{
			op: "update",
			type: "shapes",
			name: "S-new",
			body: { component: "Bus", idx: "Z3" },
		},
	]);
});

async function rightClick(row: string, column: string) {
	await userEvent.pointer({ keys: "[MouseRight]", target: cell(row, column) });
	return within(await screen.findByRole("menu"));
}

test("a range's Revert over a renamed name and another cell leaves the name and its references", async () => {
	// Arrange
	storeEntries([
		{
			op: "update",
			type: "buses",
			name: "Z1",
			patch: { name: "Z5", v_nom: 500 },
			before: { name: "Z1", v_nom: 400 },
		},
		{
			op: "update",
			type: "generators",
			name: "Z1 gas",
			patch: { bus: "Z5" },
			before: { bus: "Z1" },
		},
	]);
	await open();
	await userEvent.click(cell("Z1", "name"));
	await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	const menu = await rightClick("Z1", "v_nom");
	await userEvent.click(menu.getByRole("menuitem", { name: "Revert 1 cell" }));

	// Assert
	await entriesBecome([
		{ op: "update", name: "Z1", patch: { name: "Z5" } },
		{ op: "update", name: "Z1 gas", patch: { bus: "Z5" } },
	]);
});

test("a range's Revert of the idx on a retyped Shape holds its saved text", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await editIdx("S-line", "L2");
	await entriesBecome([sLineOn("Bus", "L2")]);

	// Act
	const menu = await rightClick("S-line", "idx");
	await userEvent.click(menu.getByRole("menuitem", { name: "Revert 1 cell" }));

	// Assert
	await entriesBecome([sLineOn("Bus", "L1")]);
});

test("a range's Revert of the type lets go of an idx held at its saved text", async () => {
	// Arrange
	arrangeTyped();
	await open("shapes", "S-line");
	await retype("S-line", "Bus");
	await entriesBecome([sLineOn("Bus", "L1")]);

	// Act
	const menu = await rightClick("S-line", "component");
	await userEvent.click(menu.getByRole("menuitem", { name: "Revert 1 cell" }));

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

const CREATED_Z4 = {
	op: "create",
	type: "buses",
	name: "Z4",
	id: "c4",
	body: { v_nom: 1 },
};

// A row the draft adds, by its create's id.
const created = (id: string, column: string) =>
	screen.getByTestId(gridTestId.cell(`c:${id}`, column));

async function renameTo(id: string, to: string) {
	await userEvent.dblClick(created(id, "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, to);
}

test("Tab from a rename another tab's create took the name from edits the next cell of its own row", async () => {
	// Arrange
	storeEntries([CREATED_Z4]);
	await open();
	await renameTo("c4", "Z5");
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			CREATED_Z4,
			{ op: "create", type: "buses", name: "Z5", id: "c5", body: {} },
		],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await userEvent.keyboard("{Tab}9");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	await waitFor(() => expect(created("c5", "name")).toHaveTextContent("Z5"));
	const next = screen.getByRole<HTMLInputElement>("textbox", {
		name: "V nom of Z4",
	});
	expect(next).toHaveFocus();
	expect(next.value).toMatch(/9$/);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(created("c4", "v_nom")).toHaveTextContent("9"));
	expect(created("c4", "name")).toHaveTextContent("Z4");
	expect(created("c5", "v_nom")).not.toHaveTextContent("9");
});

test("Tab from a rename whose saved rows cannot be read edits the next cell of its row", async () => {
	// Arrange
	storeEntries([CREATED_Z4, { ...SHAPE_NAMING_Z3, patch: { idx: "Z4" } }]);
	server.use(
		http.get(SHAPE_ROWS, () => HttpResponse.json({}, { status: 500 })),
	);
	await open();
	await renameTo("c4", "Z5");

	// Act
	await userEvent.keyboard("{Tab}9{Enter}");

	// Assert
	expect(await screen.findByText("Couldn't rename Z4.")).toBeVisible();
	await waitFor(() => expect(created("c4", "v_nom")).toHaveTextContent("9"));
	expect(created("c4", "name")).toHaveTextContent("Z4");
});

test("Tab from a rename of a created row with a column filter on edits its next cell under the new name", async () => {
	// Arrange
	storeEntries([CREATED_Z4]);
	await open(
		"buses",
		"Z2",
		`?filter=${encodeURIComponent(JSON.stringify({ name: { not: ["Z1"] } }))}`,
	);
	expect(queryCellOf("Z1", "name")).toBeNull();
	await renameTo("c4", "Z5");

	// Act
	await userEvent.keyboard("{Tab}9{Enter}");

	// Assert
	await waitFor(() => expect(created("c4", "v_nom")).toHaveTextContent("9"));
	expect(created("c4", "name")).toHaveTextContent("Z5");
	await storedBecomes({
		entries: [{ ...CREATED_Z4, name: "Z5", body: { v_nom: 9 } }],
	});
});

test("a switch Tab opens before a rename lands writes each flip to the renamed row", async () => {
	// Arrange
	arrange({
		fields: {
			buses: [
				field("active", { value_type: "bool", default: false, rank: 1 }),
				field("v_nom", { unit: "kV", default: 1, rank: 2 }),
			],
			shapes: SHAPE_FIELDS,
		},
		rows: { buses: BUSES, shapes: SHAPES },
		referencedBy: {
			buses: [{ component_type: "Shape", field: "idx", pattern: null }],
		},
	});
	const naming = { ...SHAPE_NAMING_Z3, patch: { idx: "Z4" } };
	storeEntries([CREATED_Z4, naming]);
	const answer = holdShapeRows();
	const { queryClient } = await open();
	await renameTo("c4", "Z5");

	// Act
	await userEvent.keyboard("{Tab} ");

	// Assert
	const opened = await screen.findByRole("switch", { name: "Active of Z4" });
	expect(opened).toHaveFocus();
	expect(created("c4", "name")).toHaveTextContent("Z4");

	// Act
	await answer(queryClient);

	// Assert
	await waitFor(() => expect(created("c4", "name")).toHaveTextContent("Z5"));
	await entriesBecome([
		{ ...CREATED_Z4, name: "Z5", body: { v_nom: 1, active: true } },
		{ ...naming, patch: { idx: "Z5" } },
	]);

	// Act
	await userEvent.keyboard(" ");

	// Assert
	await entriesBecome([
		{ ...CREATED_Z4, name: "Z5", body: { v_nom: 1, active: false } },
		{ ...naming, patch: { idx: "Z5" } },
	]);
	expect(
		screen.getByRole("switch", { name: "Active of Z5" }),
	).not.toBeChecked();
});

test("Tab from a rename of a create the old app wrote without an id edits the next cell of that row", async () => {
	// Arrange
	storeEntries([
		{ op: "create", type: "buses", name: "Z4", body: { v_nom: 1 } },
	]);
	await open();
	await userEvent.dblClick(cell("Z4", "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z5");

	// Act
	await userEvent.keyboard("{Tab}9{Enter}");

	// Assert
	await storedBecomes({
		entries: [
			{
				op: "create",
				type: "buses",
				name: "Z5",
				id: "component-create-0",
				body: { v_nom: 9 },
			},
		],
	});
	expect(cell("Z5", "v_nom")).toHaveTextContent("9");
});

describe("a saved row whose name a stale draft's create holds", () => {
	const CREATED_Z1 = {
		op: "create",
		type: "buses",
		name: "Z1",
		id: "cz",
		body: { v_nom: 5 },
	};
	const saved = (column: string) =>
		screen.getByTestId(gridTestId.cell("Z1", column));

	test("opens no editor, and the create keeps its value", async () => {
		// Arrange
		storeEntries([CREATED_Z1]);
		await open();
		expect(created("cz", "v_nom")).toHaveTextContent("5");

		// Act
		await userEvent.dblClick(saved("v_nom"));

		// Assert
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		expect(screen.queryByRole("textbox")).toBeNull();
		await storedBecomes({ entries: [CREATED_Z1] });
	});

	test("takes no paste, and the create keeps its value", async () => {
		// Arrange
		storeEntries([CREATED_Z1]);
		const user = userEvent.setup();
		await open();
		await user.click(saved("v_nom"));

		// Act
		await user.paste("9");

		// Assert
		expect(await screen.findByText(/is read-only/)).toBeVisible();
		await storedBecomes({ entries: [CREATED_Z1] });
		expect(created("cz", "v_nom")).toHaveTextContent("5");
		expect(saved("v_nom")).toHaveTextContent("400");
	});
});
