import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkConstraintVocabularyMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { useState } from "react";
import { expect, test } from "vitest";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { field, GRID, NODES, SUPPLY, type } from "@/test/components";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = {
	project: "gb",
	name: "zonal",
	framework: "pypsa",
	version_id: "v-7",
};

const variable = (
	name: string,
	label: string,
	unit: string,
): FieldDescription => ({
	...field(name, { unit }),
	display_name: label,
	kind: "variable",
});

const TYPES: Record<string, ComponentTypeDescription> = {
	buses: description("Bus", "buses", [
		field("v_nom", { unit: "kV" }),
		{
			...field("marginal_price", { unit: "€/MWh", pairedInput: null }),
			display_name: "Marginal price",
		},
		field("carrier", { value_type: "string" }),
	]),
	generators: description("Generator", "generators", [
		{
			...field("bus", { value_type: "string" }),
			references: {
				kind: "component",
				component_types: ["Bus"],
				type_from_field: null,
				component_type: "Bus",
				strength: null,
				also_catalogue: false,
			},
		},
		field("carrier", { value_type: "string" }),
		variable("p", "Active power", "MW"),
		variable("p_nom", "Nominal power", "MW"),
		{
			...field("p_max_pu", { unit: "p.u." }),
			display_name: "Max power",
		},
	]),
};

function description(
	componentType: string,
	token: string,
	fields: FieldDescription[],
): ComponentTypeDescription {
	return {
		component_type: componentType,
		url_token: token,
		display: {
			glyph: "generic",
			rank: 1,
			visibility: "always",
			section: { slug: "network", rank: 50 },
			parent: null,
		},
		fields,
		port_families: [],
		referenced_by: [],
	};
}

function serveRegistry() {
	server.use(
		getListFrameworkComponentTypesMockHandler({
			items: [
				type("buses", "Bus", NODES, 1, "always"),
				type("generators", "Generator", SUPPLY, 2, "always"),
				type("global_constraints", "GlobalConstraint", GRID, 3, "always"),
			],
		}),
		getGetFrameworkComponentTypeMockHandler(
			({ params }) =>
				TYPES[String(params.type)] ??
				description(String(params.type), String(params.type), []),
		),
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [
				{
					name: "Generator.p",
					kind: "variable",
					filter_keys: ["name", "carrier", "bus"],
				},
				{
					name: "Generator.p_nom",
					kind: "variable",
					filter_keys: ["name", "carrier", "bus"],
				},
				{
					name: "Generator.p_max_pu",
					kind: "input",
					filter_keys: ["name", "carrier", "bus"],
				},
			],
			filter_keys: ["name", "carrier", "bus"],
			measure_keys: [],
		}),
	);
}

function Editor({
	initial = "",
	mode = "constraint",
}: {
	initial?: string;
	mode?: ExpressionMode;
}) {
	const [value, setValue] = useState(initial);
	return (
		<ExpressionEditor
			network={NETWORK}
			mode={mode}
			label="Expression"
			attribute="expression"
			required
			value={value}
			onChange={setValue}
		/>
	);
}

function renderEditor(props: { initial?: string; mode?: ExpressionMode } = {}) {
	serveRegistry();
	const rendered = renderWithQuery(<Editor {...props} />);
	return { ...rendered, box: screen.getByLabelText("Expression") };
}

// Each option's parts: the name, then its label and its kind and unit where it has them.
function offered() {
	return within(screen.getByRole("listbox", { name: "Completions" }))
		.getAllByRole("option")
		.map((option) =>
			[...option.children].map((part) => part.textContent).join(" | "),
		);
}

test.each([
	["Ctrl+Space", "{Control>} {/Control}"],
	["Alt+Space", "{Alt>} {/Alt}"],
])(
	"%s offers a type's attributes, each with its label, kind and unit",
	async (_, keys) => {
		// Arrange
		const { box } = renderEditor({ initial: "sum(Generator." });
		await userEvent.click(box);
		expect(
			screen.queryByRole("listbox", { name: "Completions" }),
		).not.toBeInTheDocument();

		// Act
		await userEvent.keyboard(keys);

		// Assert
		await waitFor(() =>
			expect(offered()).toEqual([
				"p | Active power | variable · MW",
				"p_nom | Nominal power | variable · MW",
				"p_max_pu | Max power | input · p.u.",
				"bus | → Bus",
			]),
		);
		expect(box).toHaveValue("sum(Generator.");
	},
);

test("the arrow keys and Enter write the chosen name at the cursor", async () => {
	// Arrange
	const { box } = renderEditor();

	// Act
	await userEvent.type(box, "sum(Gen");
	await waitFor(() => expect(offered()).toEqual(["Generator"]));
	await userEvent.keyboard("{ArrowDown}{Enter}");

	// Assert
	expect(box).toHaveValue("sum(Generator)");
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
});

test("a term's start offers the vocabulary's types and the functions a constraint calls", async () => {
	// Arrange
	const { box } = renderEditor();

	// Act
	await userEvent.type(box, "su");

	// Assert
	await waitFor(() => expect(offered()).toContain("sum | function"));
	expect(offered()).not.toContain("Bus");
});

test("a filter's value offers the values the type's components hold", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(({ params }) => ({
			version_id: "v-7",
			items:
				params.type === "generators"
					? [
							{ component_type: "Generator", name: "Z1 wind", carrier: "wind" },
							{ component_type: "Generator", name: "Z1 gas", carrier: "gas" },
							{ component_type: "Generator", name: "Z2 wind", carrier: "wind" },
						]
					: [],
			total: 3,
			limit: null,
			offset: 0,
		})),
	);
	const { box } = renderEditor({ initial: "sum(Generator[carrier=" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	await waitFor(() => expect(offered()).toEqual(["gas", "wind"]));
	await userEvent.keyboard("{ArrowDown}{Enter}");
	expect(box).toHaveValue('sum(Generator[carrier="wind"');
});

test("Escape closes the completions and keeps the text", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	await waitFor(() => expect(offered()).toEqual(["Generator"]));

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
	expect(box).toHaveValue("sum(Gen)");
});

test("the expression is coloured by token", async () => {
	// Arrange
	const { container } = renderEditor({
		initial: 'sum(Generator[carrier="gas"].p) <= 10',
	});

	// Act
	const coloured = (kind: string) =>
		[...container.querySelectorAll(`[data-syntax="${kind}"]`)].map(
			(span) => span.textContent,
		);

	// Assert
	expect(coloured("function")).toEqual(["sum"]);
	expect(coloured("type")).toEqual(["Generator"]);
	expect(coloured("attribute")).toEqual(["carrier", "p"]);
	expect(coloured("value")).toEqual(['"gas"', "10"]);
});

test("an opening bracket writes its closer, marks the pair, and typing the closer steps over it", async () => {
	// Arrange
	const { box, container } = renderEditor();

	// Act
	await userEvent.type(box, "sum(");

	// Assert
	expect(box).toHaveValue("sum()");
	expect(
		[...container.querySelectorAll("[data-bracket-match]")].map(
			(span) => span.textContent,
		),
	).toEqual(["(", ")"]);
	await userEvent.keyboard("{Escape})");
	expect(box).toHaveValue("sum()");
});

test("the field shows its key, and its ⓘ says what an expression can hold", async () => {
	// Arrange
	renderEditor();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "About Expression" }),
	);

	// Assert
	expect(screen.getByText("expression")).toBeVisible();
	const help = await screen.findByRole("dialog");
	expect(help).toHaveTextContent(
		"A quantity, a comparison, then a number or another quantity",
	);
	expect(help).toHaveTextContent("sum(Generator.p_nom) <= 200");
	expect(help).toHaveTextContent("Ctrl+Space or Alt+Space");
});

test("in a derived expression a type's dot offers every number it holds, results included", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "mean(Bus.", mode: "derived" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	await waitFor(() =>
		expect(offered()).toEqual([
			"v_nom | V nom | input · kV",
			"marginal_price | Marginal price | result · €/MWh",
		]),
	);
});
