import {
	getEditComponentsWithFormDataMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	Network,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { renameComponent, revertField } from "@/features/drafts/draft";
import { removeSeries } from "@/features/drafts/series-draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
	updateSeries,
} from "@/features/drafts/store";
import { loadSeries } from "@/features/series/load-series";
import { arrange, COUNTS, field, NETWORK } from "@/test/components";
import {
	holdIndexedDbReads,
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import { installMultipartFormData } from "@/test/multipart-form-data";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { anotherTab } from "@/test/web-locks";

installMultipartFormData();

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
	field("p_min_pu", { group: "operation", unit: "p.u.", series: "optional" }),
	field("p_set", {
		group: "operation",
		unit: "MW",
		series: "required",
		rank: 4,
	}),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", p_nom: 900 }),
];

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

const WIND_FILE = [
	"time,value",
	"2019-01-07 00:00,0.1",
	"2019-01-07 01:00,0.2",
	"2019-01-07 02:00,0.3",
].join("\n");

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(
			({ request }): NetworkSeries => ({
				version_id: "v7",
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: {
							[new URL(request.url).searchParams.get("component") ?? ""]: [
								0.4, 0.5, 0.6,
							],
						},
					},
				},
			}),
		),
	);
});

async function openWithClient() {
	const user = userEvent.setup({ applyAccept: false });
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return { user, queryClient };
}

async function open() {
	return (await openWithClient()).user;
}

async function openEdit(user: Awaited<ReturnType<typeof open>>, row: string) {
	await user.pointer({
		keys: "[MouseRight]",
		target: screen.getByTestId(gridTestId.cell(row, "p_nom")),
	});
	await user.click(await screen.findByRole("menuitem", { name: "Edit…" }));
	return within(await screen.findByRole("form", { name: `Edit ${row}` }));
}

async function openAdd(user: Awaited<ReturnType<typeof open>>) {
	await user.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await user.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	return within(await screen.findByRole("form", { name: "Add generators" }));
}

function chooser() {
	const input = document.querySelector<HTMLInputElement>(
		'[role="dialog"] input[type="file"]',
	);
	if (input === null) throw new Error("No file input in the dialog");
	return input;
}

// Read by hand: undici's formData() refuses the File that jsdom's realm hands it.
async function multipart(request: Request): Promise<Record<string, string>> {
	const boundary = /boundary=(.+)$/.exec(
		request.headers.get("content-type") ?? "",
	)?.[1];
	const text = await request.text();
	return Object.fromEntries(
		text.split(`--${boundary}`).flatMap((part) => {
			const name = /name="([^"]+)"/.exec(part)?.[1];
			const body = part.split("\r\n\r\n").slice(1).join("\r\n\r\n");
			return name === undefined ? [] : [[name, body.replace(/\r\n$/, "")]];
		}),
	);
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| {
				entries?: { op: string; name: string; id?: string }[];
				values?: Record<string, Record<string, Record<string, Float64Array>>>;
		  }
		| undefined;
}

async function loadWindFile(
	user: Awaited<ReturnType<typeof open>>,
	panel: ReturnType<typeof within>,
	display = "P max pu",
	attribute = "p_max_pu",
) {
	await user.click(
		panel.getByRole("button", { name: `Load CSV for ${display}` }),
	);
	const dialog = within(
		await screen.findByRole("dialog", {
			name: new RegExp(`^Load ${attribute} for `),
		}),
	);
	await user.upload(
		chooser(),
		new File([WIND_FILE], "wind_z5.csv", { type: "text/csv" }),
	);
	await user.click(
		await dialog.findByRole("button", { name: "Load into the form" }),
	);
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
}

test("Edit shows a field holding a series with its steps and Open, which shows the series panel in the panel's place, and Back returns", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z2 wind");
	expect(edit.getByText("3 steps")).toBeVisible();
	expect(edit.queryByText(/Series are not edited here/)).toBeNull();

	// Act
	await user.click(
		edit.getByRole("button", { name: "Open P max pu, 3 steps" }),
	);

	// Assert
	const series = await screen.findByRole("region", { name: "Z2 wind" });
	expect(await within(series).findByRole("grid")).toBeVisible();
	expect(screen.queryByRole("form", { name: "Edit Z2 wind" })).toBeNull();
	await user.click(within(series).getByRole("button", { name: "Back" }));
	expect(
		await screen.findByRole("form", { name: "Edit Z2 wind" }),
	).toBeVisible();
	expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull();
});

test("a series panel opened from Edit loses its Back when another tab takes the network over", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z2 wind");
	await user.click(
		edit.getByRole("button", { name: "Open P max pu, 3 steps" }),
	);
	const series = await screen.findByRole("region", { name: "Z2 wind" });
	expect(within(series).getByRole("button", { name: "Back" })).toBeVisible();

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

	// Assert
	await waitFor(() =>
		expect(within(series).queryByRole("button", { name: "Back" })).toBeNull(),
	);
	expect(screen.getByRole("region", { name: "Z2 wind" })).toBeVisible();
});

test("Edit offers Add series on a field with only a static value, which opens the series panel for adding, and Back returns", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z1 gas");

	// Act
	await user.click(
		edit.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);

	// Assert
	const series = await screen.findByRole("region", { name: "Z1 gas" });
	expect(screen.queryByRole("form", { name: "Edit Z1 gas" })).toBeNull();
	await user.click(within(series).getByRole("button", { name: "Back" }));
	expect(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	).toBeVisible();
});

test("Edit offers no Add series on a field that takes no series, one with no value, or one that already holds a series", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z2 wind");

	expect(edit.getByRole("textbox", { name: /p_nom/ })).toBeVisible();
	expect(
		edit.getByRole("button", { name: "Open P max pu, 3 steps" }),
	).toBeVisible();
	expect(
		edit.queryByRole("button", { name: /^Add series for p_nom/ }),
	).toBeNull();
	expect(
		edit.queryByRole("button", { name: /^Add series for p_max_pu/ }),
	).toBeNull();

	// Act
	await user.type(
		edit.getByRole("searchbox", { name: "Add a field" }),
		"p_min_pu",
	);

	// Assert
	expect(edit.getByRole("textbox", { name: /p_min_pu/ })).toBeVisible();
	expect(
		edit.queryByRole("button", { name: /^Add series for p_min_pu/ }),
	).toBeNull();
});

test("Add series on a form whose value the draft has since undone leaves the form open and adds nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_min_pu: 0.2 },
				before: {},
			},
		],
		series: {},
	});
	const user = await open();
	const edit = await openEdit(user, "Z1 gas");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) =>
			revertField(draft, { type: "generators", name: "Z1 gas" }, "p_min_pu"),
		);
	});
	await waitFor(async () =>
		expect(
			(await stored())?.entries?.every(
				(entry) =>
					(entry as { patch?: Record<string, unknown> }).patch?.p_min_pu ===
					undefined,
			),
		).toBe(true),
	);

	// Act
	await user.click(
		edit.getByRole("button", { name: "Add series for p_min_pu of Z1 gas" }),
	);

	// Assert
	expect(screen.getByRole("form", { name: "Edit Z1 gas" })).toBeVisible();
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	expect(await screen.findByText("The series was not added")).toBeVisible();
	expect(
		screen.getByText("The field no longer has a value in the draft."),
	).toBeVisible();
	expect((await stored())?.values).toBeUndefined();
});

test("Add series on a form whose row the draft has since deleted keeps the form open and says why", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z1 gas");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "delete",
					type: "generators",
					name: "Z1 gas",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});
	await act(async () => draftsSettled());

	// Act
	await user.click(
		edit.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	expect(
		screen.getByText("The component is no longer available."),
	).toBeVisible();
	expect(screen.getByRole("form", { name: "Edit Z1 gas" })).toBeVisible();
	expect((await stored())?.values).toBeUndefined();
});

test("an Add series the draft refuses leaves the form open with what was typed", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z1 gas");
	await user.type(edit.getByRole("textbox", { name: /p_nom/ }), "7");
	const typed = (
		edit.getByRole("textbox", { name: /p_nom/ }) as HTMLInputElement
	).value;
	const recover = refuseIndexedDbWrites();

	// Act
	await user.click(
		edit.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);
	await user.click(await screen.findByRole("button", { name: "Discard" }));

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	expect(
		(
			within(screen.getByRole("form", { name: "Edit Z1 gas" })).getByRole(
				"textbox",
				{ name: /p_nom/ },
			) as HTMLInputElement
		).value,
	).toBe(typed);
	recover();
});

test("the form takes no input while an Add series from it is being stored, and the series panel opens once it lands", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z1 gas");
	const release = holdIndexedDbWrites();

	// Act
	await user.click(
		edit.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("textbox", { name: /p_nom/ })).toBeDisabled(),
	);
	release();
	expect(await screen.findByRole("region", { name: "Z1 gas" })).toBeVisible();
});

test("the form takes input again when the Add series from it is refused", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z1 gas");
	const recover = refuseIndexedDbWrites();

	// Act
	await user.click(
		edit.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	expect(screen.getByRole("textbox", { name: /p_nom/ })).toBeEnabled();
	recover();
});

test("an Add series the draft refuses leaves the form open when the draft deleted the row meanwhile", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z1 gas");
	const recover = refuseIndexedDbWrites();

	// Act
	await user.click(
		edit.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "delete",
					type: "generators",
					name: "Z1 gas",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	await act(async () => draftsSettled());
	expect(screen.getByRole("form", { name: "Edit Z1 gas" })).toBeVisible();
	recover();
});

test("an Add series the draft refuses leaves the form open when a newer version no longer holds the row", async () => {
	// Arrange
	const { user, queryClient } = await openWithClient();
	const edit = await openEdit(user, "Z1 gas");
	const release = holdIndexedDbReads();
	const recover = refuseIndexedDbWrites();
	await user.click(
		edit.getByRole("button", { name: "Add series for p_max_pu of Z1 gas" }),
	);
	server.use(
		getListComponentsMockHandler({
			version_id: "v8",
			items: [GENERATORS[1] as ComponentBody],
			total: 1,
			limit: null,
			offset: 0,
		}),
	);

	// Act
	await act(async () => {
		queryClient.setQueryData<Network>(
			getGetNetworkQueryKey("gb", "zonal"),
			(was) => was && { ...was, version_id: "v8" },
		);
	});
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z1 gas", "name"))).toBeNull(),
	);
	release();

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	expect(screen.getByRole("form", { name: "Edit Z1 gas" })).toBeVisible();
	recover();
});

test("a series panel opened from a chip has no Back", async () => {
	// Arrange
	const user = await open();

	// Act
	await user.click(
		within(
			screen.getByTestId(gridTestId.cell("Z2 wind", "p_max_pu")),
		).getByRole("button", { name: /^Series · 3 steps$/ }),
	);

	// Assert
	const series = await screen.findByRole("region", { name: "Z2 wind" });
	expect(within(series).queryByRole("button", { name: "Back" })).toBeNull();
});

test("Add offers Load CSV and Copy from… under a field that takes a series, and none under one that does not", async () => {
	// Arrange
	const user = await open();

	// Act
	const add = await openAdd(user);

	// Assert
	expect(
		add.getByRole("button", { name: "Load CSV for P max pu" }),
	).toBeVisible();
	expect(
		add.getByRole("button", { name: "Copy from… for P max pu" }),
	).toBeVisible();
	expect(add.queryByRole("button", { name: /for P nom$/ })).toBeNull();
});

test("a series loaded in Add shows its steps and file, and the added component goes into the draft with it", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await user.clear(add.getByRole("textbox", { name: "Name" }));
	await user.type(add.getByRole("textbox", { name: "Name" }), "Z5 wind");

	// Act
	await loadWindFile(user, add);

	// Assert
	expect(add.getByText("3 steps")).toBeVisible();
	expect(add.getByText("Loaded from wind_z5.csv")).toBeVisible();
	expect(await stored()).toBeUndefined();
	await user.click(add.getByRole("button", { name: "Add to draft" }));
	const record = await waitFor(async () => {
		const held = await stored();
		expect(held?.values).toBeDefined();
		return held;
	});
	expect(record?.entries?.map((each) => [each.op, each.name])).toEqual([
		["create", "Z5 wind"],
	]);
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["Z5 wind"] ?? []),
	).toEqual([0.1, 0.2, 0.3]);
});

test("a component added with a loaded series saves in one version", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await user.clear(add.getByRole("textbox", { name: "Name" }));
	await user.type(add.getByRole("textbox", { name: "Name" }), "Z5 wind");
	await loadWindFile(user, add);
	await user.click(add.getByRole("button", { name: "Add to draft" }));
	await screen.findByTestId(gridTestId.cell("Z5 wind", "name"));
	await waitFor(async () => expect((await stored())?.values).toBeDefined());
	const sent: { batch: unknown; series: unknown }[] = [];
	server.use(
		getEditComponentsWithFormDataMockHandler(async ({ request }) => {
			const parts = await multipart(request);
			sent.push({
				batch: JSON.parse(parts.batch ?? ""),
				series: JSON.parse(parts.series ?? ""),
			});
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);

	// Act
	await user.click(await screen.findByRole("button", { name: "Save version" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await user.click(dialog.getByRole("button", { name: /^Save v/ }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({
		batch: {
			operations: [{ op: "create", type: "generators", name: "Z5 wind" }],
		},
		series: { generators: { p_max_pu: { "Z5 wind": [0.1, 0.2, 0.3] } } },
	});
});

test("a series copied in Add goes in with the added component", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await user.clear(add.getByRole("textbox", { name: "Name" }));
	await user.type(add.getByRole("textbox", { name: "Name" }), "Z5 wind");

	// Act
	await user.click(
		add.getByRole("button", { name: "Copy from… for P max pu" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
	await dialog.findByText(/^Source ·/);
	await user.click(
		await waitFor(() => {
			const button = dialog.getByRole("button", {
				name: "Copy into the form",
			});
			expect(button).toBeEnabled();
			return button;
		}),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Copy from another series" }),
		).toBeNull(),
	);
	expect(add.getByText("3 steps")).toBeVisible();
	await user.click(add.getByRole("button", { name: "Add to draft" }));

	// Assert
	const record = await waitFor(async () => {
		const held = await stored();
		expect(held?.values).toBeDefined();
		return held;
	});
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["Z5 wind"] ?? []),
	).toEqual([0.4, 0.5, 0.6]);
});

test("a series loaded in Add is taken back with its ×, which returns the field's own value", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await loadWindFile(user, add);

	// Act
	await user.click(
		add.getByRole("button", { name: "Remove the P max pu series" }),
	);

	// Assert
	expect(add.queryByText("3 steps")).toBeNull();
	expect(add.getByRole("textbox", { name: /p_max_pu/ })).toBeVisible();
	expect(
		add.getByRole("button", { name: "Load CSV for P max pu" }),
	).toBeVisible();
});

test("a copy onto a component the draft creates lands under the new name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "New gen",
				id: "gen-1",
				body: { bus: "Z1" },
			},
		],
		series: {},
	});
	const user = await open();
	await screen.findByTestId(gridTestId.cell("New gen", "name"));
	await user.click(
		within(
			screen.getByTestId(gridTestId.cell("New gen", "p_max_pu")),
		).getByRole("button", { name: /Add series/ }),
	);
	const panel = await screen.findByRole("region", { name: "New gen" });

	// Act
	await within(panel).findByRole("grid");
	await user.click(within(panel).getByRole("button", { name: "Copy from…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
	await dialog.findByText(/^Source ·/);
	await user.click(
		await waitFor(() => {
			const button = dialog.getByRole("button", {
				name: "Copy into the draft",
			});
			expect(button).toBeEnabled();
			return button;
		}),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Copy from another series" }),
		).toBeNull(),
	);
	const record = await stored();
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["New gen"] ?? []),
	).toEqual([0.4, 0.5, 0.6]);
	expect(record?.entries?.map((each) => each.id)).toEqual(["gen-1"]);
});

async function nameIt(
	add: ReturnType<typeof within>,
	user: Awaited<ReturnType<typeof open>>,
) {
	await user.clear(add.getByRole("textbox", { name: "Name" }));
	await user.type(add.getByRole("textbox", { name: "Name" }), "Z5 wind");
}

test("an add the draft refuses keeps the form open with its series, and a retry adds once", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await nameIt(add, user);
	await loadWindFile(user, add);
	const recover = refuseIndexedDbWrites();

	// Act
	await user.click(add.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(
		await add.findByText(
			"The add was not saved to your draft, so nothing was added. Try again.",
		),
	).toBeVisible();
	expect(add.getByText("3 steps")).toBeVisible();
	expect(add.getByRole("textbox", { name: "Name" })).toHaveValue("Z5 wind");
	recover();
	await user.click(add.getByRole("button", { name: "Add to draft" }));
	await waitFor(async () => expect((await stored())?.values).toBeDefined());
	const record = await stored();
	expect(record?.entries?.map((each) => each.name)).toEqual(["Z5 wind"]);
});

test("one Undo takes back a component added with its series", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await nameIt(add, user);
	await loadWindFile(user, add);
	await user.click(add.getByRole("button", { name: "Add to draft" }));
	await screen.findByTestId(gridTestId.cell("Z5 wind", "name"));

	// Act
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	expect(await stored()).toBeUndefined();
});

test("a series loaded in Add stays shown after a search that found its field is cleared", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await user.type(
		add.getByRole("searchbox", { name: "Add a field" }),
		"p_min_pu",
	);

	// Act
	await loadWindFile(user, add, "P min pu", "p_min_pu");
	await user.clear(add.getByRole("searchbox", { name: "Add a field" }));

	// Assert
	expect(add.getByText("3 steps")).toBeVisible();
});

test("a field that takes only a series offers Load and Copy in Add, with no value to type, and its series is added", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);
	await nameIt(add, user);
	expect(add.queryByRole("textbox", { name: /P set/ })).toBeNull();

	// Act
	await loadWindFile(user, add, "P set", "p_set");
	await user.click(add.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(async () => expect((await stored())?.values).toBeDefined());
	const record = await stored();
	expect(
		Array.from(record?.values?.generators?.p_set?.["Z5 wind"] ?? []),
	).toEqual([0.1, 0.2, 0.3]);
	expect(record?.entries?.[0]).toMatchObject({ body: {} });
});

async function openDuplicate(user: Awaited<ReturnType<typeof open>>) {
	await user.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z2 wind")),
	);
	await user.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Duplicate" },
		),
	);
	return within(await screen.findByRole("form", { name: "Duplicate Z2 wind" }));
}

test("a duplicate waits for the series it copies: a value typed meanwhile is kept, and its series is not laid over it", async () => {
	// Arrange
	let answer: () => void = () => undefined;
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getGetNetworkSeriesMockHandler(async () => {
			await answered;
			return {
				version_id: "v7",
				timesteps: LABELS,
				series: { generators: { p_max_pu: { "Z2 wind": [0.4, 0.5, 0.6] } } },
			};
		}),
	);
	const user = await open();
	const duplicate = await openDuplicate(user);

	// Act
	const typed = duplicate.getByRole("textbox", { name: /p_max_pu/ });
	await user.clear(typed);
	await user.type(typed, "0.7");
	answer();
	await waitFor(() =>
		expect(
			duplicate.getByRole("button", { name: "Add to draft" }),
		).toBeEnabled(),
	);

	// Assert
	expect(duplicate.queryByText("3 steps")).toBeNull();
	expect(duplicate.getByRole("textbox", { name: /p_max_pu/ })).toHaveValue(
		"0.7",
	);
});

test("a series loaded and then removed while a duplicate reads its source's series is not copied back", async () => {
	// Arrange
	let answer: () => void = () => undefined;
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getGetNetworkSeriesMockHandler(async () => {
			await answered;
			return {
				version_id: "v7",
				timesteps: LABELS,
				series: { generators: { p_max_pu: { "Z2 wind": [0.4, 0.5, 0.6] } } },
			};
		}),
	);
	const user = await open();
	const duplicate = await openDuplicate(user);

	// Act
	await loadWindFile(user, duplicate);
	await user.click(
		duplicate.getByRole("button", { name: "Remove the P max pu series" }),
	);
	answer();
	await waitFor(() =>
		expect(
			duplicate.getByRole("button", { name: "Add to draft" }),
		).toBeEnabled(),
	);

	// Assert
	expect(duplicate.queryByText(/ steps$/)).toBeNull();
	expect(duplicate.getByRole("textbox", { name: /p_max_pu/ })).toBeVisible();
});

test("a duplicate with no time axis to run its series along cannot be added yet, and says why", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: [],
	});
	const user = await open();

	// Act
	const duplicate = await openDuplicate(user);

	// Assert
	expect(
		duplicate.getByRole("button", { name: "Add to draft" }),
	).toBeDisabled();
	expect(
		duplicate.getByText(
			"The network's time axis is needed to copy the series, and is not available.",
		),
	).toBeVisible();
});

// The network as `arrange` answers it, with its read at a version held until `answer`
// or failing until `recover`.
function axisRead(atVersion: "held" | "fails") {
	let failing = atVersion === "fails";
	let answer: () => void = () => undefined;
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked !== null && atVersion === "held") await answered;
			if (asked !== null && failing)
				throw HttpResponse.json(
					{
						type: "/problems/timeout",
						title: "Timeout",
						status: 504,
						detail: "The network did not answer in time.",
					},
					{
						status: 504,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: asked ?? "v7",
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			});
		}),
	);
	return { answer, recover: () => (failing = false) };
}

test("a duplicate waits while the time axis is read, and says it is reading it rather than that it is not available", async () => {
	// Arrange
	const read = axisRead("held");
	const user = await open();

	// Act
	const duplicate = await openDuplicate(user);

	// Assert
	expect(duplicate.getByText("Reading the time axis…")).toBeVisible();
	expect(duplicate.queryByText(/is not available/)).toBeNull();
	expect(
		duplicate.getByRole("button", { name: "Add to draft" }),
	).toBeDisabled();

	// Act
	read.answer();

	// Assert
	await waitFor(() =>
		expect(
			duplicate.getByRole("button", { name: "Add to draft" }),
		).toBeEnabled(),
	);
	expect(duplicate.queryByText("Reading the time axis…")).toBeNull();
});

test("a duplicate whose time axis cannot be read says it is not available, and Retry reads it", async () => {
	// Arrange
	const read = axisRead("fails");
	const user = await open();
	const duplicate = await openDuplicate(user);

	// Act
	const alert = await duplicate.findByRole("alert");
	read.recover();
	await user.click(within(alert).getByRole("button", { name: "Try again" }));

	// Assert
	expect(alert).toHaveTextContent(
		"The network's time axis is needed to copy the series, and is not available.",
	);
	expect(alert).toHaveTextContent("The network did not answer in time.");
	await waitFor(() =>
		expect(
			duplicate.getByRole("button", { name: "Add to draft" }),
		).toBeEnabled(),
	);
});

test("a series the server does not hold, which the draft never edited, is not copied as a constant", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/series-not-found",
					title: "Not found",
					status: 404,
					detail: "No such series.",
				},
				{
					status: 404,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
	const user = await open();
	const duplicate = await openDuplicate(user);

	// Act
	await waitFor(() =>
		expect(
			duplicate.getByRole("button", { name: "Add to draft" }),
		).toBeEnabled(),
	);
	await user.click(duplicate.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(async () => expect((await stored())?.entries).toBeDefined());
	expect((await stored())?.values).toBeUndefined();
});

test("a duplicate leaves out the draft's series values that do not run along the time axis, and copies the version's own", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { "Z2 wind": new Float64Array([9, 9]) } },
		},
	});
	const user = await open();
	const duplicate = await openDuplicate(user);

	// Act
	await duplicate.findByText("3 steps");
	await user.click(duplicate.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries?.map((each) => each.name)).toEqual([
			"Z2 wind 2",
		]),
	);
	const record = await stored();
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["Z2 wind 2"] ?? []),
	).toEqual([0.4, 0.5, 0.6]);
});

test("a read that answers without the component is not copied as a series of the default", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler({
			version_id: "v7",
			timesteps: LABELS,
			series: {},
		}),
	);
	const user = await open();
	const duplicate = await openDuplicate(user);

	// Act
	await waitFor(() =>
		expect(
			duplicate.getByRole("button", { name: "Add to draft" }),
		).toBeEnabled(),
	);
	await user.click(duplicate.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(async () => expect((await stored())?.entries).toBeDefined());
	expect((await stored())?.values).toBeUndefined();
});

test("after the series is removed from Edit's Open, Edit shows the field's own value again", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z2 wind");
	await user.click(
		edit.getByRole("button", { name: "Open P max pu, 3 steps" }),
	);
	const series = within(await screen.findByRole("region", { name: "Z2 wind" }));
	await series.findByRole("grid");
	await user.click(series.getByRole("button", { name: "Remove series" }));
	await user.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Remove series",
		}),
	);

	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull(),
	);

	// Act
	const back = await openEdit(user, "Z2 wind");
	expect(back.queryByText(/ steps$/)).toBeNull();
	await user.type(back.getByRole("textbox", { name: /p_max_pu/ }), "0.5");

	// Act
	await user.click(back.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(async () =>
		expect(
			((await stored()) as { entries?: { patch?: object }[] })?.entries?.[0]
				?.patch,
		).toEqual({ p_max_pu: 0.5 }),
	);
});

test("an add with a series onto a draft resting on an earlier version says the draft needs Re-applying", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 1 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	const user = await open();
	const add = await openAdd(user);
	await nameIt(add, user);
	await loadWindFile(user, add);

	// Act
	await user.click(add.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(
		await add.findByText(
			"Your changes are on an earlier version. Move them to the latest version before adding.",
		),
	).toBeVisible();
});

test("an add with a series onto a draft whose series rest on an earlier version says the draft needs Re-applying", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		seriesBaseVersion: "v6",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
	});
	const user = await open();
	const add = await openAdd(user);
	await nameIt(add, user);
	await loadWindFile(user, add);

	// Act
	await user.click(add.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(
		await add.findByText(
			"Your changes are on an earlier version. Move them to the latest version before adding.",
		),
	).toBeVisible();
});

test("an add whose series do not fit the time axis the draft's series rest on says so", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
		seriesBaseAxis: { count: 3, first: "x", last: "z", digest: "d" },
	});
	const user = await open();
	const add = await openAdd(user);
	await nameIt(add, user);
	await loadWindFile(user, add);

	// Act
	await user.click(add.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(
		await add.findByText(
			"The series do not fit the time axis the draft's series rest on, so nothing was added.",
		),
	).toBeVisible();
});

test("a duplicate takes the draft's series values whose time axis was recorded without a digest", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { "Z2 wind": new Float64Array([9, 9, 9]) } },
		},
		seriesBaseAxis: { count: 3, first: LABELS[0], last: LABELS[2] },
	});
	const user = await open();
	const duplicate = await openDuplicate(user);

	// Act
	await duplicate.findByText("3 steps");
	await user.click(duplicate.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries?.map((each) => each.name)).toEqual([
			"Z2 wind 2",
		]),
	);
	expect(
		Array.from(
			(await stored())?.values?.generators?.p_max_pu?.["Z2 wind 2"] ?? [],
		),
	).toEqual([9, 9, 9]);
});

async function removeSeriesInEdit(user: Awaited<ReturnType<typeof open>>) {
	const edit = await openEdit(user, "Z2 wind");
	await user.click(
		edit.getByRole("button", { name: "Open P max pu, 3 steps" }),
	);
	const series = within(await screen.findByRole("region", { name: "Z2 wind" }));
	await series.findByRole("grid");
	await user.click(series.getByRole("button", { name: "Remove series" }));
	await user.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Remove series",
		}),
	);
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull(),
	);
	return openEdit(user, "Z2 wind");
}

test("a value typed over a removed series is not applied once an Undo brings the series back", async () => {
	// Arrange
	const user = await open();
	const back = await removeSeriesInEdit(user);
	await user.type(back.getByRole("textbox", { name: /p_max_pu/ }), "0.5");
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Act
	await user.click(back.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(
		await back.findByText(
			"These now hold a series, which the panel does not edit: P max pu. Put back their values to apply the rest.",
		),
	).toBeVisible();
	expect(screen.getByRole("form", { name: "Edit Z2 wind" })).toBeVisible();
});

test("a series another tab removes while Edit is open leaves its untouched field out of the apply", async () => {
	// Arrange
	const user = await open();
	const edit = await openEdit(user, "Z2 wind");
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
			(part, at) => removeSeries(part, at, true),
		);
	});
	await user.clear(edit.getByRole("textbox", { name: /p_nom/ }));
	await user.type(edit.getByRole("textbox", { name: /p_nom/ }), "1000");

	// Act
	await user.click(edit.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(async () =>
		expect(
			(await stored())?.entries?.map(
				(each) => (each as { patch?: object }).patch,
			),
		).toEqual([{ p_nom: 1000 }]),
	);
});

test("a value typed in Edit is refused once another tab renames the draft's new component and gives the field a series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "New gen",
				id: "gen-1",
				body: { bus: "Z1" },
			},
		],
		series: {},
	});
	const user = await open();
	await screen.findByTestId(gridTestId.cell("New gen", "name"));
	const edit = await openEdit(user, "New gen");
	await user.type(edit.getByRole("textbox", { name: /p_max_pu/ }), "0.5");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) =>
			renameComponent(
				draft,
				{ type: "generators", name: "New gen" },
				"Renamed",
				undefined,
				{ incoming: [], componentType: "Generator", savedOf: () => undefined },
			),
		);
	});
	await loadSeries(
		"gb",
		"zonal",
		"v7",
		{ type: "generators", attribute: "p_max_pu", component: "Renamed" },
		[1, 2, 3],
		LABELS,
	);

	// Act
	await user.click(edit.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(
		await edit.findByText(
			"These now hold a series, which the panel does not edit: P max pu. Put back their values to apply the rest.",
		),
	).toBeVisible();
});

test("a series removal from a draft resting on another version does not hide the series in Edit", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		seriesBaseVersion: "v6",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});
	const user = await open();

	// Act
	const edit = await openEdit(user, "Z2 wind");

	// Assert
	expect(edit.getByText("3 steps")).toBeVisible();
});

test("a series removal from a draft resting on another version does not stop a duplicate copying the series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		seriesBaseVersion: "v6",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});
	const user = await open();

	// Act
	const duplicate = await openDuplicate(user);

	// Assert
	expect(await duplicate.findByText("3 steps")).toBeVisible();
});

test("the form's Copy dialog says its values go into the form, not the draft", async () => {
	// Arrange
	const user = await open();
	const add = await openAdd(user);

	// Act
	await user.click(
		add.getByRole("button", { name: "Copy from… for P max pu" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
	expect(
		dialog.getByRole("button", { name: "Copy into the form" }),
	).toBeVisible();
	expect(dialog.queryByText("Goes into your draft")).toBeNull();
});
