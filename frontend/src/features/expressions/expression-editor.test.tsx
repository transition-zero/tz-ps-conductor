import { signatureOf } from "@tz-ps-conductor/sdk/expressions/functions";
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentTypeDescription,
	ConstraintCheckProblem,
	ConstraintVocabulary,
	ExpressionPreviewRequest,
	FieldDescription,
	NetworkConstraints,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";
import { type KeyboardEvent, useState } from "react";
import { expect, onTestFinished, test, vi } from "vitest";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { networkPreview } from "@/features/expressions/preview";
import { useConstraintCheck } from "@/features/expressions/use-constraint-check";
import { field, GRID, NODES, SUPPLY, type } from "@/test/components";
import { queryObserversNotified } from "@/test/query";
import {
	act,
	fireEvent,
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const onMac = vi.hoisted(() => ({ value: false }));

vi.mock("@/features/drafts/constants", () => ({
	get ON_MAC() {
		return onMac.value;
	},
}));

const NETWORK = {
	project: "gb",
	name: "zonal",
	framework: "pypsa",
	version_id: "v-7",
};

// "At the cursor" reads a unit; the suggestions show none.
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
		field("v_nom"),
		{
			...field("marginal_price", { pairedInput: null }),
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
		field("chosen_size", { pairedInput: "p_nom" }),
		{
			...field("p_max_pu"),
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
				{ name: "Bus.v_nom", kind: "input", filter_keys: ["name"] },
			],
			filter_keys: ["name", "carrier", "bus"],
			measure_keys: [],
		}),
	);
}

interface EditorProps {
	initial?: string;
	mode?: ExpressionMode;
	// Each key that reaches the editor's container, as "Control+Enter".
	reached?: string[];
	readOnly?: boolean;
	timesteps?: string[];
}

function Editor({
	initial = "",
	mode = "constraint",
	reached,
	readOnly,
	timesteps,
}: EditorProps) {
	const [value, setValue] = useState(initial);
	const record = (event: KeyboardEvent) => {
		const held = [
			event.ctrlKey && "Control",
			event.metaKey && "Meta",
			event.shiftKey && "Shift",
		].filter(Boolean);
		reached?.push([...held, event.key].join("+"));
	};
	return (
		<fieldset onKeyDown={record}>
			<button type="button">Before</button>
			<ExpressionEditor
				network={{ ...NETWORK, timesteps }}
				mode={mode}
				label="Expression"
				required
				value={value}
				onChange={setValue}
				readOnly={readOnly}
			/>
		</fieldset>
	);
}

function serveRows() {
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
}

function renderEditor(props: EditorProps = {}) {
	serveRegistry();
	const rendered = renderWithQuery(<Editor {...props} />);
	return { ...rendered, box: screen.getByLabelText("Expression") };
}

// Each option's parts: the name, then its label and its kind where it has them.
function offered() {
	return within(screen.getByRole("listbox", { name: "Completions" }))
		.getAllByRole("option")
		.map((option) =>
			[...option.children].map((part) => part.textContent).join(" | "),
		);
}

test("the help links to the expression language's page in a new tab", async () => {
	// Arrange
	renderEditor();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "About Expression" }),
	);

	// Assert
	const link = await screen.findByRole("link", {
		name: "The expression language (opens in a new tab)",
	});
	expect(link).toHaveAttribute(
		"href",
		"https://github.com/transition-zero/tz-ps-conductor/wiki/Expression-Language",
	);
	expect(link).toHaveAttribute("target", "_blank");
});

test.each([
	["Ctrl+Space", "{Control>} {/Control}"],
	["Alt+Space", "{Alt>} {/Alt}"],
])(
	"%s offers a type's attributes, each with its label and kind",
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
				"p | Active power | variable",
				"p_nom | Nominal power | variable",
				"p_max_pu | Max power | input",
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
	serveRows();
	const { box } = renderEditor({ initial: "sum(Generator[carrier=" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	await waitFor(() => expect(offered()).toEqual(["gas", "wind"]));
});

test("picking a filter's value writes it quoted", async () => {
	// Arrange
	serveRows();
	const { box } = renderEditor({ initial: "sum(Generator[carrier=" });
	await userEvent.click(box);
	await userEvent.keyboard("{Control>} {/Control}");
	await waitFor(() => expect(offered()).toEqual(["gas", "wind"]));

	// Act
	await userEvent.keyboard("{ArrowDown}{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[carrier="wind"');
});

test("an option's label is cut to one line, with its whole text on hover", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "sum(Generator." });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	const label = await within(
		await screen.findByRole("option", { name: /^p_nom/ }),
	).findByText("Nominal power");
	expect(label).toHaveClass("truncate");
	expect(label).toHaveAttribute("title", "Nominal power");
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

test("strings, numbers, functions and keywords take the design's colours, names none", async () => {
	// Arrange
	const { container } = renderEditor({
		initial: 'mean(Generator[carrier="gas" and p_nom > 10].p)',
		mode: "derived",
	});

	// Act
	const classOf = (text: string) =>
		[...container.querySelectorAll("[data-syntax]")].find(
			(span) => span.textContent === text,
		)?.className;

	// Assert
	expect(classOf('"gas"')).toContain("text-syntax-string");
	expect(classOf("10")).toContain("text-syntax-number");
	expect(classOf("mean")).toContain("text-syntax-function");
	expect(classOf("and")).toContain("text-syntax-keyword");
	expect(classOf("Generator")).not.toContain("text-syntax");
	expect(classOf("carrier")).not.toContain("text-syntax");
});

test("an opening bracket writes its closer and marks the pair", async () => {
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
});

test("typing a closing bracket before its own closer steps over it", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(");
	await userEvent.keyboard("{Escape}");

	// Act
	await userEvent.keyboard(")");

	// Assert
	expect(box).toHaveValue("sum()");
});

test.each([
	["a filter's in", "Bus[name in|", "Bus[name in (|)"],
	["a filter's not in", "Bus[name not in|", "Bus[name not in (|)"],
	["in starting a longer word", "Bus[name in|put", "Bus[name in |put"],
	["in before its brackets", 'Bus[name in|("a")', 'Bus[name in |("a")'],
	["in as a value", "Bus[name = in|", "Bus[name = in |"],
	["in as an attribute", "Bus[name = a].in|", "Bus[name = a].in |"],
	["in inside a quoted value", 'Bus[name = "in|', 'Bus[name = "in |'],
])("a space typed after %s, at %j", async (_, before, after) => {
	// Arrange
	const at = before.indexOf("|");
	const { box } = renderEditor({ initial: before.replace("|", "") });
	await userEvent.click(box);
	act(() => (box as HTMLTextAreaElement).setSelectionRange(at, at));

	// Act
	await userEvent.keyboard(" ");

	// Assert
	expect(box).toHaveValue(after.replace("|", ""));
	expect((box as HTMLTextAreaElement).selectionStart).toBe(after.indexOf("|"));
});

test("the field shows no key, and its ⓘ says what an expression can hold", async () => {
	// Arrange
	renderEditor();
	expect(screen.queryByText("expression")).toBeNull();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "About Expression" }),
	);

	// Assert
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
			"v_nom | V nom | input",
			"marginal_price | Marginal price | result",
		]),
	);
});

test("after over= a constraint offers the dimensions, the calendar windows and a rolling window", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "sum(Generator.p, over=" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	await waitFor(() =>
		expect(offered()).toEqual([
			"components",
			"time",
			"day",
			"month",
			"rolling",
		]),
	);
});

test("accepting a rolling window writes its brackets and puts the cursor in them", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "sum(Generator.p, over=ro" });
	await userEvent.click(box);
	await userEvent.keyboard("{Control>} {/Control}");
	await waitFor(() => expect(offered()).toEqual(["rolling"]));

	// Act
	await userEvent.keyboard("{Enter}24");

	// Assert
	expect(box).toHaveValue("sum(Generator.p, over=rolling(24)");
});

test("inside a rolling window's brackets nothing is offered", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "sum(Generator.p, over=rolling(" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	await queryObserversNotified();
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
});

const THREE_HOURLY = Array.from(
	{ length: 16 },
	(_, step) =>
		`2030-01-0${1 + Math.floor(step / 8)} ${String((step % 8) * 3).padStart(2, "0")}:00`,
);

test.each([
	[
		"timesteps 3 hours apart, its hours",
		THREE_HOURLY,
		"rolling(8)",
		"8 timesteps (24 hours).",
	],
	[
		"timesteps half an hour apart, its hours",
		["2030-01-01 00:00", "2030-01-01 00:30", "2030-01-01 01:00"],
		"rolling(3)",
		"3 timesteps (1.5 hours).",
	],
	[
		"one timestep an hour long, each in the singular",
		["2030-01-01 00:00", "2030-01-01 01:00"],
		"rolling(1)",
		"1 timestep (1 hour).",
	],
	[
		"timesteps 10 minutes apart, its hours to 2 places as the server's are",
		["2030-01-01 00:00", "2030-01-01 00:10", "2030-01-01 00:20"],
		"rolling(1)",
		"1 timestep (0.17 hours).",
	],
	[
		"timesteps that are not dates, no hours",
		["t0", "t1", "t2"],
		"rolling(2)",
		"2 timesteps.",
	],
	[
		"timesteps that are not evenly apart, no hours",
		["2030-01-01", "2030-02-01", "2030-03-01"],
		"rolling(2)",
		"2 timesteps.",
	],
	["no timesteps at hand, no hours", undefined, "rolling(2)", "2 timesteps."],
])(
	"in a rolling window, At the cursor reads its length: with %s",
	async (_, timesteps, written, length) => {
		// Arrange
		const text = `sum(Generator.p, over=${written}) <= 5`;
		const { box } = renderEditor({ initial: text, timesteps });
		await userEvent.click(box);

		// Act
		await userEvent.keyboard(`{Home}{ArrowRight>${text.indexOf(")")}/}`);

		// Assert
		const here = await screen.findByRole("region", { name: "At the cursor" });
		await waitFor(() => expect(here).toHaveTextContent(written));
		expect(here).toHaveTextContent(
			`${length} A window starts at each timestep, and one that the last timestep cuts short has no row.`,
		);
	},
);

test("outside a rolling window's brackets, At the cursor reads no length", async () => {
	// Arrange
	const text = "sum(Generator.p, over=rolling(8)) <= 5";
	const { box } = renderEditor({ initial: text, timesteps: THREE_HOURLY });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Assert
	const here = await screen.findByRole("region", { name: "At the cursor" });
	await waitFor(() => expect(here).toHaveTextContent("Generator.p"));
	expect(here).not.toHaveTextContent("A window starts at each timestep");
});

test("a derived value reads no length in brackets after rolling", async () => {
	// Arrange
	const text = "sum(Generator.p, over=rolling(8))";
	const { box } = renderEditor({ initial: text, mode: "derived" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard(`{Home}{ArrowRight>${text.indexOf(")")}/}`);

	// Assert
	await queryObserversNotified();
	expect(document.body).not.toHaveTextContent(
		"A window starts at each timestep",
	);
});

test("after over= a derived expression offers the dimensions and no window", async () => {
	// Arrange
	const { box } = renderEditor({
		initial: "sum(Generator.p, over=",
		mode: "derived",
	});
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	await waitFor(() => expect(offered()).toEqual(["components", "time"]));
});

const checkRequests: unknown[] = [];

const UNKNOWN_P_NMO =
	"`Generator.p_nmo` is not a quantity a constraint can use. Generator's quantities are `Generator.p`, `Generator.p_nom` and `Generator.p_max_pu`.";

function serveCheck(
	problemsOf: (expression: string) => ConstraintCheckProblem[],
	hold: (expression: string) => Promise<void> | undefined = () => undefined,
) {
	const asked: string[] = [];
	checkRequests.length = 0;
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const { constraints } = (await request.json()) as NetworkConstraints;
			checkRequests.push(constraints);
			const written = constraints[1];
			await (written && hold(written.expression));
			return {
				constraints: constraints.map(({ name, expression }, index) => {
					if (index === 1) asked.push(expression);
					return {
						name,
						problems: index === 1 ? problemsOf(expression) : [],
						quantities: [],
					};
				}),
			};
		}),
	);
	return asked;
}

function servePreview(
	matches: Record<string, string[]>,
	hold: Record<string, Promise<void>> = {},
) {
	const asked: string[] = [];
	server.use(
		getPreviewNetworkExpressionMockHandler(async ({ request }) => {
			const { reference } = (await request.json()) as ExpressionPreviewRequest;
			asked.push(reference);
			await hold[reference];
			const names = matches[reference] ?? [];
			return {
				version_id: "v-7",
				timesteps: [],
				matched: names.length,
				components: names
					.slice(0, 5)
					.map((component) => ({ component_type: "Generator", component })),
				value: null,
				problem: null,
			};
		}),
	);
	return asked;
}

function deferred() {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { held, release };
}

// Lets a request that would start at once reach its handler.
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

function CheckedEditor({
	initial,
	at = 1,
	network = NETWORK,
}: {
	initial: string;
	at?: number;
	network?: typeof NETWORK;
}) {
	const [value, setValue] = useState(initial);
	const check = useConstraintCheck({
		network,
		constraints: [{ name: "gas_cap", expression: "sum(Generator.p) <= 10" }],
		at,
		expression: value,
	});
	return (
		<ExpressionEditor
			network={network}
			mode="constraint"
			label="Expression"
			value={value}
			onChange={setValue}
			check={check}
			preview={networkPreview(network, "constraint")}
		/>
	);
}

function renderChecked(
	initial: string,
	{
		matches = {},
		hold = {},
		at,
		network,
		vocabulary,
	}: {
		matches?: Record<string, string[]>;
		hold?: Record<string, Promise<void>>;
		at?: number;
		network?: typeof NETWORK;
		vocabulary?: ConstraintVocabulary;
	} = {},
) {
	serveRegistry();
	if (vocabulary !== undefined)
		server.use(getGetFrameworkConstraintVocabularyMockHandler(vocabulary));
	const previewed = servePreview(matches, hold);
	const rendered = renderWithQuery(
		<CheckedEditor initial={initial} at={at} network={network} />,
	);
	return {
		...rendered,
		previewed,
		box: screen.getByLabelText("Expression"),
	};
}

const describing = (box: HTMLElement) =>
	(box.getAttribute("aria-describedby") ?? "").split(" ");

const marked = (container: HTMLElement, severity: string) =>
	[...container.querySelectorAll(`[data-severity="${severity}"]`)].map(
		(span) => span.textContent,
	);

test("an expression the check finds nothing wrong with reads Checks out", async () => {
	// Arrange
	serveCheck(() => []);

	// Act
	renderChecked("sum(Generator.p_nom) <= 200");

	// Assert
	expect(await screen.findByText("Checks out")).toBeVisible();
});

test("the check marks each problem's span, and an error and a warning read differently", async () => {
	// Arrange
	const expression = 'sum(Generator.p_nmo) >= 0.4 * sum(Generator[bus="Z9"].p)';
	const filtered = 'Generator[bus="Z9"]';
	const at = expression.indexOf(filtered);
	serveCheck(() => [
		{
			severity: "error",
			message: "Generator has no attribute p_nmo. Did you mean p_nom?",
			position: 14,
			end: 19,
		},
		{
			severity: "warning",
			message: `${filtered} matches nothing.`,
			position: at,
			end: at + filtered.length,
		},
	]);

	// Act
	const { container, box } = renderChecked(expression);

	// Assert
	const problems = await within(screen.getByRole("status")).findByRole("list");
	expect(
		within(problems)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual([
		"Error at p_nmo: Generator has no attribute p_nmo. Did you mean p_nom?",
		`Warning at ${filtered}: ${filtered} matches nothing.`,
	]);
	expect(marked(container, "error")).toEqual(["p_nmo"]);
	expect(marked(container, "warning")).toEqual([filtered]);
	const [error] = container.querySelectorAll('[data-severity="error"]');
	const [warning] = container.querySelectorAll('[data-severity="warning"]');
	expect(error).toHaveClass("decoration-wavy");
	expect(warning).toHaveClass("decoration-dotted");
	expect(box).toHaveAttribute("aria-invalid", "true");
	expect(screen.queryByText("Checks out")).not.toBeInTheDocument();
});

test("text that does not parse is marked at once, and only text that does is sent to the check", async () => {
	// Arrange
	const asked = serveCheck(() => []);
	const { box, container } = renderChecked("sum(Generator.p_nom) <=");

	// Act
	const problems = await within(screen.getByRole("status")).findByRole("list");

	// Assert
	expect(within(problems).getByRole("listitem")).toHaveTextContent(/^Error/);
	expect(marked(container, "error")).not.toEqual([]);
	expect(box.nextElementSibling).toHaveTextContent("sum(Generator.p_nom) <=", {
		normalizeWhitespace: false,
	});
	await userEvent.click(box);
	await userEvent.keyboard(" 20");
	expect(await screen.findByText("Checks out")).toBeVisible();
	expect(asked).toEqual(["sum(Generator.p_nom) <= 20"]);
});

test("At the cursor reads the reference the cursor is in, and follows the cursor", async () => {
	// Arrange
	serveCheck(() => []);
	const { box } = renderChecked("sum(Generator.p) <= sum(Generator.p_nom)");
	await userEvent.click(box);
	const here = await screen.findByRole("region", { name: "At the cursor" });
	await waitFor(() => expect(here).toHaveTextContent("Nominal power (MW)"));

	// Act
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Assert
	await waitFor(() => expect(here).toHaveTextContent("Generator.p"));
	expect(here).toHaveTextContent("Active power (MW)");
	expect(here).not.toHaveTextContent("Nominal power");
});

test("inside a call, At the cursor shows the function's arguments, the one at the cursor marked", async () => {
	// Arrange
	const text = "where(Bus.v_nom > 1, Bus.v_nom, 0)";
	const { box } = renderEditor({ initial: text, mode: "derived" });
	await userEvent.click(box);
	await userEvent.keyboard("{Home}{ArrowRight>6/}");
	const here = await screen.findByRole("region", { name: "At the cursor" });
	const where = signatureOf("where");
	await waitFor(() =>
		expect(here.querySelector("[aria-current]")).toHaveTextContent(
			where?.arguments[0] ?? "",
		),
	);

	// Act
	await userEvent.keyboard(`{ArrowRight>${text.indexOf(", ") + 2 - 6}/}`);

	// Assert
	await waitFor(() =>
		expect(here.querySelector("[aria-current]")).toHaveTextContent(
			where?.arguments[1] ?? "",
		),
	);
	expect(here).toHaveTextContent(where?.description ?? "");
});

test("Matches previews what the reference at the cursor matches, and follows the cursor", async () => {
	// Arrange
	serveCheck(() => []);
	const wind = [
		"Z1_1 wind",
		"Z1_2 wind",
		"Z1_4 wind",
		"Z2_1 wind",
		"Z3 wind",
		...Array.from({ length: 13 }, (_, index) => `Z${index + 4} wind`),
	];
	const { box } = renderChecked(
		'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Generator.p_nom)',
		{
			matches: {
				'Generator[carrier="wind"].p': wind,
				"Generator.p_nom": ["Z1 gas", "Z2 gas"],
			},
		},
	);
	await userEvent.click(box);
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Act
	const matches = await screen.findByRole("region", { name: "Matches" });

	// Assert
	await waitFor(() => expect(matches).toHaveTextContent("18 generators"));
	expect(matches).toHaveTextContent('Generator[carrier="wind"].p');
	expect(matches).toHaveTextContent(
		"Z1_1 wind, Z1_2 wind, Z1_4 wind, Z2_1 wind, Z3 wind and 13 more",
	);
	await userEvent.keyboard("{End}");
	await waitFor(() => expect(matches).toHaveTextContent("2 generators"));
	expect(matches).toHaveTextContent("Z1 gas, Z2 gas");
	expect(matches).not.toHaveTextContent("wind");
});

test("on a Mac the ⓘ names the keys as the Mac does", async () => {
	// Arrange
	onMac.value = true;
	onTestFinished(() => {
		onMac.value = false;
	});
	renderEditor();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "About Expression" }),
	);

	// Assert
	expect(await screen.findByRole("dialog")).toHaveTextContent(
		"⌃Space or ⌥Space",
	);
});

test("the box is a required text box that owns its list of completions", async () => {
	// Arrange
	const { box } = renderEditor();

	// Act
	await userEvent.type(box, "sum(Gen");

	// Assert
	const list = await screen.findByRole("listbox", { name: "Completions" });
	expect(screen.getByRole("textbox", { name: "Expression" })).toBe(box);
	expect(box).toBeRequired();
	expect(box).toHaveAttribute("aria-controls", list.id);
	expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

test("accepting a value at a quoted value's opening quote replaces the whole value", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler({
			version_id: "v-7",
			items: [
				{ component_type: "Generator", name: "Z1 gas", carrier: "gas" },
				{ component_type: "Generator", name: "Z1 wind", carrier: "wind" },
			],
			total: 2,
			limit: null,
			offset: 0,
		}),
	);
	const { box } = renderEditor({
		initial: 'sum(Generator[carrier="gas"].p) <= 100',
	});
	await userEvent.click(box);
	await userEvent.keyboard("{Home}{ArrowRight>22/}");

	// Act
	await userEvent.keyboard("{Control>} {/Control}");
	await waitFor(() => expect(offered()).toEqual(["gas", "wind"]));
	await userEvent.keyboard("{ArrowDown}{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[carrier="wind"].p) <= 100');
});

test.each([
	["Ctrl+Enter", "{Control>}{Enter}{/Control}", "Control+Enter"],
	["Cmd+Enter", "{Meta>}{Enter}{/Meta}", "Meta+Enter"],
])(
	"%s with an option highlighted is left to the form",
	async (_, keys, seen) => {
		// Arrange
		const reached: string[] = [];
		const { box } = renderEditor({ reached });
		await userEvent.type(box, "sum(Gen");
		await waitFor(() => expect(offered()).toEqual(["Generator"]));

		// Act
		await userEvent.keyboard(keys);

		// Assert
		expect((box as HTMLTextAreaElement).value).not.toContain("Generator");
		expect(reached).toContain(seen);
	},
);

test("Shift+Tab with an option highlighted moves the focus back and writes nothing", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	await waitFor(() => expect(offered()).toEqual(["Generator"]));

	// Act
	await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

	// Assert
	expect(screen.getByRole("button", { name: "Before" })).toHaveFocus();
	expect(box).toHaveValue("sum(Gen)");
});

test("an Escape that closes the list goes no further", async () => {
	// Arrange
	const reached: string[] = [];
	const { box } = renderEditor({ reached });
	await userEvent.type(box, "sum(Gen");
	await waitFor(() => expect(offered()).toEqual(["Generator"]));

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(reached).not.toContain("Escape");
});

test("an Escape with the list closed goes on to the page", async () => {
	// Arrange
	const reached: string[] = [];
	const { box } = renderEditor({ reached, initial: "sum(Gen)" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(reached).toContain("Escape");
});

test("no attribute is offered until the type's labels have loaded", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let vocabularyRead = false;
	const { box } = renderEditor({ initial: "sum(Generator." });
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler(() => {
			vocabularyRead = true;
			return {
				quantities: [
					{ name: "Generator.p", kind: "variable", filter_keys: [] },
				],
				filter_keys: [],
				measure_keys: [],
			};
		}),
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			await held;
			return TYPES[String(params.type)] ?? description("X", "x", []);
		}),
	);
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");
	await waitFor(() => expect(vocabularyRead).toBe(true));
	await queryObserversNotified();

	// Assert
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
	release();
	await waitFor(() =>
		expect(offered()).toEqual(["p | Active power | variable", "bus | → Bus"]),
	);
});

test("pressing an option and releasing off it writes nothing", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	const option = await screen.findByRole("option", { name: "Generator" });

	// Act
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: option },
		{ target: box },
		{ keys: "[/MouseLeft]", target: box },
	]);

	// Assert
	expect(box).toHaveValue("sum(Gen)");
});

test("a right-click on an option writes nothing and leaves the list open", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	const option = await screen.findByRole("option", { name: "Generator" });

	// Act
	await userEvent.pointer({ keys: "[MouseRight]", target: option });

	// Assert
	expect(box).toHaveValue("sum(Gen)");
	expect(option).toBeInTheDocument();
});

test("a click on an option writes it", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	const option = await screen.findByRole("option", { name: "Generator" });

	// Act
	await userEvent.click(option);

	// Assert
	expect(box).toHaveValue("sum(Generator)");
});

test("a press left over from a drag off an option does not let a later release write it", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	const option = await screen.findByRole("option", { name: "Generator" });

	// Act
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: option },
		{ target: box },
		{ keys: "[/MouseLeft]", target: box },
		{ keys: "[MouseLeft>]", target: box },
		{ target: option },
		{ keys: "[/MouseLeft]", target: option },
	]);

	// Assert
	expect(box).toHaveValue("sum(Gen)");
});

test.each([
	["right", "[MouseRight]"],
	["middle", "[MouseMiddle]"],
])("a %s press on the list keeps the focus in the box", async (_, keys) => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	const option = await screen.findByRole("option", { name: "Generator" });

	// Act
	await userEvent.pointer({ keys, target: option });

	// Assert
	expect(box).toHaveFocus();
	expect(option).toBeInTheDocument();
});

test("a click on the list's padding keeps the focus in the box and the list open", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	const list = await screen.findByRole("listbox", { name: "Completions" });

	// Act
	await userEvent.click(list);

	// Assert
	expect(box).toHaveFocus();
	expect(list).toBeInTheDocument();
});

test("picking a function writes its brackets and puts the cursor inside them", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "su");
	await waitFor(() => expect(offered()[0]).toBe("sum | function"));

	// Act
	await userEvent.keyboard("{Enter}x");

	// Assert
	expect(box).toHaveValue("sum(x)");
});

test("picking a function before its own bracket steps into it", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "sum(x) <= 1" });
	await userEvent.click(box);
	await userEvent.keyboard("{Home}{ArrowRight>3/}{Control>} {/Control}");
	await waitFor(() => expect(offered()[0]).toBe("sum | function"));

	// Act
	await userEvent.keyboard("{Enter}y");

	// Assert
	expect(box).toHaveValue("sum(yx) <= 1");
});

test("after a step through a reference, the referenced type's quantities are offered", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "sum(Generator.bus." });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Control>} {/Control}");

	// Assert
	await waitFor(() => expect(offered()).toEqual(["v_nom | V nom | input"]));
});

test("the verdict is a status the box is described by, there before the answer and holding it after", async () => {
	// Arrange
	serveCheck(() => []);

	// Act
	const { box } = renderChecked("sum(Generator.p_nom) <= 200");
	const status = screen.getByRole("status");

	// Assert
	expect(describing(box)).toContain(status.id);
	expect(await within(status).findByText("Checks out")).toBeVisible();
	expect(screen.getByRole("status")).toBe(status);
});

test("At the cursor and Matches are not live", async () => {
	// Arrange
	serveCheck(() => []);
	const { box } = renderChecked("sum(Generator.p) <= 1");

	// Act
	await userEvent.click(box);

	// Assert
	const here = await screen.findByRole("region", { name: "At the cursor" });
	const matches = await screen.findByRole("region", { name: "Matches" });
	expect(here.closest("[aria-live]")).toBeNull();
	expect(matches.closest("[aria-live]")).toBeNull();
});

test("an answer for earlier text loses its mark as soon as the text changes", async () => {
	// Arrange
	const wrong = "sum(Generator.p) <= 1";
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		(expression) =>
			expression === wrong
				? [{ severity: "error", message: "No p_nmo.", position: 4, end: 15 }]
				: [],
		(expression) => (expression === wrong ? undefined : later.held),
	);
	const { box, container } = renderChecked(wrong);
	await screen.findByText("No p_nmo.");
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("0");

	// Assert
	expect(container.querySelector("[data-severity]")).toBeNull();
});

test("typing does not change what the status says until the text holds still", async () => {
	// Arrange
	const wrong = "sum(Generator.p) <= 1";
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		(expression) =>
			expression === wrong
				? [{ severity: "error", message: "Too tight.", position: 4, end: 15 }]
				: [],
		(expression) => (expression === wrong ? undefined : later.held),
	);
	const { box } = renderChecked(wrong);
	const status = screen.getByRole("status");
	await within(status).findByText("Too tight.");
	const said = status.textContent;
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("0");

	// Assert
	expect(status.textContent).toBe(said);
	await waitFor(() =>
		expect(within(status).queryByText("Too tight.")).toBeNull(),
	);
});

test("Checks out goes once the changed text holds still, while its answer is pending", async () => {
	// Arrange
	const first = "sum(Generator.p) <= 1";
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		(expression) => (expression === first ? undefined : later.held),
	);
	const { box } = renderChecked(first);
	await screen.findByText("Checks out");
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("0");

	// Assert
	await waitFor(() => expect(checkRequests).toHaveLength(2));
	await settle();
	expect(screen.queryByText("Checks out")).not.toBeInTheDocument();
	later.release();
	expect(await screen.findByText("Checks out")).toBeVisible();
});

test("a late preview of the reference the cursor left is never shown", async () => {
	// Arrange
	serveCheck(() => []);
	const gas = deferred();
	const wind = deferred();
	onTestFinished(gas.release);
	onTestFinished(wind.release);
	const { box, previewed } = renderChecked(
		'sum(Generator[carrier="wind"].p) <= sum(Generator[carrier="gas"].p)',
		{
			matches: {
				'Generator[carrier="gas"].p': ["Z1 gas"],
				'Generator[carrier="wind"].p': ["Z1 wind"],
			},
			hold: {
				'Generator[carrier="gas"].p': gas.held,
				'Generator[carrier="wind"].p': wind.held,
			},
		},
	);
	await waitFor(() =>
		expect(previewed).toEqual(['Generator[carrier="gas"].p']),
	);
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Home}{ArrowRight>6/}");
	gas.release();
	await waitFor(() =>
		expect(previewed).toContain('Generator[carrier="wind"].p'),
	);
	await settle();

	// Assert
	const matches = screen.getByRole("region", { name: "Matches" });
	expect(matches).toHaveTextContent('Generator[carrier="wind"].p');
	expect(matches).not.toHaveTextContent("Z1 gas");
});

test("a preview that lands after the cursor moved on is not shown while the cursor settles", async () => {
	// Arrange
	serveCheck(() => []);
	const gas = deferred();
	onTestFinished(gas.release);
	const gasReference = 'Generator[carrier="gas"].p';
	const { box, previewed, queryClient } = renderChecked(
		'sum(Generator[carrier="wind"].p) <= sum(Generator[carrier="gas"].p)',
		{
			matches: { [gasReference]: ["Z1 gas"] },
			hold: { [gasReference]: gas.held },
		},
	);
	await waitFor(() => expect(previewed).toEqual([gasReference]));
	await userEvent.click(box);
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Act
	gas.release();
	await waitFor(() =>
		expect(
			queryClient.getQueryData([
				...networkPreview(NETWORK, "constraint").queryKey,
				gasReference,
			]),
		).toBeDefined(),
	);

	// Assert
	expect(previewed).toEqual([gasReference]);
	const matches = screen.getByRole("region", { name: "Matches" });
	expect(matches).toHaveTextContent('Generator[carrier="wind"].p');
	expect(matches).not.toHaveTextContent("Z1 gas");
});

test("Matches asks only once the cursor has settled on a reference", async () => {
	// Arrange
	serveCheck(() => []);
	const { box, previewed } = renderChecked("sum(Generator.p) <=", {
		matches: { "Generator.p": ["Z1 gas"] },
	});
	await userEvent.click(box);

	// Act
	await userEvent.keyboard(" 1");
	await screen.findByRole("region", { name: "Matches" });
	await settle();

	// Assert
	expect(previewed).toEqual([]);
	await waitFor(() => expect(previewed).toEqual(["Generator.p"]));
});

test("At the cursor reads a filtered reference in words", async () => {
	// Arrange
	serveCheck(() => []);
	const { box } = renderChecked('sum(Generator[carrier="wind"].p) <= 1');
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Assert
	const here = await screen.findByRole("region", { name: "At the cursor" });
	await waitFor(() =>
		expect(here).toHaveTextContent(
			'Active power (MW) of each Generator whose carrier is "wind". A variable.',
		),
	);
});

test.each([
	["before the list", -1],
	["past the list's end", 5],
	["between two places", 0.5],
])("a constraint placed %s is not checked", async (_, at) => {
	// Arrange
	serveCheck(() => []);

	// Act
	renderChecked("sum(Generator.p) <= 1", { at });
	await settle();

	// Assert
	expect(checkRequests).toEqual([]);
	expect(screen.queryByText("Checks out")).not.toBeInTheDocument();
});

test("problems with no span each draw a mark of no width, leaving the text in place", async () => {
	// Arrange
	const text = "sum(Generator.p) <= 1";
	const end = text.length;
	serveCheck(() => [
		{ severity: "error", message: "Cut short.", position: end, end },
		{ severity: "warning", message: "Also short.", position: end, end },
	]);
	const errors = vi.spyOn(console, "error");

	// Act
	const { box, container } = renderChecked(text);
	await screen.findByText("Cut short.");

	// Assert
	expect(box.nextElementSibling?.textContent).toBe(text);
	expect(container.querySelectorAll("[data-severity]")).toHaveLength(2);
	expect(errors).not.toHaveBeenCalled();
});

test("a warning alone leaves the box valid", async () => {
	// Arrange
	serveCheck(() => [
		{ severity: "warning", message: "Matches nothing.", position: 4, end: 15 },
	]);

	// Act
	const { box } = renderChecked("sum(Generator.p) <= 1");
	await screen.findByText("Matches nothing.");

	// Assert
	expect(box).not.toHaveAttribute("aria-invalid");
});

test("with neither a check nor a preview, only At the cursor shows", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "sum(Generator.p) <= 1" });

	// Act
	await userEvent.click(box);

	// Assert
	expect(
		await screen.findByRole("region", { name: "At the cursor" }),
	).toBeVisible();
	await settle();
	expect(screen.queryByRole("region", { name: "Matches" })).toBeNull();
	expect(screen.queryByText("Checks out")).toBeNull();
	expect(within(screen.getByRole("status")).queryByRole("list")).toBeNull();
});

// The generated handlers answer 200; a resolver that throws a response answers with it.
const problem = (status: number, detail: string) =>
	HttpResponse.json(
		{ type: "about:blank", title: "Refused", status, detail },
		{ status },
	);

const refusingCheck = (status: number, detail: string) =>
	getCheckNetworkConstraintsMockHandler(() => {
		throw problem(status, detail);
	});

test("a check the server refuses reads Couldn't check, with the server's detail", async () => {
	// Arrange
	serveCheck(() => []);
	server.use(refusingCheck(422, "This framework takes no custom constraints."));

	// Act
	renderChecked("sum(Generator.p) <= 1");

	// Assert
	expect(
		await within(screen.getByRole("status")).findByText(
			"Couldn't check: This framework takes no custom constraints.",
		),
	).toBeVisible();
	expect(screen.queryByText("Checks out")).not.toBeInTheDocument();
});

test("a check the server does not answer reads Couldn't check", async () => {
	// Arrange
	serveCheck(() => []);
	server.use(
		getCheckNetworkConstraintsMockHandler(() => {
			throw HttpResponse.error();
		}),
	);

	// Act
	renderChecked("sum(Generator.p) <= 1");

	// Assert
	expect(
		await within(screen.getByRole("status")).findByText(
			"Couldn't check: the server did not answer.",
		),
	).toBeVisible();
});

test("a preview the server refuses reads Couldn't check in Matches", async () => {
	// Arrange
	serveCheck(() => []);
	const { box } = renderChecked("sum(Generator.p) <= 1");
	server.use(
		getPreviewNetworkExpressionMockHandler(() => {
			throw problem(503, "The network is being saved.");
		}),
	);

	// Act
	await userEvent.click(box);

	// Assert
	const matches = await screen.findByRole("region", { name: "Matches" });
	await waitFor(() =>
		expect(matches).toHaveTextContent(
			"Couldn't check: The network is being saved.",
		),
	);
});

test("an unknown attribute is marked from the registry before the server answers", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);

	// Act
	const { container } = renderChecked("sum(Generator.p_nmo) <= 1");

	// Assert
	expect(await screen.findByText(UNKNOWN_P_NMO)).toBeVisible();
	expect(marked(container, "error")).toEqual(["p_nmo"]);
});

test("an unknown component type is marked from the registry", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);

	// Act
	renderChecked("sum(Gen.p) <= 1");

	// Assert
	expect(
		await screen.findByText("PyPSA has no component type `Gen`."),
	).toBeVisible();
});

const HEAT_OUTPUT = {
	name: "heat_output",
	arguments: ["components?"],
	description: "Heat put out.",
	unit: "MWh",
	dimensions: ["components" as const, "time" as const],
	component_types: null,
};

test("a measure of the framework is refused in a constraint before the server answers", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [HEAT_OUTPUT],
			built_ins: [],
		}),
	);

	// Act
	renderChecked("sum(heat_output(Generator)) <= 1");

	// Assert
	expect(
		await screen.findByText(
			"`heat_output` is a result, which a constraint can't use.",
		),
	).toBeVisible();
});

test("a result paired with a variable is refused in a constraint, naming the variable", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);

	// Act
	renderChecked("Generator.chosen_size <= 1");

	// Assert
	expect(
		await screen.findByText(
			"`Generator.chosen_size` is a result, which a constraint can't use. Write `Generator.p_nom`.",
		),
	).toBeVisible();
});

test("a built-in of the framework is refused in a constraint before the server answers", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [],
			built_ins: [{ ...HEAT_OUTPUT, name: "curtailment" }],
		}),
	);

	// Act
	renderChecked("sum(curtailment(Generator)) <= 1");

	// Assert
	expect(
		await screen.findByText(
			"`curtailment` is a result, which a constraint can't use.",
		),
	).toBeVisible();
});

test("a call the framework does not declare names the framework as its read names it", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMockHandler(({ params }) => ({
			...getGetFrameworkResponseMock(),
			name: params.framework === "pypsa" ? "Heat" : "",
		})),
	);

	// Act
	renderChecked("sum(heat_output(Generator)) <= 1");

	// Assert
	expect(
		await screen.findByText(
			"`heat_output` is not a function or a measure of a Heat network.",
		),
	).toBeVisible();
});

test("a call the framework does not declare names the framework by its known spelling when its read fails", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMockHandler(() => {
			throw problem(503, "Down.");
		}),
	);

	// Act
	renderChecked("sum(heat_output(Generator)) <= 1");

	// Assert
	expect(
		await screen.findByText(
			"`heat_output` is not a function or a measure of a PyPSA network.",
		),
	).toBeVisible();
});

test("while the measures are unread, a constraint of language functions alone is still checked", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler(async () => {
			await later.held;
			return { measures: [], built_ins: [] };
		}),
	);

	// Act
	renderChecked("sum(Generator.p_nom * Generator.p) <= 1");

	// Assert
	expect(
		await screen.findByText(
			"Two variables can't be multiplied: a constraint must be linear, so a variable can only be multiplied by an input or a number.",
		),
	).toBeVisible();
});

test("while the measures are unread, an unknown component type is still marked", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler(async () => {
			await later.held;
			return { measures: [], built_ins: [] };
		}),
	);

	// Act
	renderChecked("sum(Gen.p) <= 1");

	// Assert
	expect(
		await screen.findByText("PyPSA has no component type `Gen`."),
	).toBeVisible();
});

test("while the measures are unread, a call that may be a measure is not refused", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	const measures = deferred();
	onTestFinished(measures.release);
	server.use(
		getGetFrameworkMeasuresMockHandler(async () => {
			await measures.held;
			return { measures: [], built_ins: [] };
		}),
	);
	renderChecked("sum(heat_output(Generator)) <= 1");
	await settle();
	await settle();
	const unread = screen.queryByText(/is not a function or a measure/);

	// Act
	measures.release();

	// Assert
	expect(unread).toBeNull();
	expect(
		await screen.findByText(/`heat_output` is not a function or a measure/),
	).toBeVisible();
});

test("while the measures are unread, a call named like a keyword is not refused", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler(async () => {
			await later.held;
			return { measures: [], built_ins: [] };
		}),
	);

	// Act
	renderChecked("sum(in(Generator)) <= 1");
	await settle();
	await settle();

	// Assert
	expect(screen.queryByText(/is not a function or a measure/)).toBeNull();
});

test("while the measures are unread, a refusal before any call that needs them is shown", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler(async () => {
			await later.held;
			return { measures: [], built_ins: [] };
		}),
	);

	// Act
	renderChecked("Generator.p_nom * Generator.p <= sum(heat_output(Generator))");

	// Assert
	expect(
		await screen.findByText(
			"Two variables can't be multiplied: a constraint must be linear, so a variable can only be multiplied by an input or a number.",
		),
	).toBeVisible();
});

test("while the framework's name is unread, a measure is still refused as a result", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [HEAT_OUTPUT],
			built_ins: [],
		}),
		getGetFrameworkMockHandler(async () => {
			await later.held;
			return getGetFrameworkResponseMock();
		}),
	);

	// Act
	renderChecked("sum(heat_output(Generator)) <= 1");

	// Assert
	expect(
		await screen.findByText(
			"`heat_output` is a result, which a constraint can't use.",
		),
	).toBeVisible();
});

test("when the measures read fails, a call the language does not name is refused", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler(() => {
			throw problem(503, "Down.");
		}),
	);

	// Act
	renderChecked("sum(mediam(Generator.p)) <= 1");

	// Assert
	expect(
		await screen.findByText(/`mediam` is not a function or a measure/),
	).toBeVisible();
});

test("a rolling window in text that does not parse yet is not refused as a call", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	server.use(
		getGetFrameworkMeasuresMockHandler(() => {
			throw problem(503, "Down.");
		}),
	);

	// Act
	renderChecked("sum(mediam(Generator.p), over=rolling(24))");

	// Assert
	expect(
		await screen.findByText(/`mediam` is not a function or a measure/),
	).toBeVisible();
	expect(screen.queryByText(/`rolling` is not a function/)).toBeNull();
});

test("on a Calliope network, an unknown component type is named in Calliope's words", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	const keys = ["name", "nodes", "techs", "carriers"];

	// Act
	renderChecked("sum(Gen.p) <= 1", {
		network: { ...NETWORK, framework: "calliope" },
		vocabulary: {
			quantities: [
				{ name: "TechNode.flow_cap", kind: "variable", filter_keys: keys },
				{ name: "Tech.flow_cap", kind: "variable", filter_keys: keys },
			],
			filter_keys: keys,
			measure_keys: [],
		},
	});

	// Assert
	expect(
		await screen.findByText(
			"Calliope has no quantity on `Gen`. Use `TechNode` or `Tech`.",
		),
	).toBeVisible();
});

test("while the check fails, an unknown name is still marked", async () => {
	// Arrange
	serveCheck(() => []);
	server.use(refusingCheck(503, "Down."));

	// Act
	renderChecked("sum(Generator.p_nmo) <= 1");

	// Assert
	expect(await screen.findByText("Couldn't check: Down.")).toBeVisible();
	expect(await screen.findByText(UNKNOWN_P_NMO)).toBeVisible();
});

test("accepting a value whose quote is not closed keeps the rest of the expression", async () => {
	// Arrange
	serveRows();
	const text = 'sum(Generator[carrier="ga].p) <= 100';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf("ga") + 2}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()).toEqual(["gas"]));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[carrier="gas"].p) <= 100');
});

test.each([
	["isComposing", { isComposing: true }],
	["keyCode 229", { keyCode: 229 }],
])(
	"Enter while an input method composes (%s) leaves the list alone",
	async (_, init) => {
		// Arrange
		const { box } = renderEditor();
		await userEvent.type(box, "sum(Gen");
		await waitFor(() => expect(offered()).toEqual(["Generator"]));

		// Act
		fireEvent.keyDown(box, { key: "Enter", ...init });

		// Assert
		expect(box).toHaveValue("sum(Gen)");
		expect(screen.getByRole("listbox", { name: "Completions" })).toBeVisible();
	},
);

test("Shift+Down extends the selection rather than moving through the list", async () => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "s");
	await waitFor(() => expect(offered().length).toBeGreaterThan(1));
	const first = box.getAttribute("aria-activedescendant");

	// Act
	await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Assert
	expect(box).toHaveAttribute("aria-activedescendant", first ?? "");
});

test("a keyword before a space adds no second space", async () => {
	// Arrange
	const text = "where(Bus.v_nom > 1 a Bus.v_nom < 2, Bus.v_nom, 0)";
	const { box } = renderEditor({ initial: text, mode: "derived" });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf(" a ") + 2}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()).toContain("and"));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue(
		"where(Bus.v_nom > 1 and Bus.v_nom < 2, Bus.v_nom, 0)",
	);
});

test("after a keyword that reuses a space, typing goes after the space", async () => {
	// Arrange
	const text = "where(Bus.v_nom > 1 a Bus.v_nom < 2, Bus.v_nom, 0)";
	const { box } = renderEditor({ initial: text, mode: "derived" });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf(" a ") + 2}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()).toContain("and"));
	await userEvent.keyboard("{Enter}");

	// Act
	await userEvent.keyboard("x");

	// Assert
	expect(box).toHaveValue(
		"where(Bus.v_nom > 1 and xBus.v_nom < 2, Bus.v_nom, 0)",
	);
});

test("accepting a value from before an unclosed quote keeps the rest of the expression", async () => {
	// Arrange
	serveRows();
	const text = 'sum(Generator[carrier="ga].p) <= 100';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf('"')}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()).toEqual(["gas", "wind"]));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[carrier="gas"].p) <= 100');
});

test.each([
	["isComposing", { isComposing: true }],
	["keyCode 229", { keyCode: 229 }],
])(
	"a Ctrl+Space an input method is composing (%s) is left to it",
	async (_, init) => {
		// Arrange
		const { box } = renderEditor({ initial: "sum(Generator." });
		await userEvent.click(box);
		await userEvent.keyboard("{Control>} {/Control}");
		await waitFor(() => expect(offered()).not.toEqual([]));
		await userEvent.keyboard("{Escape}");

		// Act
		const unprevented = fireEvent.keyDown(box, {
			key: " ",
			code: "Space",
			ctrlKey: true,
			...init,
		});

		// Assert
		expect(unprevented).toBe(true);
		expect(
			screen.queryByRole("listbox", { name: "Completions" }),
		).not.toBeInTheDocument();
	},
);

test("accepting a value with a space from before an unclosed quote replaces the whole value", async () => {
	// Arrange
	serveRows();
	const text = 'sum(Generator[name="Z1 ga].p) <= 100';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf('"')}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()[0]).toBe("Z1 gas"));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[name="Z1 gas"].p) <= 100');
});

test("the highlighted offer stays chosen when offers arrive above it", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	const { box } = renderEditor({ mode: "derived" });
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await held;
			return { items: [type("markets", "Market", GRID, 1, "always")] };
		}),
	);
	await userEvent.type(box, "m");
	await waitFor(() => expect(offered().length).toBeGreaterThan(1));
	await userEvent.keyboard("{ArrowDown}");
	const chosen = screen
		.getAllByRole("option")
		.find((option) => option.getAttribute("aria-selected") === "true")
		?.firstElementChild?.textContent;

	// Act
	release();
	await waitFor(() => expect(offered()[0]).toBe("Market"));
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue(`${chosen}()`);
});

test("a bracket typed inside a quoted value is written alone", async () => {
	// Arrange
	const text = 'sum(Generator[name="North "].p) <= 1';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(`{Home}{ArrowRight>${text.indexOf(' "]') + 1}/}`);

	// Act
	await userEvent.keyboard("(");

	// Assert
	expect(box).toHaveValue('sum(Generator[name="North ("].p) <= 1');
});

test("a closing bracket typed before one inside a quoted value is written", async () => {
	// Arrange
	const text = 'sum(Generator[name="a]"].p) <= 1';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(`{Home}{ArrowRight>${text.indexOf("a]") + 1}/}`);

	// Act
	await userEvent.keyboard("]");

	// Assert
	expect(box).toHaveValue('sum(Generator[name="a]]"].p) <= 1');
});

test("a value given with Windows line endings pairs brackets as one with Unix ones", async () => {
	// Arrange
	const { box } = renderEditor({ initial: "x <=\r\n2" });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{End}(");

	// Assert
	expect(box).toHaveValue("x <=\n2()");
});

test("a quoted value typed with an escape still finds the name it spells", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler({
			version_id: "v-7",
			items: [{ component_type: "Generator", name: "North\\West" }],
			total: 1,
			limit: null,
			offset: 0,
		}),
	);
	const { box } = renderEditor({
		initial: 'sum(Generator[name="North\\\\',
	});
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{End}{Control>} {/Control}");

	// Assert
	await waitFor(() => expect(offered()).toEqual(["North\\West"]));
});

test("accepting a value whose quote is not closed, with a space after the cursor, keeps what follows", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler({
			version_id: "v-7",
			items: [{ component_type: "Generator", name: "North Park" }],
			total: 1,
			limit: null,
			offset: 0,
		}),
	);
	const text = 'sum(Generator[name="North West) <= 100';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf(" West")}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()).toEqual(["North Park"]));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[name="North Park") <= 100');
});

test("accepting a value in an unclosed quote ends it at the filter's next comma", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler({
			version_id: "v-7",
			items: [{ component_type: "Generator", name: "North" }],
			total: 1,
			limit: null,
			offset: 0,
		}),
	);
	const text = 'sum(Generator[name="No, carrier=gas].p) <= 100';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf("No") + 2}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()).toEqual(["North"]));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[name="North", carrier=gas].p) <= 100');
});

test("accepting a value whose quote closes a later value ends it at the filter's bracket", async () => {
	// Arrange
	serveRows();
	const text =
		'sum(Generator[carrier="ga].p) + sum(Generator[carrier="wind"].p) <= 100';
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(
		`{Home}{ArrowRight>${text.indexOf("ga]") + 2}/}{Control>} {/Control}`,
	);
	await waitFor(() => expect(offered()).toEqual(["gas"]));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue(
		'sum(Generator[carrier="gas"].p) + sum(Generator[carrier="wind"].p) <= 100',
	);
});

test("inside a single-quoted value, a double quote is written", async () => {
	// Arrange
	const text = "sum(Generator[name='a'].p) <= 1";
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(`{Home}{ArrowRight>${text.indexOf("a'") + 1}/}`);

	// Act
	await userEvent.keyboard('"x');

	// Assert
	expect(box).toHaveValue("sum(Generator[name='a\"x'].p) <= 1");
});

test("a single quote typed at a single-quoted value's end steps over it", async () => {
	// Arrange
	const text = "sum(Generator[name='a'].p) <= 1";
	const { box } = renderEditor({ initial: text });
	await userEvent.click(box);
	await userEvent.keyboard(`{Home}{ArrowRight>${text.indexOf("a'") + 1}/}`);

	// Act
	await userEvent.keyboard("'");

	// Assert
	expect(box).toHaveValue(text);
});

test.each([
	["Shift+Enter", "{Shift>}{Enter}{/Shift}"],
	["Alt+Enter", "{Alt>}{Enter}{/Alt}"],
])("%s with an option highlighted does not take it", async (_, keys) => {
	// Arrange
	const { box } = renderEditor();
	await userEvent.type(box, "sum(Gen");
	await waitFor(() => expect(offered()).toEqual(["Generator"]));

	// Act
	await userEvent.keyboard(keys);

	// Assert
	expect((box as HTMLTextAreaElement).value).not.toContain("Generator");
});

test("the box's description reads each problem, the reading at the cursor and the match count", async () => {
	// Arrange
	serveCheck(() => [
		{ severity: "error", message: "Too tight.", position: 4, end: 15 },
	]);
	const { box } = renderChecked("sum(Generator.p) <= 1", {
		matches: { "Generator.p": ["Z1 gas", "Z2 gas"] },
	});
	await userEvent.click(box);

	// Act
	await screen.findByText("2 generators");

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			expect.stringMatching(/Error at Generator\.p:\s*Too tight\./),
		),
	);
	expect(box).toHaveAccessibleDescription(
		expect.stringContaining("Active power (MW) of every Generator."),
	);
	expect(box).toHaveAccessibleDescription(
		expect.stringContaining("2 generators"),
	);
	// A browser reads a labelled element's label, not its content, as a description.
	for (const id of describing(box)) {
		expect(document.getElementById(id)).not.toHaveAttribute("aria-label");
	}
});

test("an unknown name is marked at once although the syntax is not complete", async () => {
	// Arrange
	serveCheck(() => []);

	// Act
	const { container } = renderChecked("sum(Generator.p_nmo) <=");

	// Assert
	await waitFor(() => expect(marked(container, "error")).toContain("p_nmo"));
});

test("the server's answer replaces the browser's unknown name", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);
	renderChecked("sum(Generator.p_nmo) <= 1");
	await screen.findByText(UNKNOWN_P_NMO);

	// Act
	later.release();

	// Assert
	expect(await screen.findByText("Checks out")).toBeVisible();
	expect(screen.queryByText(UNKNOWN_P_NMO)).toBeNull();
});

test("the constraint being written is checked under a fixed name", async () => {
	// Arrange
	serveCheck(() => []);

	// Act
	renderChecked("sum(Generator.p) <= 1");
	await screen.findByText("Checks out");

	// Assert
	expect(checkRequests).toEqual([
		[
			{ name: "gas_cap", expression: "sum(Generator.p) <= 10" },
			{ name: "Draft", expression: "sum(Generator.p) <= 1" },
		],
	]);
});

test("a preview in flight is not sent again after an edit the parser refuses", async () => {
	// Arrange
	serveCheck(() => []);
	const held = deferred();
	onTestFinished(held.release);
	const { box, previewed } = renderChecked("sum(Generator.p) <= 1", {
		hold: { "Generator.p": held.held },
	});
	await waitFor(() => expect(previewed).toEqual(["Generator.p"]));
	await userEvent.click(box);

	// Act
	await userEvent.keyboard(" +");
	await userEvent.keyboard("{Backspace}{Backspace}{Home}{ArrowRight>15/}_nom");
	await waitFor(() => expect(previewed).toContain("Generator.p_nom"));
	await settle();

	// Assert
	expect(previewed).toEqual(["Generator.p", "Generator.p_nom"]);
});

test("a fault both the browser's checks find is listed once", async () => {
	// Arrange
	serveCheck(() => []);

	// Act
	renderChecked("sum(Generator.p_nom) <=");
	await settle();
	await settle();

	// Assert
	expect(
		within(screen.getByRole("status")).getAllByRole("listitem"),
	).toHaveLength(1);
});

test("after a step, an unknown attribute is named as the server names it", async () => {
	// Arrange
	const later = deferred();
	onTestFinished(later.release);
	serveCheck(
		() => [],
		() => later.held,
	);

	// Act
	renderChecked("sum(Generator.bus.v_nomm) <= 1");

	// Assert
	expect(
		await screen.findByText("`Bus.v_nomm` is not an attribute."),
	).toBeVisible();
});

test("Matches does not repeat a problem the check lists at the same place", async () => {
	// Arrange
	const message = "`Bus.v_nmo` is not an attribute.";
	serveCheck(() => [{ severity: "error", message, position: 4, end: 13 }]);
	const { box } = renderChecked("sum(Bus.v_nmo) <= 1");
	server.use(
		getPreviewNetworkExpressionMockHandler({
			version_id: "v-7",
			timesteps: [],
			matched: 0,
			components: [],
			value: null,
			problem: { severity: "error", message, position: 0, end: 9 },
		}),
	);

	// Act
	await userEvent.click(box);
	const matches = await screen.findByRole("region", { name: "Matches" });
	await waitFor(() => expect(screen.getAllByText(message)).toHaveLength(1));
	await settle();

	// Assert
	expect(within(matches).queryByText(message)).toBeNull();
});

test("an answer that lands after an edit undone at once waits for the text to hold still", async () => {
	// Arrange
	const text = "sum(Generator.p) <= 1";
	const answer = deferred();
	onTestFinished(answer.release);
	serveCheck(
		() => [{ severity: "error", message: "Too tight.", position: 4, end: 15 }],
		() => answer.held,
	);
	const { box } = renderChecked(text);
	await waitFor(() => expect(checkRequests).toHaveLength(1));
	await userEvent.click(box);
	await userEvent.keyboard("0{Backspace}");

	// Act
	answer.release();
	await waitFor(() => expect(box).toHaveAttribute("aria-invalid", "true"));

	// Assert
	expect(
		within(screen.getByRole("status")).queryByText("Too tight."),
	).toBeNull();
	expect(
		await within(screen.getByRole("status")).findByText("Too tight."),
	).toBeVisible();
});

test("an error colours the box, not the text under it", async () => {
	// Arrange
	serveCheck(() => [
		{ severity: "error", message: "Too tight.", position: 4, end: 15 },
	]);
	const { box } = renderChecked("sum(Generator.p) <= 1");
	await userEvent.click(box);

	// Act
	await screen.findByText("Too tight.");

	// Assert
	// The field colours all it holds while invalid; each part under the box keeps its own.
	expect(screen.getByRole("status")).toHaveClass("text-foreground");
	expect(
		await screen.findByRole("region", { name: "At the cursor" }),
	).toHaveClass("text-foreground");
	expect(screen.getByRole("region", { name: "Matches" })).toHaveClass(
		"text-foreground",
	);
});

test("a read-only box is a plain text box, and its ⓘ names no completion keys", async () => {
	// Arrange
	renderEditor({ initial: "sum(Generator.p) <= 10", readOnly: true });

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "About Expression" }),
	);

	// Assert
	const box = screen.getByRole("textbox", { name: "Expression" });
	expect(box).toHaveAttribute("readonly");
	expect(box).not.toHaveAttribute("aria-autocomplete");
	const help = await screen.findByRole("dialog");
	expect(help).toHaveTextContent("A quantity, a comparison");
	expect(help).not.toHaveTextContent("Space");
});

test("a read-only box takes no typing and offers no completions, and At the cursor still reads", async () => {
	// Arrange
	const { box } = renderEditor({
		initial: "sum(Generator.p) <= 10",
		readOnly: true,
	});
	await userEvent.click(box);

	// Act
	await userEvent.keyboard(
		"{End} + 1{Home}{ArrowRight>14/}{Control>} {/Control}",
	);

	// Assert
	expect(box).toHaveValue("sum(Generator.p) <= 10");
	expect(box).toHaveAttribute("readonly");
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
	await userEvent.keyboard("{Home}{ArrowRight>6/}");
	const here = await screen.findByRole("region", { name: "At the cursor" });
	await waitFor(() => expect(here).toHaveTextContent("Active power (MW)"));
});

test("a check the server fails reads Couldn't check without first retrying", async () => {
	// Arrange
	serveCheck(() => []);
	server.use(refusingCheck(503, "Down."));
	const { box, queryClient } = renderChecked("sum(Generator.p) <=");
	queryClient.setDefaultOptions({ queries: { retry: 3 } });
	await userEvent.click(box);

	// Act
	await userEvent.keyboard(" 1");

	// Assert
	expect(await screen.findByText("Couldn't check: Down.")).toBeVisible();
});

test("a preview the server fails reads Couldn't check without first retrying", async () => {
	// Arrange
	serveCheck(() => []);
	const { box, queryClient } = renderChecked("sum(Generator.p) <=");
	queryClient.setDefaultOptions({ queries: { retry: 3 } });
	server.use(
		getPreviewNetworkExpressionMockHandler(() => {
			throw problem(503, "Saving.");
		}),
	);
	await userEvent.click(box);

	// Act
	await userEvent.keyboard(" 1");

	// Assert
	const matches = await screen.findByRole("region", { name: "Matches" });
	await waitFor(() =>
		expect(matches).toHaveTextContent("Couldn't check: Saving."),
	);
});

test("a value with Windows line endings is checked, and marked, as the box holds it", async () => {
	// Arrange
	serveCheck((expression) => {
		const at = expression.indexOf("Generator.p");
		return [
			{ severity: "error", message: "Too tight.", position: at, end: at + 11 },
		];
	});

	// Act
	const { container } = renderChecked("1 <=\r\nsum(Generator.p)");
	await screen.findByText("Too tight.");

	// Assert
	expect(marked(container, "error")).toEqual(["Generator.p"]);
});

test("At the cursor quotes a name that starts with a quote whole", async () => {
	// Arrange
	serveCheck(() => []);
	const text = "sum(Generator['\"Alpha'].p) <= 1";
	const { box } = renderChecked(text);
	await userEvent.click(box);

	// Act
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Assert
	const here = await screen.findByRole("region", { name: "At the cursor" });
	await waitFor(() => expect(here).toHaveTextContent('of Generator ""Alpha".'));
});
