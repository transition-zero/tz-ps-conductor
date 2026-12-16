import type {
	ComponentBody,
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test, vi } from "vitest";
import {
	ComponentPanel,
	type PanelMode,
} from "@/features/component-panel/component-panel";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeSeries } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { arrange, field, GENERIC } from "@/test/components";
import {
	cleanup,
	fireEvent,
	renderWithQuery,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const REFERENCE: FieldDescription["references"] = {
	kind: "component",
	component_types: ["Bus"],
	type_from_field: null,
	component_type: null,
	strength: "required",
	also_catalogue: false,
};

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: REFERENCE,
	},
	{
		...field("carrier", { value_type: "string", rank: 2 }),
		references: {
			...REFERENCE,
			component_types: ["Carrier"],
			strength: "advisory",
		} as FieldDescription["references"],
	},
	{
		...field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
		description:
			"Nominal power for limits in optimization. Ignored if `p_nom_extendable=True`.",
	},
	field("committable", { value_type: "bool", default: false, rank: 4 }),
	field("marginal_cost", { group: "capacity", rank: 5 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const DESCRIPTION: ComponentTypeDescription = {
	component_type: "Generator",
	url_token: "generators",
	display: GENERIC,
	fields: FIELDS,
	port_families: [],
	referenced_by: [],
};

const BODY = {
	component_type: "Generator",
	name: "G1",
	bus: "Z1",
	carrier: "gas",
	p_nom: 100,
	committable: true,
} as ComponentBody;

const ROW: DraftRow = { key: "G1", body: BODY, saved: BODY, changed: [] };

const SERIES = { p_max_pu: { G1: 24 } };

const COLOURS = new Map([["gas", "#123456"]]);

beforeEach(() => {
	arrange({
		rows: {
			buses: [{ component_type: "Bus", name: "Z1" }] as ComponentBody[],
			carriers: [
				{ component_type: "Carrier", name: "gas", color: "#123456" },
			] as ComponentBody[],
		},
	});
});

function stubScope(): EditScope {
	return {
		key: "gb/zonal/generators/v7",
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		base: "v7",
		type: "generators",
		tokens: new Map([
			["Bus", "buses"],
			["Carrier", "carriers"],
			["Generator", "generators"],
		]),
		fields: FIELDS,
		edit: vi.fn(),
		revert: vi.fn(),
		revertible: () => false,
		editCells: vi.fn(),
		importRows: vi.fn(),
		revertCells: vi.fn(),
		rename: vi.fn(),
		namesInUse: () => new Set(["G1"]),
		nameOf: (text: string) => text.trim(),
		nameProblem: () => undefined,
		nameKey: (text: string) => text.trim(),
		editable: () => true,
		coloursInUse: () => new Set(),
		addRow: vi.fn(),
		addComponents: vi.fn(),
		applyEdit: vi.fn(),
		retry: vi.fn(),
	};
}

function show(
	mode: PanelMode,
	{
		withAdd = true,
		closable = true,
		onCancel = vi.fn(),
		fields = FIELDS,
		scope = stubScope(),
		series = SERIES as TypeSeries,
		writable = true,
	} = {},
) {
	const editing = { ...scope, fields };
	renderWithQuery(
		<ComponentPanel
			mode={mode}
			description={{ ...DESCRIPTION, fields }}
			fields={fields}
			series={series}
			colours={COLOURS}
			headingId="panel-heading"
			onClose={closable ? vi.fn() : undefined}
			editing={editing}
			writable={writable}
			noun={{ one: "generator", other: "generators" }}
			add={withAdd ? editing.addComponents : undefined}
			liveRow={(row) => row}
			onAdded={vi.fn()}
			onUnsavedChange={vi.fn()}
			onDone={vi.fn()}
			onCancel={closable ? onCancel : undefined}
		/>,
	);
	return within(document.body);
}

const dotOf = (input: HTMLElement) =>
	input.closest('[data-slot="input-group"]')?.querySelector("[style]");

test("each control shows read-only in view mode and takes input in edit mode", async () => {
	// Arrange
	const view = show({ kind: "view", row: ROW });

	// Assert
	const nominal = view.getByRole("textbox", { name: /p_nom/ });
	expect(nominal).toHaveAttribute("readonly");
	expect(nominal).toHaveValue("100");
	expect(view.getByText("MW")).toBeVisible();
	expect(view.getByRole("switch", { name: /committable/ })).toHaveAttribute(
		"aria-readonly",
		"true",
	);
	expect(dotOf(view.getByRole("textbox", { name: /carrier/ }))).toHaveStyle({
		backgroundColor: "#123456",
	});
	expect(view.getByText("Time series")).toBeVisible();

	// Act
	cleanup();
	const edit = show({ kind: "edit", row: ROW });

	// Assert
	const editable = edit.getByRole("textbox", { name: /p_nom/ });
	expect(editable).not.toHaveAttribute("readonly");
	expect(editable).toHaveValue("100");
	const carrier = edit.getByRole("combobox", { name: /carrier/ });
	expect(carrier).toHaveValue("gas");
	await waitFor(() =>
		expect(dotOf(carrier)).toHaveStyle({ backgroundColor: "#123456" }),
	);
	expect(edit.getByRole("switch", { name: /committable/ })).not.toHaveAttribute(
		"aria-readonly",
		"true",
	);
	expect(edit.getByText(/^\d+ steps?$/)).toBeVisible();
});

test("view mode shows no series for a field whose series the draft removes", async () => {
	// Arrange
	const panel = show({
		kind: "view",
		row: ROW,
		removed: new Set(["p_max_pu"]),
	});

	// Assert
	expect(panel.queryByText("Time series")).toBeNull();
	await userEvent.click(panel.getByRole("button", { name: /^Operation/ }));
	expect(panel.getByText("Edited in your draft")).toBeVisible();
});

test("a field shows the same control in view, add and edit", () => {
	// Arrange
	const controls = (mode: PanelMode) => {
		cleanup();
		const panel = show(mode);
		const roleOf = (label: RegExp) =>
			panel
				.getAllByLabelText(label)
				.map((each) => each.getAttribute("role") ?? each.tagName.toLowerCase())
				.join(" ");
		return [roleOf(/^p_nom/), roleOf(/^committable/)];
	};

	// Act
	const shown = {
		view: controls({ kind: "view", row: ROW }),
		add: controls({ kind: "add" }),
		edit: controls({ kind: "edit", row: ROW }),
	};

	// Assert
	expect(shown).toEqual({
		view: ["input", "switch input"],
		add: ["input", "switch input"],
		edit: ["input", "switch input"],
	});
});

test("an editable field with no default shows no placeholder", () => {
	// Arrange
	const row = ROW;

	// Act
	const panel = show({ kind: "edit", row });

	// Assert
	expect(
		panel.getByRole("textbox", { name: /marginal_cost/ }),
	).not.toHaveAttribute("placeholder");
});

test("edit mode needs no add from its host", () => {
	// Arrange
	const mode: PanelMode = { kind: "edit", row: ROW };

	// Act
	const panel = show(mode, { withAdd: false });

	// Assert
	expect(panel.getByRole("form", { name: "G1" })).toBeVisible();
});

test("Close shows only where the host gives a way to close", () => {
	// Arrange
	const modes: PanelMode[] = [
		{ kind: "view", row: ROW },
		{ kind: "edit", row: ROW },
	];
	const closeButtons = (closable: boolean) =>
		modes.map((mode) => {
			cleanup();
			return show(mode, { closable }).queryAllByRole("button", {
				name: "Close",
			}).length;
		});

	// Act
	const shown = {
		closable: closeButtons(true),
		unclosable: closeButtons(false),
	};

	// Assert
	expect(shown).toEqual({ closable: [1, 1], unclosable: [0, 0] });
});

test("a series field's label does not point at its Time series badge", () => {
	// Arrange
	const view = show({ kind: "view", row: ROW });

	// Act
	const label = view.getByText("p_max_pu").parentElement;

	// Assert
	expect(label?.tagName).not.toBe("LABEL");
});

test("a value edited in the draft is described as such on its control", () => {
	// Arrange
	const row: DraftRow = {
		...ROW,
		status: "updated",
		changed: ["p_nom"],
		body: { ...BODY, p_nom: 120 } as ComponentBody,
	};

	// Act
	const view = show({ kind: "view", row });

	// Assert
	expect(
		view.getByRole("textbox", { name: /p_nom/ }),
	).toHaveAccessibleDescription("P nom Edited in your draft");
	expect(
		view.getByRole("textbox", { name: /marginal_cost/ }),
	).toHaveAccessibleDescription("Marginal cost");
});

const MODES: [string, PanelMode][] = [
	["view", { kind: "view", row: ROW }],
	["add", { kind: "add" }],
	["edit", { kind: "edit", row: ROW }],
];

test.each(MODES)(
	"in %s, a field's ⓘ opens its help on click, which stays open",
	async (_, mode) => {
		// Arrange
		const panel = show(mode);

		// Act
		await userEvent.click(panel.getByRole("button", { name: "About P nom" }));
		await userEvent.unhover(panel.getByRole("button", { name: "About P nom" }));

		// Assert
		const help = await panel.findByRole("dialog", { name: "P nom" });
		expect(help).toHaveTextContent(
			"Nominal power for limits in optimization. Ignored if p_nom_extendable=True.",
		);
		expect(within(help).getByText("p_nom_extendable=True").tagName).toBe(
			"CODE",
		);
		expect(within(help).getByText("p_nom")).toBeVisible();
		expect(within(help).getByText("MW")).toBeVisible();
	},
);

test("a field's help is reached with Tab and opened with Enter, and its Escape leaves the panel open", async () => {
	// Arrange
	const onCancel = vi.fn();
	const panel = show({ kind: "add" }, { onCancel });
	panel.getByRole("textbox", { name: "p_nom" }).focus();

	// Act
	await userEvent.tab();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await panel.findByRole("dialog", { name: "P nom" })).toBeVisible();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(panel.queryByRole("dialog", { name: "P nom" })).toBeNull(),
	);
	expect(onCancel).not.toHaveBeenCalled();
	expect(panel.getByRole("button", { name: "About P nom" })).toHaveFocus();
});

test("a field with no description, no unit and a name that is its label has no ⓘ", () => {
	// Arrange
	const fields = FIELDS.map((each) =>
		each.name === "marginal_cost"
			? { ...each, display_name: "marginal_cost" }
			: each,
	);

	// Act
	const panel = show({ kind: "view", row: ROW }, { fields });

	// Assert
	expect(
		panel.queryByRole("button", { name: "About marginal_cost" }),
	).toBeNull();
});

test.each(MODES)(
	"in %s, the name in a field's border is its control's whole accessible name",
	(_, mode) => {
		// Act
		const panel = show(mode);

		// Assert
		expect(panel.getByRole("textbox", { name: "p_nom" })).toBeVisible();
		expect(panel.getByRole("switch", { name: "committable" })).toBeVisible();
		expect(panel.getByText("p_nom")).toBeVisible();
	},
);

test.each(MODES)(
	"in %s, a field is labelled by its name, with its display name in the label's tooltip and the control's description",
	async (_, mode) => {
		// Arrange
		const panel = show(mode);
		expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
		expect(
			panel.getByRole("textbox", { name: "p_nom" }),
		).toHaveAccessibleDescription("P nom");

		// Act
		await userEvent.hover(panel.getByText("p_nom"));

		// Assert
		await waitFor(() =>
			expect(
				document.querySelector("[data-slot=tooltip-content]"),
			).toHaveTextContent("P nom"),
		);
		expect(panel.getByRole("textbox", { name: "p_nom" })).toBeVisible();
	},
);

test("a group's header toggles between its set fields and all of them", async () => {
	// Arrange
	const panel = show({ kind: "edit", row: ROW }, { fields: SEARCHED });
	const capacity = panel.getByRole("button", { name: /^Capacity/ });
	expect(capacity).toHaveAttribute("aria-expanded", "false");
	expect(panel.queryByRole("textbox", { name: "ramp_limit_up" })).toBeNull();

	// Act
	await userEvent.click(capacity);

	// Assert
	expect(capacity).toHaveAttribute("aria-expanded", "true");
	expect(panel.getByRole("textbox", { name: "ramp_limit_up" })).toBeVisible();

	// Act
	await userEvent.click(capacity);

	// Assert
	expect(capacity).toHaveAttribute("aria-expanded", "false");
	expect(panel.queryByRole("textbox", { name: "ramp_limit_up" })).toBeNull();
});

test("a field given a value stays in its group's Set view while it is cleared to be retyped", async () => {
	// Arrange
	const panel = show({ kind: "add" }, { fields: SEARCHED });
	const capacity = panel.getByRole("button", { name: /^Capacity/ });
	await userEvent.click(capacity);
	await userEvent.type(
		panel.getByRole("textbox", { name: "ramp_limit_up" }),
		"0.5",
	);
	await userEvent.click(capacity);
	const ramp = panel.getByRole("textbox", { name: "ramp_limit_up" });

	// Act
	await userEvent.clear(ramp);

	// Assert
	expect(ramp).toBeVisible();
	expect(ramp).toHaveFocus();
});

test("a group's header counts its set fields", async () => {
	// Arrange
	const view = show({ kind: "view", row: ROW });

	// Assert
	expect(view.getByRole("button", { name: /^Capacity/ })).toHaveTextContent(
		"Capacity1 of 2 set",
	);

	// Act
	cleanup();
	const add = show({ kind: "add" });

	// Assert
	const capacity = add.getByRole("button", { name: /^Capacity/ });
	expect(capacity).toHaveTextContent("Capacity0 of 2 set");

	// Act
	await userEvent.type(add.getByRole("textbox", { name: "p_nom" }), "5");

	// Assert
	expect(capacity).toHaveTextContent("Capacity1 of 2 set");
});

test("an editable field's placeholder reads an unbounded default as ∞", () => {
	// Arrange
	const fields = [
		...FIELDS,
		field("p_nom_max", { group: "capacity", default: "Infinity", rank: 6 }),
	];

	// Act
	const panel = show({ kind: "add" }, { fields });

	// Assert
	expect(panel.getByRole("textbox", { name: "p_nom_max" })).toHaveAttribute(
		"placeholder",
		"default ∞",
	);
});

test.each(MODES)("in %s, a number's NaN default is no default", (_, mode) => {
	// Arrange
	const fields = [
		...FIELDS,
		field("ramp_limit_start_up", {
			group: "capacity",
			default: "NaN",
			rank: 6,
		}),
		field("ramp_limit_shut_down", {
			group: "capacity",
			default: Number.NaN,
			rank: 7,
		}),
	];

	// Act
	const panel = show(mode, { fields });

	// Assert
	for (const name of ["ramp_limit_start_up", "ramp_limit_shut_down"]) {
		const input = panel.getByRole("textbox", { name });
		expect(input.getAttribute("placeholder") ?? "").not.toContain("NaN");
	}
});

test.each(MODES)(
	"in %s, a text field's NaN default is a default",
	(_, mode) => {
		// Arrange
		const fields = [
			...FIELDS,
			field("note", {
				group: "capacity",
				value_type: "string",
				default: "NaN",
				rank: 6,
			}),
		];

		// Act
		const panel = show(mode, { fields });

		// Assert
		expect(panel.getByRole("textbox", { name: "note" })).toHaveAttribute(
			"placeholder",
			"default NaN",
		);
	},
);

test.each(MODES)(
	"in %s, a group's count includes the series and curves it holds",
	(_, mode) => {
		// Arrange
		const fields = [
			...FIELDS,
			field("p_set", { group: "operation", rank: 7 }),
			field("ramp_limit_up", { group: "operation", rank: 8 }),
		];
		const row = { ...ROW, body: { ...BODY, p_set: { "0": 1, "1": 2 } } };

		// Act
		const panel = show(
			mode.kind === "view"
				? { kind: "view", row }
				: mode.kind === "edit"
					? { kind: "edit", row }
					: mode,
			{ fields },
		);

		// Assert
		expect(panel.getByRole("button", { name: /^Operation/ })).toHaveTextContent(
			mode.kind === "add" ? "Operation0 of 3 set" : "Operation2 of 3 set",
		);
	},
);

test.each([
	["view", { kind: "view", row: ROW }],
	["edit", { kind: "edit", row: ROW }],
] as [string, PanelMode][])(
	"in %s, a group holding only a series or curve shows its count, and a group with none stays absent",
	(_, mode) => {
		// Arrange
		const fields = [...FIELDS, field("fuel_cost", { group: "costs", rank: 9 })];
		const row = { ...ROW, body: { ...BODY, fuel_cost: { "0": 1, "1": 2 } } };

		// Act
		const panel = show({ ...mode, row } as PanelMode, { fields });

		// Assert
		expect(panel.getByRole("region", { name: "Operation" })).toHaveTextContent(
			"Operation1 of 1 set",
		);
		expect(panel.getByRole("region", { name: "Costs" })).toHaveTextContent(
			"Costs1 of 1 set",
		);
		expect(panel.queryByRole("region", { name: "Storage" })).toBeNull();
	},
);

test("a group's count covers all its fields, so showing them all does not change it", async () => {
	// Arrange
	const fields = [...FIELDS, field("ramp_limit", { group: "capacity" })];
	const panel = show({ kind: "add" }, { fields });
	const capacity = panel.getByRole("button", { name: /^Capacity/ });
	expect(capacity).toHaveTextContent("Capacity0 of 3 set");

	// Act
	await userEvent.click(capacity);

	// Assert
	expect(capacity).toHaveAttribute("aria-expanded", "true");
	expect(capacity).toHaveTextContent("Capacity0 of 3 set");
});

test("an editable field's placeholder names its default as the default", () => {
	// Act
	const panel = show({ kind: "add" });

	// Assert
	expect(panel.getByRole("textbox", { name: "p_nom" })).toHaveAttribute(
		"placeholder",
		"default 0",
	);
});

test("a long name and a long attribute both stay in a field's border, beside its ⓘ", () => {
	// Arrange
	const fields = [
		...FIELDS,
		{
			...field("cyclic_state_of_charge_per_period", {
				value_type: "bool",
				default: true,
				rank: 6,
			}),
			description: "Whether the state of charge is cyclic in each period.",
		},
	];

	// Act
	const panel = show({ kind: "add" }, { fields });

	// Assert
	expect(
		panel.getByRole("switch", { name: "cyclic_state_of_charge_per_period" }),
	).toBeVisible();
	expect(panel.getByText("cyclic_state_of_charge_per_period")).toBeVisible();
	expect(
		panel.getByRole("button", {
			name: "About Cyclic state of charge per period",
		}),
	).toBeVisible();
});

test("an editable reference with a default shows it, and one without asks for a name", () => {
	// Arrange
	const fields = FIELDS.map((each) =>
		each.name === "carrier" ? { ...each, default: "AC" } : each,
	);

	// Act
	const panel = show({ kind: "add" }, { fields });

	// Assert
	expect(panel.getByRole("combobox", { name: "carrier" })).toHaveAttribute(
		"placeholder",
		"default AC",
	);
	expect(panel.getByRole("combobox", { name: "bus" })).toHaveAttribute(
		"placeholder",
		"Choose a bus",
	);
});

test("a choice field shows a stored value its list does not hold, and its default only when blank", () => {
	// Arrange
	const fields = [
		...FIELDS,
		field("control", {
			value_type: "string",
			default: "PQ",
			rank: 6,
			allowed: [
				{ value: "PQ", label: null },
				{ value: "PV", label: null },
				{ value: "Slack", label: null },
			],
		}),
	];
	const rowWith = (control: string): DraftRow => ({
		...ROW,
		body: { ...BODY, control },
		saved: { ...BODY, control },
	});

	// Act
	const outside = show({ kind: "edit", row: rowWith("pq") }, { fields });
	const shownOutside = outside.getByRole("combobox", {
		name: "control",
	}).textContent;
	cleanup();
	const blank = show({ kind: "edit", row: rowWith("") }, { fields });

	// Assert
	expect(shownOutside).toContain("pq");
	expect(shownOutside).not.toContain("default");
	expect(blank.getByRole("combobox", { name: "control" })).toHaveTextContent(
		"default PQ",
	);
});

const UNBOUNDED = [
	...FIELDS,
	field("p_nom_max", { group: "capacity", default: "Infinity", rank: 6 }),
	field("p_nom_min", { group: "capacity", default: "-Infinity", rank: 7 }),
];

const UNBOUNDED_ROW: DraftRow = {
	...ROW,
	body: { ...BODY, p_nom_max: "Infinity", p_nom_min: "-Infinity" },
	saved: { ...BODY, p_nom_max: "Infinity", p_nom_min: "-Infinity" },
};

test("Edit shows a saved unbounded value as ∞ and leaves it alone untouched", async () => {
	// Arrange
	const scope = stubScope();
	const panel = show(
		{ kind: "edit", row: UNBOUNDED_ROW },
		{ fields: UNBOUNDED, scope },
	);
	expect(panel.getByRole("textbox", { name: "p_nom_max" })).toHaveValue("∞");
	expect(panel.getByRole("textbox", { name: "p_nom_min" })).toHaveValue("-∞");

	// Act
	await userEvent.type(panel.getByRole("textbox", { name: "p_nom" }), "5");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(scope.applyEdit).toHaveBeenCalled());
	expect(vi.mocked(scope.applyEdit).mock.calls[0]?.[1]).toEqual([
		{ field: "p_nom", value: 1005 },
	]);
});

test.each(["Control", "Meta"])(
	"%s+Enter in a field applies the edit to the draft, as Apply to draft does",
	async (modifier) => {
		// Arrange
		const scope = stubScope();
		const panel = show(
			{ kind: "edit", row: UNBOUNDED_ROW },
			{ fields: UNBOUNDED, scope },
		);
		await userEvent.type(panel.getByRole("textbox", { name: "p_nom" }), "5");

		// Act
		await userEvent.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

		// Assert
		await waitFor(() => expect(scope.applyEdit).toHaveBeenCalled());
		expect(vi.mocked(scope.applyEdit).mock.calls[0]?.[1]).toEqual([
			{ field: "p_nom", value: 1005 },
		]);
	},
);

test.each([
	["composing", { isComposing: true }],
	["WebKit's composing Enter", { keyCode: 229 }],
	["a key repeat", { repeat: true }],
])("Ctrl+Enter during %s applies nothing", async (_, init) => {
	// Arrange
	const scope = stubScope();
	const panel = show(
		{ kind: "edit", row: UNBOUNDED_ROW },
		{ fields: UNBOUNDED, scope },
	);
	const input = panel.getByRole("textbox", { name: "p_nom" });
	await userEvent.type(input, "5");

	// Act
	fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, ...init });

	// Assert
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(scope.applyEdit).not.toHaveBeenCalled();
});

test("Ctrl+Enter applies nothing while Apply to draft is off", async () => {
	// Arrange
	const scope = stubScope();
	const panel = show(
		{ kind: "edit", row: UNBOUNDED_ROW },
		{ fields: UNBOUNDED, scope, writable: false },
	);
	expect(panel.getByRole("button", { name: "Apply to draft" })).toBeDisabled();
	panel.getByRole("textbox", { name: "p_nom" }).focus();

	// Act
	await userEvent.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	expect(scope.applyEdit).not.toHaveBeenCalled();
});

test("a field that takes an unbounded value names ∞ and -∞ when it refuses one", async () => {
	// Arrange
	const panel = show({ kind: "add" }, { fields: UNBOUNDED });

	// Act
	await userEvent.type(panel.getByRole("textbox", { name: "p_nom_max" }), "x");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await panel.findByText("Enter a number, ∞, -∞ or NaN.")).toBeVisible();
});

test("Edit saves a typed -∞ as -Infinity", async () => {
	// Arrange
	const scope = stubScope();
	const panel = show(
		{ kind: "edit", row: UNBOUNDED_ROW },
		{ fields: UNBOUNDED, scope },
	);
	const max = panel.getByRole("textbox", { name: "p_nom_max" });

	// Act
	await userEvent.clear(max);
	await userEvent.type(max, "-∞");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(scope.applyEdit).toHaveBeenCalled());
	expect(vi.mocked(scope.applyEdit).mock.calls[0]?.[1]).toEqual([
		{ field: "p_nom_max", value: "-Infinity" },
	]);
});

test("Duplicate shows an unbounded value as ∞ and adds it as Infinity", async () => {
	// Arrange
	const scope = stubScope();
	const panel = show(
		{ kind: "add", source: UNBOUNDED_ROW },
		{ fields: UNBOUNDED, scope, series: {} },
	);
	expect(panel.getByRole("textbox", { name: "p_nom_max" })).toHaveValue("∞");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() => expect(scope.addComponents).toHaveBeenCalled());
	expect(vi.mocked(scope.addComponents).mock.calls[0]?.[0]).toEqual([
		expect.objectContaining({ p_nom_max: "Infinity", p_nom_min: "-Infinity" }),
	]);
});

test.each([
	["view", { kind: "view", row: ROW }],
	["edit", { kind: "edit", row: ROW }],
] as [string, PanelMode][])(
	"in %s, a number's NaN and a text's empty value count as unset",
	(_, mode) => {
		// Arrange
		const row = {
			...ROW,
			body: { ...BODY, marginal_cost: "NaN", carrier: "" },
		} as DraftRow;

		// Act
		const panel = show({ ...mode, row } as PanelMode);

		// Assert
		expect(panel.getByRole("button", { name: /^Capacity/ })).toHaveTextContent(
			"Capacity1 of 2 set",
		);
		expect(panel.getByRole("button", { name: /^Basics/ })).toHaveTextContent(
			"Basics1 of 2 set",
		);
	},
);

const SEARCHED = [
	...FIELDS,
	{
		...field("ramp_limit_up", { group: "capacity", unit: "MW/h" }),
		description: "Maximum increase in output per snapshot.",
	},
];

const SEARCH_MODES: [string, PanelMode][] = [
	["add", { kind: "add" }],
	["duplicate", { kind: "add", source: ROW }],
	["edit", { kind: "edit", row: ROW }],
];

test.each(SEARCH_MODES)(
	"in %s, Add a field shows only the fields whose name or key matches, a hidden one too",
	async (_, mode) => {
		// Arrange
		const panel = show(mode, { fields: SEARCHED });
		const search = panel.getByRole("searchbox", { name: "Add a field" });
		expect(panel.queryByRole("textbox", { name: "ramp_limit_up" })).toBeNull();

		// Act
		await userEvent.type(search, "ramp");

		// Assert
		expect(panel.getByRole("textbox", { name: "ramp_limit_up" })).toBeVisible();
		expect(panel.queryByRole("textbox", { name: "p_nom" })).toBeNull();
		expect(panel.queryByRole("textbox", { name: "marginal_cost" })).toBeNull();

		// Act
		await userEvent.clear(search);
		await userEvent.type(search, "marginal_cost");

		// Assert
		expect(panel.getByRole("textbox", { name: "marginal_cost" })).toBeVisible();
		expect(panel.queryByRole("textbox", { name: "ramp_limit_up" })).toBeNull();
		expect(panel.queryByRole("textbox", { name: "p_nom" })).toBeNull();
	},
);

test.each(SEARCH_MODES)(
	"in %s, a query no field matches says so, and clearing it brings back the usual fields",
	async (_, mode) => {
		// Arrange
		const panel = show(mode, { fields: SEARCHED });
		const search = panel.getByRole("searchbox", { name: "Add a field" });

		// Act
		await userEvent.type(search, "zzz");

		// Assert
		expect(panel.getByText("No other field matches “zzz”.")).toBeVisible();
		expect(panel.queryByRole("textbox", { name: "p_nom" })).toBeNull();

		// Act
		await userEvent.clear(search);

		// Assert
		expect(panel.queryByText(/No other field matches/)).toBeNull();
		expect(panel.getByRole("textbox", { name: "p_nom" })).toBeVisible();
		expect(panel.queryByRole("textbox", { name: "ramp_limit_up" })).toBeNull();
	},
);

test("Add a field is reached with Tab, Tab leads on through its matches, and a match given a value stays once the search is cleared", async () => {
	// Arrange
	const panel = show({ kind: "add" }, { fields: SEARCHED });
	const search = panel.getByRole("searchbox", { name: "Add a field" });
	panel.getByRole("button", { name: /^Basics/ }).focus();

	// Act
	await userEvent.tab({ shift: true });

	// Assert
	expect(search).toHaveFocus();

	// Act
	await userEvent.keyboard("ramp");
	await userEvent.tab();
	expect(panel.getByRole("button", { name: /^Capacity/ })).toHaveFocus();
	await userEvent.tab();
	expect(panel.getByRole("textbox", { name: "ramp_limit_up" })).toHaveFocus();
	await userEvent.keyboard("5");
	await userEvent.clear(search);

	// Assert
	expect(panel.getByRole("textbox", { name: "ramp_limit_up" })).toHaveValue(
		"5",
	);
	expect(panel.getByRole("textbox", { name: "p_nom" })).toBeVisible();
});

test("in Add a field, Enter does not submit and Escape clears the query, leaving the panel open", async () => {
	// Arrange
	const onCancel = vi.fn();
	const scope = stubScope();
	const panel = show({ kind: "add" }, { fields: SEARCHED, onCancel, scope });
	const search = panel.getByRole("searchbox", { name: "Add a field" });

	// Act
	await userEvent.type(search, "ramp{Enter}{Escape}");

	// Assert
	expect(search).toHaveValue("");
	expect(scope.addComponents).not.toHaveBeenCalled();
	expect(onCancel).not.toHaveBeenCalled();
	expect(panel.getByRole("textbox", { name: "p_nom" })).toBeVisible();
});

test("view mode has no Add a field", () => {
	// Act
	const panel = show({ kind: "view", row: ROW }, { fields: SEARCHED });

	// Assert
	expect(panel.queryByRole("searchbox")).toBeNull();
});

test("Apply during a search still checks the fields it hides, and clears the search to show the refused one", async () => {
	// Arrange
	const scope = stubScope();
	const panel = show({ kind: "edit", row: ROW }, { fields: SEARCHED, scope });
	await userEvent.type(panel.getByRole("textbox", { name: "p_nom" }), "x");
	const search = panel.getByRole("searchbox", { name: "Add a field" });
	await userEvent.type(search, "committable");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(search).toHaveValue(""));
	expect(panel.getByRole("textbox", { name: "p_nom" })).toBeVisible();
	expect(scope.applyEdit).not.toHaveBeenCalled();
});
