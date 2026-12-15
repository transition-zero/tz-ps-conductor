import type {
	Constraint,
	ConstraintCheckRequest,
} from "@tz-ps-conductor/sdk/generated/model";
import { getCheckNetworkConstraintsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, NETWORK } from "@/test/components";
import {
	holdIndexedDbWrites,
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
import { toast } from "@/ui/toast";

const KEY = draftKey("gb", "zonal");
const PAGE = `${NETWORK}/components/custom_constraints`;

const WIND: Constraint = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
	description: "At least 40% of demand from wind",
};
const GAS: Constraint = {
	name: "gas_cap",
	expression: "sum(Generator.p_nom) <= 2000",
	description: "",
};

let checks: ConstraintCheckRequest[];

// Refuses p_nmo, as the server does for an attribute the type does not have.
const refusingCheck = () =>
	getCheckNetworkConstraintsMockHandler(async ({ request }) => {
		const body = (await request.json()) as ConstraintCheckRequest;
		checks.push(body);
		// The API refuses the whole check for one expression holding NUL.
		if (body.constraints.some(({ expression }) => expression.includes("\0")))
			throw HttpResponse.json(
				{ type: "about:blank", title: "Invalid", status: 422 },
				{ status: 422 },
			);
		return {
			constraints: body.constraints.map(({ name, expression }) => ({
				name,
				problems: expression.includes("p_nmo")
					? [
							{
								severity: "error" as const,
								message: "No attribute p_nmo.",
								position: 0,
								end: 1,
							},
						]
					: [],
				quantities: [],
			})),
		};
	});

beforeEach(() => {
	checks = [];
	arrange({ supportsConstraints: true, constraints: [WIND, GAS] });
	server.use(refusingCheck());
});

afterEach(() => {
	vi.restoreAllMocks();
});

const nameCells = (name: string) =>
	screen
		.queryAllByRole("gridcell")
		.filter(
			(each) =>
				each.getAttribute("col-id") === "name" &&
				each.textContent?.includes(name),
		);

// A row the draft adds is keyed by its create's id, which the import makes up.
const findAdded = (name: string) =>
	waitFor(() => {
		const [found] = nameCells(name);
		if (found === undefined) throw new Error(`No row named ${name}`);
		return found;
	});

async function open() {
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
}

const csv = (text: string) =>
	new File([text], "constraints.csv", { type: "text/csv" });

async function upload(text: string) {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add custom constraints" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import CSV…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import custom constraints" }),
	);
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (input === null) throw new Error("No file input");
	await userEvent.upload(input, csv(text));
	return dialog;
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { constraints?: unknown[] }
		| undefined;
}

// Opens the reason's rows, which are drawn only while open.
async function rowsOf(dialog: ReturnType<typeof within>, text: string) {
	const summary = dialog.getByText(text).closest("summary");
	const details = summary?.closest("details");
	if (
		summary === null ||
		summary === undefined ||
		details === null ||
		details === undefined
	)
		throw new Error("No details");
	if (!details.open) await userEvent.click(summary);
	return [...details.querySelectorAll("ul li")].map((each) => each.textContent);
}

const FILE = [
	"Name,Expression,Description",
	"WIND_SHARE,sum(Generator.p_nom) <= 3000,",
	"solar_floor,sum(Generator.p_nom) >= 10,A new one",
].join("\n");

test("Import matches name, expression and description, a name ignoring case, and writes the constraint part", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(FILE);
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 custom constraint changed · 1 added",
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 custom constraints" }),
	);

	// Assert
	expect((await stored())?.constraints).toEqual([
		{
			op: "update",
			type: "custom_constraints",
			name: "wind_share",
			patch: { expression: "sum(Generator.p_nom) <= 3000" },
			before: { expression: WIND.expression },
		},
		expect.objectContaining({
			op: "create",
			type: "custom_constraints",
			name: "solar_floor",
			body: {
				expression: "sum(Generator.p_nom) >= 10",
				description: "A new one",
			},
		}),
	]);
	expect(await findAdded("solar_floor")).toBeVisible();
});

test("the preview names a constraint the file gives in another case as the table does, not as renamed", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(FILE);

	// Assert
	await dialog.findByRole("status");
	const [first] = dialog
		.getByRole("table", { name: "Rows to import" })
		.querySelectorAll("tbody tr");
	expect(
		within(first as HTMLElement).getAllByRole("cell")[0],
	).toHaveTextContent(/^wind_share$/);
});

test("Undo import takes the whole import back", async () => {
	// Arrange
	await open();
	const dialog = await upload(FILE);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 2 custom constraints" }),
	);
	await findAdded("solar_floor");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Undo import" }),
	);

	// Assert
	await waitFor(() => expect(nameCells("solar_floor")).toEqual([]));
	expect((await stored())?.constraints ?? []).toEqual([]);
});

test("Rename adds a constraint whose name is taken in another case under the next name free in any case", async () => {
	// Arrange
	arrange({
		supportsConstraints: true,
		constraints: [WIND, GAS, { ...GAS, name: "Wind_Share 2" }],
	});
	await open();
	const dialog = await upload(FILE);
	await dialog.findByRole("status");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 custom constraints" }),
	);

	// Assert
	expect(await findAdded("WIND_SHARE 3")).toBeVisible();
	expect(
		((await stored())?.constraints ?? []).map(
			(entry) => (entry as { op: string; name: string }).name,
		),
	).toEqual(["WIND_SHARE 3", "solar_floor"]);
});

test("a row whose name matches both a saved constraint and a stale draft's add of it in another case updates neither", async () => {
	// Arrange
	const added = {
		op: "create",
		type: "custom_constraints",
		name: "GAS_CAP",
		id: "stale",
		body: { expression: "sum(Generator.p) == 0" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [],
		constraints: [added],
		series: {},
	});
	await open();

	// Act
	const dialog = await upload(
		[
			"name,expression",
			"gas_cap,sum(Generator.p_nom) <= 1",
			"fine,sum(Generator.p_nom) <= 2",
		].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(
		await rowsOf(
			dialog,
			"1 row matches more than one custom constraint in your draft",
		),
	).toEqual(["Row 2 · gas_cap"]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	await waitFor(async () =>
		expect(
			((await stored())?.constraints ?? []).map(
				(entry) => (entry as { name: string }).name,
			),
		).toEqual(["GAS_CAP", "fine"]),
	);
	expect((await stored())?.constraints?.[0]).toEqual(added);
});

test("a row whose name another row gives in another case, a blank name or a name holding NUL is left out", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		[
			"name,expression",
			"solar,sum(Generator.p_nom) >= 1",
			"SOLAR,sum(Generator.p_nom) >= 2",
			" ,sum(Generator.p_nom) >= 3",
			"bad\u0000name,sum(Generator.p_nom) >= 4",
			"fine,sum(Generator.p_nom) >= 5",
		].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(await rowsOf(dialog, "2 rows share a name with another row")).toEqual([
		"Row 2 · solar",
		"Row 3 · SOLAR",
	]);
	expect(await rowsOf(dialog, "1 row has no name")).toEqual(["Row 4"]);
	expect(
		await rowsOf(dialog, "1 row has a name a custom constraint can't take"),
	).toEqual(["Row 5 · bad\u0000name"]);
});

test("a row with an expression error, by the instant check or the server's, is listed with it and not added", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		[
			"name,expression",
			"syntax,sum(Generator.p_nom <= 2500",
			"typo,sum(Generatr.p_nom) <= 2500",
			"server,sum(Generator.p_nmo) <= 2500",
			"fine,sum(Generator.p_nom) <= 2500",
		].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(await rowsOf(dialog, "expression: 3 rows have an error")).toEqual([
		"Row 2 · syntax · Expected `,` or `)`, but found the end.",
		"Row 3 · typo · PyPSA has no component type `Generatr`.",
		"Row 4 · server · No attribute p_nmo.",
	]);
	const sent = checks.flatMap((check) =>
		check.constraints.map(({ expression }) => expression),
	);
	expect(sent).toContain("sum(Generator.p_nmo) <= 2500");
	expect(sent).not.toContain("sum(Generator.p_nom <= 2500");

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	expect(
		((await stored())?.constraints ?? []).map(
			(entry) => (entry as { name: string }).name,
		),
	).toEqual(["fine"]);
});

test("a row with no expression is left out, as the form refuses it", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,expression", "blank,", "fine,sum(Generator.p_nom) <= 1"].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(await rowsOf(dialog, "1 row has no expression")).toEqual([
		"Row 2 · blank",
	]);
});

test("a check that fails keeps the review but refuses to import unchecked expressions", async () => {
	// Arrange
	server.use(
		getCheckNetworkConstraintsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "about:blank",
					title: "Conflict",
					status: 409,
					detail: "The network moved on while it was checked.",
				},
				{ status: 409 },
			);
		}),
	);
	await open();

	// Act
	const dialog = await upload(FILE);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Couldn't check: The network moved on while it was checked.",
	);
	expect(dialog.getByRole("status")).toHaveTextContent(
		"1 custom constraint changed · 1 added",
	);
	expect(
		dialog.getByRole("button", { name: "Import 2 custom constraints" }),
	).toBeDisabled();
});

test("dropping a .csv on the window opens the import with it", async () => {
	// Arrange
	await open();
	const dataTransfer = {
		files: [csv(FILE)],
		types: ["Files"],
		dropEffect: "none",
	};

	// Act
	fireEvent(
		document.body,
		createEvent.dragOver(document.body, { dataTransfer }),
	);
	fireEvent(document.body, createEvent.drop(document.body, { dataTransfer }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import custom constraints" }),
	);
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 custom constraint changed · 1 added",
	);
});

test("choosing Rename from the keyboard keeps the choice and its focus, and the copy is checked as an add", async () => {
	// Arrange
	const refused = "sum(Generator.p_nmo) <= 2000";
	arrange({
		supportsConstraints: true,
		constraints: [WIND, { ...GAS, expression: refused }],
	});
	server.use(refusingCheck());
	await open();
	const dialog = await upload(`name,expression\ngas_cap,${refused}\n`);
	await dialog.findByText("Nothing to import. The file matches the table.");
	const rename = dialog.getByRole("button", { name: "Rename" });
	act(() => dialog.getByRole("button", { name: "Update" }).focus());

	// Act
	await userEvent.keyboard("{ArrowRight}{ArrowRight}{Enter}");

	// Assert
	expect(
		await dialog.findByText("expression: 1 row has an error"),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Import" })).toBeDisabled();
	expect(rename).toBeInTheDocument();
	expect(rename).toHaveAttribute("aria-pressed", "true");
	expect(rename).toHaveFocus();
	expect(await rowsOf(dialog, "expression: 1 row has an error")).toEqual([
		"Row 2 · gas_cap · No attribute p_nmo.",
	]);
});

test("an expression holding NUL in a quoted name is listed on its own row and not sent, so the other rows are still checked", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		[
			"name,expression",
			'nul,"sum(Generator[carrier=""a\u0000b""].p) <= 1"',
			"fine,sum(Generator.p_nom) <= 2",
		].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(await rowsOf(dialog, "expression: 1 row has an error")).toEqual([
		"Row 2 · nul · An expression cannot hold the NUL character",
	]);
	const sent = checks.flatMap((check) =>
		check.constraints.map(({ expression }) => expression),
	);
	expect(sent).toContain("sum(Generator.p_nom) <= 2");
	expect(sent.filter((expression) => expression.includes("\0"))).toEqual([]);
});

test("a constraint the file changes to an expression the server refuses is listed and keeps its expression", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		[
			"name,expression",
			"WIND_SHARE,sum(Generator.p_nmo) <= 1",
			"fine,sum(Generator.p_nom) <= 2",
		].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(await rowsOf(dialog, "expression: 1 row has an error")).toEqual([
		"Row 2 · WIND_SHARE · No attribute p_nmo.",
	]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	expect(
		((await stored())?.constraints ?? []).map(
			(entry) => (entry as { op: string; name: string }).op,
		),
	).toEqual(["create"]);
});

test("a row named as an added constraint's create id is added, not told the draft renames it", async () => {
	// Arrange
	await open();
	const first = await upload(FILE);
	await userEvent.click(
		await first.findByRole("button", { name: "Import 2 custom constraints" }),
	);
	await findAdded("solar_floor");
	const created = ((await stored())?.constraints ?? []).find(
		(entry) => (entry as { op: string }).op === "create",
	) as { id: string };

	// Act
	const dialog = await upload(
		`name,expression\n${created.id},sum(Generator.p_nom) <= 7\n`,
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	await waitFor(async () =>
		expect(
			((await stored())?.constraints ?? []).map(
				(entry) => (entry as { name: string }).name,
			),
		).toContain(created.id),
	);
});

test("an import that leaves the draft empty can still be undone", async () => {
	// Arrange
	await open();
	const first = await upload(
		"name,expression\ngas_cap,sum(Generator.p_nom) <= 1000\n",
	);
	await userEvent.click(
		await first.findByRole("button", { name: "Import 1 custom constraint" }),
	);
	await waitFor(async () =>
		expect((await stored())?.constraints ?? []).toHaveLength(1),
	);

	// Act
	const second = await upload(`name,expression\ngas_cap,${GAS.expression}\n`);
	await userEvent.click(
		await second.findByRole("button", { name: "Import 1 custom constraint" }),
	);
	await waitFor(async () =>
		expect((await stored())?.constraints ?? []).toEqual([]),
	);
	await waitFor(() =>
		expect(screen.getAllByRole("button", { name: "Undo import" })).toHaveLength(
			1,
		),
	);
	await userEvent.click(screen.getByRole("button", { name: "Undo import" }));

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { expression: "sum(Generator.p_nom) <= 1000" },
				before: { expression: GAS.expression },
			},
		]),
	);
});

test("a check that fails refuses the import whichever choice the file takes", async () => {
	// Arrange
	server.use(
		getCheckNetworkConstraintsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "about:blank",
					title: "Busy",
					status: 503,
					detail: "The network is being saved.",
				},
				{ status: 503 },
			);
		}),
	);
	await open();
	const dialog = await upload(
		`name,expression,description\ngas_cap,${GAS.expression},New words\nsolar_floor,sum(Generator.p_nom) >= 10,\n`,
	);
	await dialog.findByRole("button", { name: "Import 2 custom constraints" });
	const update = dialog.getByRole("button", { name: "Update" });
	const rename = dialog.getByRole("button", { name: "Rename" });

	// Act
	await userEvent.click(rename);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Couldn't check: The network is being saved.",
	);
	expect(
		dialog.getByRole("button", { name: "Import 2 custom constraints" }),
	).toBeDisabled();
	expect(rename).toBeInTheDocument();
	expect(rename).toHaveFocus();

	// Act
	await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{Enter}");

	// Assert
	expect(update).toHaveAttribute("aria-pressed", "true");
	expect(update).toHaveFocus();
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"Couldn't check: The network is being saved.",
	);
	expect(
		dialog.getByRole("button", { name: "Import 2 custom constraints" }),
	).toBeDisabled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Skip" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"Couldn't check: The network is being saved.",
	);
	expect(dialog.getByRole("status")).toHaveTextContent("1 added");
	expect(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	).toBeDisabled();
});

test("a name the file guards against a spreadsheet is added as the API stores it, and matches it on the next import", async () => {
	// Arrange
	const file = `name,expression\n"'\tCap",sum(Generator.p_nom) <= 5\n`;
	await open();

	// Act
	const first = await upload(file);
	await userEvent.click(
		await first.findByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	await waitFor(async () =>
		expect(
			((await stored())?.constraints ?? []).map(
				(entry) => (entry as { name: string }).name,
			),
		).toEqual(["Cap"]),
	);

	// Act
	const second = await upload(file);

	// Assert
	expect(
		await second.findByText("Nothing to import. The file matches the table."),
	).toBeVisible();
});

test("an expression cell that holds only a guarded blank is no expression", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,expression", `blank,"'\t"`, "fine,sum(Generator.p_nom) <= 1"].join(
			"\n",
		),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(await rowsOf(dialog, "1 row has no expression")).toEqual([
		"Row 2 · blank",
	]);
});

test("the toast does not count a change another tab's draft already holds", async () => {
	// Arrange
	await open();
	const dialog = await upload(
		"name,expression\ngas_cap,sum(Generator.p_nom) <= 1000\n",
	);
	await dialog.findByRole("button", { name: "Import 1 custom constraint" });
	const theirs = {
		op: "update",
		type: "custom_constraints",
		name: "gas_cap",
		patch: { expression: "sum(Generator.p_nom) <= 1000" },
		before: { expression: GAS.expression },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		constraints: [theirs],
		stamp: "another-tab",
	});
	const toasts = vi.spyOn(toast, "add");

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([theirs]),
	);
	await act(async () => draftsSettled());
	expect(toasts.mock.calls.map(([options]) => options.title)).not.toContain(
		"1 custom constraint in your draft",
	);
});

test("an import over another tab's write it has not heard of adds nothing, and its toast counts nothing", async () => {
	// Arrange
	await open();
	const dialog = await upload(
		"name,expression\nsolar_floor,sum(Generator.p_nom) >= 10\n",
	);
	await dialog.findByRole("button", { name: "Import 1 custom constraint" });
	const theirs = {
		op: "create",
		type: "custom_constraints",
		name: "solar_floor",
		id: "theirs",
		body: { expression: "sum(Generator.p_nom) >= 1" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		constraints: [theirs],
		stamp: "another-tab",
	});
	// A toast closes once its step is stale, so a claim may not stay on screen to see.
	const toasts = vi.spyOn(toast, "add");

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(toasts.mock.calls.map(([options]) => options.title)).not.toContain(
		"1 custom constraint in your draft",
	);
	expect((await stored())?.constraints).toEqual([theirs]);
});

test("choosing the file again after a failed check asks the server again", async () => {
	// Arrange
	let busy = true;
	let asked = 0;
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			if (body.constraints.some(({ name }) => name.startsWith("Import ")))
				asked += 1;
			if (busy)
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Busy",
						status: 503,
						detail: "The network is being saved.",
					},
					{ status: 503 },
				);
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
	);
	await open();
	const dialog = await upload(FILE);
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Couldn't check: The network is being saved.",
	);
	busy = false;
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (input === null) throw new Error("No file input");

	// Act
	await userEvent.upload(input, csv(FILE));

	// Assert
	expect(
		await dialog.findByRole("button", { name: "Import 2 custom constraints" }),
	).toBeEnabled();
	expect(dialog.queryByRole("alert")).toBeNull();
	expect(asked).toBe(2);
});

test("a check that fails keeps the rows refused without it in the review", async () => {
	// Arrange
	server.use(
		getCheckNetworkConstraintsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "about:blank",
					title: "Busy",
					status: 503,
					detail: "The network is being saved.",
				},
				{ status: 503 },
			);
		}),
	);
	await open();

	// Act
	const dialog = await upload(
		[
			"name,expression",
			'nul,"sum(Generator[carrier=""a\u0000b""].p) <= 1"',
			"fine,sum(Generator.p_nom) <= 2",
		].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Couldn't check: The network is being saved.",
	);
	expect(dialog.getByRole("status")).toHaveTextContent("1 added");
	expect(await rowsOf(dialog, "expression: 1 row has an error")).toEqual([
		"Row 2 · nul · An expression cannot hold the NUL character",
	]);
	expect(
		dialog.getByRole("button", { name: "Import 1 custom constraint" }),
	).toBeDisabled();
});

test("an import writes over an expression that spans lines, as it writes whole values", async () => {
	// Arrange
	const spread = { ...GAS, expression: "sum(Generator.p_nom)\n<= 2000" };
	arrange({ supportsConstraints: true, constraints: [WIND, spread] });
	server.use(refusingCheck());
	await open();
	const dialog = await upload(
		"name,expression\ngas_cap,sum(Generator.p_nom) <= 2500\n",
	);

	// Act
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 custom constraint" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toEqual([
			{
				op: "update",
				type: "custom_constraints",
				name: "gas_cap",
				patch: { expression: "sum(Generator.p_nom) <= 2500" },
				before: { expression: spread.expression },
			},
		]),
	);
	expect(screen.queryByText(/spans several lines/)).toBeNull();
});

test("the toast offers no Undo for an import whose step a later write replaced before it was stored", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const dialog = await upload(FILE);
	const importButton = await dialog.findByRole("button", {
		name: "Import 2 custom constraints",
	});
	const release = holdIndexedDbWrites();
	await user.click(importButton);
	await findAdded("solar_floor");

	// Act
	act(() =>
		screen.getByTestId(gridTestId.cell("gas_cap", "expression")).focus(),
	);
	await user.keyboard("{Enter}");
	fireEvent.change(
		await screen.findByRole("textbox", { name: "Expression of gas_cap" }),
		{ target: { value: "sum(Generator.p_nom) <= 2500" } },
	);
	await user.keyboard("{Enter}");
	release();

	// Assert
	expect(
		await screen.findByText("2 custom constraints in your draft"),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Undo import" })).toBeNull();
});
