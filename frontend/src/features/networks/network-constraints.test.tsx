import type { Constraint } from "@tz-ps-conductor/sdk/generated/model/constraint";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse, http } from "msw";
import { act } from "react";
import { expect, test } from "vitest";
import {
	draftsSettled,
	loadDraft,
	readDraft,
	readDraftRecord,
	writeDraft,
	writeDraftRecord,
} from "#/features/components/draft/store";
import { storeDraft } from "#/test/draft";
import { colouredText, expressionOf } from "#/test/expression";
import { network, version } from "#/test/fixtures";
import { holdIndexedDbReads, storedInIndexedDb } from "#/test/indexed-db";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const CONSTRAINTS = "*/projects/:project/networks/:name/constraints";

const CHARGE: Constraint = {
	name: "Battery balance",
	expression:
		'sum(Link[carrier="battery charger"].p_nom) == sum(Link[carrier="battery discharger"].p_nom)',
	description: "Charger and discharger sized together",
};
const CAP: Constraint = {
	name: "Gas cap",
	expression: 'sum(Generator[carrier="gas"].p) <= 4000',
};

interface Sent {
	ifMatch: string | null;
	body: unknown;
}

function serveConstraints(
	constraints: Constraint[] | undefined,
	parent: string | null = "v-7",
) {
	const state = {
		network: network("Iberia 2035", "iberia-base", {
			version_id: "v-7",
			constraints,
		}) as Network,
		written: [] as Sent[],
	};
	server.use(
		getGetNetworkMockHandler(() => state.network),
		http.put(CONSTRAINTS, async ({ request }) => {
			const body = (await request.json()) as { constraints: Constraint[] };
			state.written.push({ ifMatch: request.headers.get("If-Match"), body });
			state.network = {
				...state.network,
				version_id: "v-8",
				constraints: body.constraints,
			};
			return HttpResponse.json(
				version(8, "Saved constraints", { parent_version_id: parent }),
			);
		}),
	);
	return state;
}

async function openPage() {
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Constraints" });
	return within(screen.getByRole("region", { name: "Constraints" }));
}

async function fillDialog(
	dialog: HTMLElement,
	values: { name?: string; description?: string; expression?: string },
) {
	for (const [label, value] of [
		["Name", values.name],
		["Description", values.description],
		["Expression", values.expression],
	] as const) {
		if (value !== undefined) {
			const box = within(dialog).getByLabelText(label);
			await userEvent.clear(box);
			await userEvent.click(box);
			await userEvent.paste(value);
		}
	}
}

test("the Constraints section lists each constraint's name, expression and description", async () => {
	// Arrange
	serveConstraints([CHARGE, CAP]);

	// Act
	const section = await openPage();

	// Assert
	expect(section.getByText("Battery balance")).toBeInTheDocument();
	expect(section.getByText(expressionOf(CHARGE.expression))).toHaveClass(
		"font-mono",
	);
	expect(
		section.getByText("Charger and discharger sized together"),
	).toBeVisible();
	expect(section.getByText("Gas cap")).toBeInTheDocument();
	expect(section.getByText(expressionOf(CAP.expression))).toBeInTheDocument();
});

test("a constraint's expression has the card's whole width, with its figures and buttons on the line above", async () => {
	// Arrange
	serveConstraints([CHARGE]);

	// Act
	const section = await openPage();

	// Assert
	const card = section.getByRole("listitem");
	const expression = section.getByText(expressionOf(CHARGE.expression));
	expect(expression.parentElement).toBe(card);
	expect(
		within(card).getByRole("button", { name: "Edit Battery balance" }),
	).toBeInTheDocument();
});

test("a network with no constraints says so and offers Add constraint", async () => {
	// Arrange
	serveConstraints(undefined);

	// Act
	const section = await openPage();

	// Assert
	expect(section.getByText(/No constraints/)).toBeInTheDocument();
	expect(section.getByRole("button", { name: "Add constraint" })).toBeEnabled();
});

test.each([
	["PyPSA", "e.g. sum(Generator.p_nom) <= 200"],
	["Calliope", "e.g. sum(Tech.flow_out) <= 60000"],
	["OSeMOSYS", null],
])(
	"on a %s network the empty expression box shows its framework's example, if any",
	async (framework, example) => {
		// Arrange
		const state = serveConstraints(undefined);
		state.network = { ...state.network, framework };
		const section = await openPage();

		// Act
		await userEvent.click(
			section.getByRole("button", { name: "Add constraint" }),
		);

		// Assert
		const dialog = await screen.findByRole("dialog", {
			name: "Add constraint",
		});
		expect(
			within(dialog).getByLabelText("Expression").getAttribute("placeholder"),
		).toBe(example);
	},
);

test("the expression label holds an icon that explains what an expression can hold", async () => {
	// Arrange
	serveConstraints(undefined);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await userEvent.hover(
		within(dialog).getByRole("button", {
			name: "What an expression can hold",
		}),
	);

	// Assert
	expect(
		await screen.findByText(/A quantity, a comparison, then a number/),
	).toBeVisible();
	expect(await screen.findByText(/Generator\[carrier="gas"\]/)).toBeVisible();
	expect(await screen.findByText(/Ctrl\+Space/)).toBeVisible();
});

test("Add constraint writes the whole list with the version's If-Match, titled by what it adds", async () => {
	// Arrange
	const state = serveConstraints([CHARGE]);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await fillDialog(dialog, {
		name: "Gas cap",
		expression: CAP.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Saved constraint Gas cap."),
	).toBeInTheDocument();
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: {
				constraints: [CHARGE, { ...CAP, description: "" }],
				title: "Add constraint Gas cap",
			},
		},
	]);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(
		await section.findByText(expressionOf(CAP.expression)),
	).toBeInTheDocument();
});

test("Editing a constraint replaces it in place, titled by its name", async () => {
	// Arrange
	const state = serveConstraints([CHARGE, CAP]);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Edit Battery balance" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Edit constraint" });
	expect(within(dialog).getByLabelText("Name")).toHaveValue("Battery balance");

	// Act
	await fillDialog(dialog, {
		name: "Battery sizes",
		expression: "sum(Link.p_nom) == 0",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Saved constraint Battery sizes."),
	).toBeInTheDocument();
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: {
				constraints: [
					{
						name: "Battery sizes",
						expression: "sum(Link.p_nom) == 0",
						description: CHARGE.description,
					},
					CAP,
				],
				title: "Edit constraint Battery sizes",
			},
		},
	]);
});

test("Deleting a constraint, once confirmed, writes the list without it, titled by its name", async () => {
	// Arrange
	const state = serveConstraints([CHARGE, CAP]);
	const section = await openPage();

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Delete Gas cap" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Delete constraint" }),
	);

	// Assert
	expect(
		await screen.findByText("Deleted constraint Gas cap."),
	).toBeInTheDocument();
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: { constraints: [CHARGE], title: "Delete constraint Gas cap" },
		},
	]);
	await waitFor(() => expect(section.queryByText("Gas cap")).toBeNull());
});

test("A refused expression is shown under the expression box and the dialog stays open", async () => {
	// Arrange
	serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, () =>
			problemResponse(422, "invalid-constraints", "A constraint is invalid.", {
				errors: [
					{
						location: "body.constraints.1.expression",
						message: "Unknown quantity Generator.pp.",
						position: 4,
					},
				],
			}),
		),
	);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await fillDialog(dialog, {
		name: "Gas cap",
		expression: "sum(Generator.pp) <= 1",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await within(dialog).findByText("Unknown quantity Generator.pp."),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Expression")).toBeInvalid();
	expect(within(dialog).getByLabelText("Name")).not.toBeInvalid();
});

test("A name already in use in any case is refused under the name box, and nothing is sent", async () => {
	// Arrange
	const state = serveConstraints([CHARGE]);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await fillDialog(dialog, {
		name: "battery BALANCE",
		expression: CAP.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"A constraint named Battery balance already exists.",
		),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).toBeInvalid();
	expect(state.written).toEqual([]);
});

test("Editing a constraint keeps its own name without calling it in use", async () => {
	// Arrange
	const state = serveConstraints([CHARGE, CAP]);
	const section = await openPage();
	await userEvent.click(section.getByRole("button", { name: "Edit Gas cap" }));
	const dialog = await screen.findByRole("dialog", { name: "Edit constraint" });

	// Act
	await fillDialog(dialog, {
		name: "gas cap",
		expression: 'sum(Generator[carrier="gas"].p) <= 3000',
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Saved constraint gas cap."),
	).toBeInTheDocument();
	expect(state.written).toHaveLength(1);
});

test("A repeated name the API refuses is shown under the name box", async () => {
	// Arrange
	serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, () =>
			problemResponse(422, "validation-failed", "Invalid request.", {
				errors: [
					{
						location: "body.constraints",
						message: "Constraint names must be distinct: Wind floor.",
					},
				],
			}),
		),
	);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await fillDialog(dialog, {
		name: "Wind floor",
		expression: CAP.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"Constraint names must be distinct: Wind floor.",
		),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).toBeInvalid();
	expect(within(dialog).getByLabelText("Expression")).not.toBeInvalid();
});

test("A framework that takes no constraints is refused at the top of the dialog", async () => {
	// Arrange
	serveConstraints(undefined);
	server.use(
		http.put(CONSTRAINTS, () =>
			problemResponse(
				422,
				"constraints-not-supported",
				"PyPSA takes no custom constraints.",
			),
		),
	);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await fillDialog(dialog, { name: "Gas cap", expression: CAP.expression });
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await within(dialog).findByText("PyPSA takes no custom constraints."),
	).toBeInTheDocument();
});

test("A stale save offers to reload, and the next save names the version reloaded", async () => {
	// Arrange
	const state = serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, async ({ request }) => {
			const ifMatch = request.headers.get("If-Match");
			state.written.push({ ifMatch, body: await request.json() });
			if (ifMatch === '"v-7"') {
				state.network = {
					...state.network,
					version_id: "v-9",
					constraints: [CHARGE, CAP],
				};
				return problemResponse(412, "precondition-failed", "stale");
			}
			return HttpResponse.json(version(10, "Saved constraints"));
		}),
	);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });
	await fillDialog(dialog, {
		name: "Wind floor",
		expression: 'sum(Generator[carrier="wind"].p) >= 10',
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await within(dialog).findByText("iberia-base changed since you opened it.");
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText("iberia-base changed since you opened it."),
		).toBeNull(),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Saved constraint Wind floor."),
	).toBeInTheDocument();
	expect(state.written.map((sent) => sent.ifMatch)).toEqual(['"v-7"', '"v-9"']);
	expect(
		(
			state.written[1]?.body as { constraints: Constraint[] } | undefined
		)?.constraints.map((constraint) => constraint.name),
	).toEqual(["Battery balance", "Gas cap", "Wind floor"]);
});

test("a saved constraint sends constraints_saved once, with the count and no name or text", async () => {
	// Arrange
	const track = startUserpilot();
	serveConstraints([CHARGE]);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await fillDialog(dialog, {
		name: "Gas cap",
		expression: CAP.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	await screen.findByText("Saved constraint Gas cap.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("constraints_saved", { count: 2 });
});

test("a deleted constraint sends constraints_saved with the count left", async () => {
	// Arrange
	const track = startUserpilot();
	serveConstraints([CHARGE, CAP]);
	const section = await openPage();

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Delete Gas cap" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Delete constraint" }),
	);

	// Assert
	await screen.findByText("Deleted constraint Gas cap.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("constraints_saved", { count: 1 });
});

test("a refused constraint save sends save_refused with the problem's slug and no text", async () => {
	// Arrange
	const track = startUserpilot();
	serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, () =>
			problemResponse(422, "invalid-constraints", "A constraint is invalid.", {
				errors: [
					{
						location: "body.constraints.1.expression",
						message: "Unknown quantity Generator.pp.",
						position: 4,
					},
				],
			}),
		),
	);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });

	// Act
	await fillDialog(dialog, {
		name: "Gas cap",
		expression: "sum(Generator.pp) <= 1",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	await within(dialog).findByText("Unknown quantity Generator.pp.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("save_refused", {
		what: "constraints",
		reason: "invalid-constraints",
	});
});

test("each constraint's expression is coloured by class", async () => {
	// Arrange
	serveConstraints([CAP]);

	// Act
	const section = await openPage();

	// Assert
	const expression = section.getByText(expressionOf(CAP.expression));
	expect(colouredText(expression)).toEqual([
		["function", "sum"],
		["type", "Generator"],
		["attribute", "carrier"],
		["value", '"gas"'],
		["attribute", "p"],
		["value", "4000"],
	]);
});

const EDIT = {
	op: "update",
	type: "generators",
	name: "ES1-ccgt",
	patch: { p_nom: 3600 },
	before: { p_nom: 3300 },
} as const;

async function saveCap() {
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });
	await fillDialog(dialog, { name: "Gas cap", expression: CAP.expression });
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await screen.findByText("Saved constraint Gas cap.");
}

test("a constraint save leaves a pending draft not stale, based on the new version", async () => {
	// Arrange
	serveConstraints([CHARGE]);
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			entries: [EDIT],
		}),
	);

	// Act
	await saveCap();

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(within(bar).getByText("1 unsaved change")).toBeInTheDocument();
	expect(within(bar).queryByText("STALE")).not.toBeInTheDocument();
});

test("a constraint save whose version has another parent than the draft's base leaves the draft stale", async () => {
	// Arrange
	serveConstraints([CHARGE], "v-6");
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			entries: [EDIT],
		}),
	);

	// Act
	await saveCap();

	// Assert
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(await within(bar).findByText("STALE")).toBeInTheDocument();
	expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-7");
});

test("on storage that keeps no history, a constraint save moves a pending draft on the version it replaced", async () => {
	// Arrange
	serveConstraints([CHARGE], null);
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			entries: [EDIT],
		}),
	);

	// Act
	await saveCap();

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(within(bar).queryByText("STALE")).not.toBeInTheDocument();
});

test("on storage that keeps no history, a constraint delete moves a pending draft on the version it replaced", async () => {
	// Arrange
	serveConstraints([CHARGE, CAP], null);
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			entries: [EDIT],
		}),
	);
	const section = await openPage();

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Delete Gas cap" }),
	);
	const confirm = await screen.findByRole("alertdialog", {
		name: "Delete Gas cap?",
	});
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Delete constraint" }),
	);
	await screen.findByText("Deleted constraint Gas cap.");

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
});

test("a constraint delete leaves a pending draft not stale, based on the new version", async () => {
	// Arrange
	serveConstraints([CHARGE, CAP]);
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			entries: [EDIT],
		}),
	);
	const section = await openPage();

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Delete Gas cap" }),
	);
	const confirm = await screen.findByRole("alertdialog", {
		name: "Delete Gas cap?",
	});
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Delete constraint" }),
	);
	await screen.findByText("Deleted constraint Gas cap.");

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(within(bar).queryByText("STALE")).not.toBeInTheDocument();
});

test("a constraint save moves a draft's series part resting on the parent and leaves its components on another base", async () => {
	// Arrange
	serveConstraints([CHARGE]);
	act(() =>
		writeDraftRecord("Iberia 2035", "iberia-base", {
			baseVersion: "v-6",
			entries: [EDIT],
			series: { generators: { p_set: { "ES1-solar": { 1: "9" } } } },
			seriesBaseVersion: "v-7",
		}),
	);

	// Act
	await saveCap();

	// Assert
	await waitFor(() =>
		expect(
			readDraftRecord("Iberia 2035", "iberia-base")?.seriesBaseVersion,
		).toBe("v-8"),
	);
	expect(readDraftRecord("Iberia 2035", "iberia-base")?.baseVersion).toBe(
		"v-6",
	);
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(await within(bar).findByText("STALE")).toBeInTheDocument();
});

test("a draft another tab stores before a constraint save lands, while this tab holds none, moves onto the new version", async () => {
	// Arrange
	serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, () => {
			storeDraft([EDIT], { baseVersion: "v-7", stamp: crypto.randomUUID() });
		}),
	);
	await loadDraft("Iberia 2035", "iberia-base");

	// Act
	await saveCap();

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
});

test("a draft another tab stores on the replaced version before a constraint save lands, over this tab's draft on another base, moves onto the new version", async () => {
	// Arrange
	serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, () => {
			storeDraft([EDIT], { baseVersion: "v-7", stamp: crypto.randomUUID() });
		}),
	);
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-3",
			entries: [EDIT],
		}),
	);
	await draftsSettled();

	// Act
	await saveCap();

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
});

test("a constraint save reports success only once the moved draft is stored", async () => {
	// Arrange
	serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, () => {
			storeDraft([EDIT], { baseVersion: "v-7", stamp: crypto.randomUUID() });
			setTimeout(holdIndexedDbReads(), 100);
		}),
	);
	await loadDraft("Iberia 2035", "iberia-base");

	// Act
	await saveCap();

	// Assert
	expect(
		storedInIndexedDb("conductor", "drafts", "Iberia 2035/iberia-base"),
	).toMatchObject({ baseVersion: "v-8" });
});

test("what another tab drafts before a constraint save lands is kept, its parts moved or left by their bases", async () => {
	// Arrange
	const series = { generators: { p_max_pu: { "ES1-ccgt": { "0": "0.5" } } } };
	const wind = {
		op: "update",
		type: "generators",
		name: "ES2-wind",
		patch: { p_nom: 900 },
		before: { p_nom: 800 },
	} as const;
	serveConstraints([CHARGE]);
	server.use(
		http.put(CONSTRAINTS, () => {
			storeDraft([EDIT, wind], {
				baseVersion: "v-7",
				series,
				seriesBaseVersion: "v-6",
				stamp: crypto.randomUUID(),
			});
		}),
	);
	act(() =>
		writeDraftRecord("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			entries: [EDIT],
			series: {},
		}),
	);

	// Act
	await saveCap();

	// Assert
	await waitFor(() =>
		expect(readDraftRecord("Iberia 2035", "iberia-base")).toEqual({
			baseVersion: "v-8",
			entries: [EDIT, wind],
			series,
			seriesBaseVersion: "v-6",
		}),
	);
});
