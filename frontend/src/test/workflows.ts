import userEvent from "@testing-library/user-event";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { PreviewTable } from "@tz-ps-conductor/sdk/generated/model/previewTable";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowFunctionSignature } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionSignature";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunGraph } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraph";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import type { WorkflowRunStepPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunStepPage";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowVariableType } from "@tz-ps-conductor/sdk/generated/model/workflowVariableType";
import { getGetNetworkResponseMock } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { field, SUPPLY, type } from "@/test/components";

const NETWORK = { kind: "network", is_nullable: false } as const;

const net = {
	name: "net",
	type: NETWORK,
	is_required: true,
	is_keyword_only: false,
} as const;

// The catalog tz_ps_workflow's steps.py announces, cut to the steps the tests use.
// Nothing compares them; keep the labels, groups and parameters in step by hand.
export const WORKFLOW_STEPS: WorkflowStepDescription[] = [
	{
		name: "workflow.load",
		version: 1,
		label: "Load",
		group: "Storage",
		description: "Reads one saved version of a network from its project.",
		package: "tz-ps-workflow",
		is_editable: true,
		parameters: [
			{
				name: "version",
				type: { kind: "network_ref", is_nullable: false },
				is_required: true,
				is_keyword_only: false,
			},
		],
		output: NETWORK,
	},
	{
		name: "workflow.change",
		version: 1,
		label: "Change",
		group: "Model",
		description:
			"Sets, adds to or multiplies one or more values of one component, but not a time series.",
		package: "tz-ps-workflow",
		is_editable: true,
		parameters: [
			net,
			{
				name: "component_type",
				type: { kind: "string", is_nullable: false },
				is_required: true,
				is_keyword_only: false,
			},
			{
				name: "name",
				type: { kind: "string", is_nullable: false },
				is_required: true,
				is_keyword_only: false,
			},
			{
				name: "attributes",
				type: { kind: "attribute_changes", is_nullable: false },
				is_required: false,
				is_keyword_only: true,
			},
		],
		output: NETWORK,
	},
	{
		name: "workflow.solve",
		version: 1,
		label: "Solve",
		group: "Model",
		description:
			"Solves the network and gives the solved network and its objective. A failed solve stops the run, except an infeasible solve when on_infeasible is CONTINUE.",
		package: "tz-ps-workflow",
		is_editable: true,
		parameters: [
			net,
			{
				name: "on_infeasible",
				type: {
					kind: "enum",
					is_nullable: false,
					allowed_values: ["fail", "continue"],
				},
				is_required: false,
				is_keyword_only: false,
				default: "fail",
			},
			{
				name: "params",
				type: { kind: "mapping", is_nullable: true },
				is_required: false,
				is_keyword_only: false,
				default: null,
			},
		],
		output: {
			kind: "model",
			is_nullable: false,
			fields: [
				{ name: "is_feasible", type: { kind: "boolean", is_nullable: false } },
				{ name: "detail", type: { kind: "string", is_nullable: true } },
				{ name: "objective", type: { kind: "number", is_nullable: true } },
				{ name: "run_id", type: { kind: "string", is_nullable: false } },
				{ name: "network", type: NETWORK },
			],
		},
	},
	{
		name: "workflow.save",
		version: 1,
		label: "Save",
		group: "Storage",
		description:
			"Writes the network to a project. Name exactly one of as_new_version_of, a network the project holds, and as_new_network, a network it does not.",
		package: "tz-ps-workflow",
		is_editable: true,
		parameters: [
			net,
			{
				name: "as_new_version_of",
				type: { kind: "network_ref", is_nullable: true },
				is_required: false,
				is_keyword_only: true,
				default: null,
			},
			{
				name: "as_new_network",
				type: { kind: "network_ref", is_nullable: true },
				is_required: false,
				is_keyword_only: true,
				default: null,
			},
			{
				name: "title",
				type: { kind: "string", is_nullable: false },
				is_required: false,
				is_keyword_only: true,
				default: "workflow save",
			},
		],
		output: { kind: "network_ref", is_nullable: false },
	},
	{
		name: "workflow.calculate",
		version: 1,
		label: "Calculate",
		group: "Calculate",
		description:
			"Works out one number from an expression over a solved network.",
		package: "tz-ps-workflow",
		is_editable: true,
		parameters: [
			net,
			{
				name: "expression",
				type: { kind: "expression", is_nullable: false },
				is_required: true,
				is_keyword_only: false,
			},
		],
		output: { kind: "number", is_nullable: false },
	},
];

// The labels tz_ps_workflow gives its variable types.
export const WORKFLOW_VARIABLE_TYPES = [
	{ name: "NetworkRef", label: "Network" },
	{ name: "float", label: "Number" },
	{ name: "int", label: "Whole number" },
	{ name: "bool", label: "True or false" },
	{ name: "str", label: "Text" },
];

const extraStep = (
	name: string,
	label: string,
	parameters: WorkflowStepDescription["parameters"],
): WorkflowStepDescription => ({
	name,
	version: 1,
	label,
	group: null,
	description: null,
	package: "tz-extra",
	is_editable: true,
	parameters,
	output: { kind: "number", is_nullable: false },
});

// A step whose input has a default; one that takes `def combine(*values: float)`,
// which the catalog lists as an unknown positional with no default; and one whose
// keywords take a mapping, a list, a model of plain fields and an unknown type.
export const EXTRA_STEPS: WorkflowStepDescription[] = [
	extraStep("extra.capped", "Capped", [
		{
			name: "limit",
			type: { kind: "number", is_nullable: true },
			is_required: false,
			is_keyword_only: false,
			default: 5,
		},
	]),
	extraStep("extra.scaled", "Scaled", [
		{
			name: "factor",
			type: { kind: "expression", is_nullable: false },
			is_required: false,
			is_keyword_only: true,
			default: 1000,
		},
		{
			name: "flag",
			type: { kind: "expression", is_nullable: false },
			is_required: false,
			is_keyword_only: true,
		},
	]),
	extraStep("extra.rated", "Rated", [
		{
			name: "rate",
			type: { kind: "expression", is_nullable: false },
			is_required: true,
			is_keyword_only: true,
			default: 1000,
		},
	]),
	extraStep("extra.guarded", "Guarded", [
		{
			name: "constructor",
			type: { kind: "boolean", is_nullable: false },
			is_required: false,
			is_keyword_only: true,
			default: true,
		},
	]),
	extraStep("extra.combine", "Combine", [
		{
			name: "values",
			type: { kind: "unknown", is_nullable: false },
			is_required: false,
			is_keyword_only: false,
		},
	]),
	extraStep("extra.tune", "Tune", [
		net,
		...(
			[
				["options", { kind: "mapping", is_nullable: true }],
				[
					"years",
					{
						kind: "list",
						is_nullable: true,
						items: [{ kind: "integer", is_nullable: false }],
					},
				],
				[
					"flags",
					{
						kind: "list",
						is_nullable: true,
						items: [{ kind: "boolean", is_nullable: false }],
					},
				],
				[
					"modes",
					{
						kind: "list",
						is_nullable: true,
						items: [
							{
								kind: "enum",
								is_nullable: false,
								allowed_values: ["fast", "slow"],
							},
						],
					},
				],
				[
					"things",
					{
						kind: "list",
						is_nullable: true,
						items: [
							{
								kind: "model",
								is_nullable: false,
								fields: [
									{ name: "id", type: { kind: "string", is_nullable: false } },
								],
							},
						],
					},
				],
				[
					"bounds",
					{
						kind: "model",
						is_nullable: true,
						fields: [
							{ name: "low", type: { kind: "number", is_nullable: false } },
							{ name: "high", type: { kind: "number", is_nullable: false } },
						],
					},
				],
				["extra", { kind: "unknown", is_nullable: true }],
				[
					"regions",
					{
						kind: "list",
						is_nullable: true,
						items: [{ kind: "string", is_nullable: false }],
					},
				],
			] as const
		).map(([name, type]) => ({
			name,
			type: type as WorkflowStepDescription["output"],
			is_required: false,
			is_keyword_only: true,
		})),
	]),
];

export const BOUNDED_STEP = extraStep("extra.bounded", "Bounded", [
	{
		name: "bound",
		type: { kind: "bound_change", is_nullable: false },
		is_required: true,
		is_keyword_only: true,
	},
]);

export const RAISE_GAS: WorkflowForm = {
	name: "raise-gas",
	variables: [
		{
			name: "base",
			type: "NetworkRef",
			framework: "pypsa",
			default: { project: "Demo", name: "short-of-supply" },
		},
		{ name: "gas_price", type: "float", default: 45 },
	],
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "loop_until",
			id: "raise-loop",
			max_passes: 10,
			on_limit: "stop",
			body: [
				{
					kind: "step",
					id: "solve",
					step: "workflow.solve",
					keywords: { on_infeasible: "continue" },
				},
				{
					kind: "finished_when",
					condition: { $output: "solve", attributes: ["is_feasible"] },
					value: { $output: "solve", attributes: ["network"] },
				},
				{
					kind: "step",
					id: "raise",
					step: "workflow.change",
					input: { $loop_input: {} },
					keywords: {
						component_type: "Generator",
						name: "gas",
						p_nom: { $add: 20 },
					},
				},
			],
		},
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_version_of: { $var: "base" } },
		},
	],
};

// What the server's check answers for RAISE_GAS.
export const RAISE_GAS_CODE = `# raise_gas.py, generated by tz_ps_workflow
from typing import Annotated

from tz_ps_conductor import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import Finished, NextPass, OfFramework, loop_until
from tz_ps_workflow.steps import Add, OnInfeasible, load, save, solve, update_component


def raise_gas(
    base: Annotated[NetworkRef, OfFramework("pypsa")] = NetworkRef(
        project="Demo",
        name="short-of-supply",
    ),
    gas_price: float = 45.0,
) -> None:
    load_output = load(base, id="load")
    raise_loop_output = loop_until(
        raise_loop_pass,
        start=load_output,
        max_passes=10,
        id="raise-loop",
    )
    save(raise_loop_output, as_new_version_of=base, id="save")


def raise_loop_pass(loop_input: Network) -> Finished[Network] | NextPass[Network]:
    solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")
    if solve_output.is_feasible:
        return Finished(solve_output.network)
    raise_output = update_component(
        loop_input,
        component_type="Generator",
        name="gas",
        p_nom=Add(20.0),
        id="raise",
    )
    return NextPass(raise_output)
`;

// Biome reads a `then` key as a thenable; the form names a condition's first branch so.
const THEN = "then";

export const conditionNode = (
	id: string,
	condition: WorkflowConditionNode["condition"],
	then: WorkflowNode[],
	otherwise: WorkflowNode[] = [],
): WorkflowConditionNode => ({
	kind: "condition",
	id,
	condition,
	[THEN]: then,
	otherwise,
});

export const afterLoad = (...nodes: WorkflowNode[]): WorkflowForm => ({
	...RAISE_GAS,
	steps: [RAISE_GAS.steps[0] as WorkflowNode, ...nodes],
});

export const SOLVE_STEP: WorkflowNode = {
	kind: "step",
	id: "solve",
	step: "workflow.solve",
};

export const YEARS_STEP: WorkflowNode = {
	kind: "step",
	id: "years",
	step: "workflow.list_years",
	input: { $output: "load" },
};

export const SOLVE_CHECK = conditionNode(
	"check",
	{ $output: "solve", attributes: ["is_feasible"] },
	[],
);

export const EACH_YEAR: WorkflowNode = {
	kind: "for_each",
	id: "each",
	items: { $output: "years" },
	start: { $output: "solve", attributes: ["network"] },
	body: [],
};

export const EMPTY_WORKFLOW = (name: string): WorkflowForm => ({
	name,
	variables: [],
	steps: [],
});

export function storedWorkflow(
	name: string,
	form: WorkflowForm | null,
	number = 1,
	extra: Partial<StoredWorkflow> = {},
): StoredWorkflow {
	return {
		project: "Demo",
		name,
		version: {
			version_id: `${name}-v${number}`,
			version_number: number,
			title: "",
			description: "",
			author: null,
			code_hash: "hash",
			created_at: "2026-12-01T10:00:00Z",
			parent_version_id: null,
			restored_from: null,
			copied_from: null,
		},
		version_count: number,
		code: form === RAISE_GAS ? RAISE_GAS_CODE : "",
		workflow: form,
		unreadable_reason: null,
		...extra,
	};
}

// The project's networks a workflow's network choice offers.
export const DEMO_NETWORKS: Network[] = [
	["short-of-supply", "pypsa"],
	["other", "pypsa"],
	["hub", "calliope"],
].map(([name, framework]) =>
	getGetNetworkResponseMock({ project: "Demo", name, framework }),
);

// jsdom lays every box at the page's corner, so the editor's resizable panels take a
// press there as the start of a drag on their handle and cancel it, and the handle
// takes the focus. A select opens on the press, so it is pressed away from the
// corner, and a field is focused before it is typed into.
export const pressOpen = (target: Element) =>
	userEvent.pointer({
		keys: "[MouseLeft]",
		target,
		coords: { clientX: 600, clientY: 600 },
	});

// PyPSA's Generator, cut to two inputs and one output, for a change's attributes.
export const GENERATOR_HANDLERS = [
	getListFrameworkComponentTypesMockHandler({
		items: [type("generators", "Generator", SUPPLY, 1, "always")],
	}),
	getGetFrameworkComponentTypeMockHandler({
		component_type: "Generator",
		url_token: "generators",
		display: {
			glyph: "generic",
			rank: 1,
			visibility: "always",
			section: { slug: "supply_and_demand", rank: 30 },
			parent: null,
		},
		fields: [
			field("p_nom"),
			field("marginal_cost"),
			field("p", { pairedInput: null }),
		],
		port_families: [],
		referenced_by: [],
	}),
];

export async function typeIn(target: HTMLElement, text: string) {
	target.focus();
	await userEvent.type(target, text, { skipClick: true });
}

// A step the server lists but marks as one this editor cannot add.
export const UNADDABLE_STEP: WorkflowStepDescription = {
	...extraStep("extra.opaque", "Opaque", []),
	group: "Model",
	is_editable: false,
};

export const RUN_ID = "3f9a2c71-5b1e-4c3d-9a0f-2b7e8c1d4a6f";

export const workflowRun = (
	overrides: Partial<WorkflowRun> = {},
): WorkflowRun => ({
	id: RUN_ID,
	name: "raise-gas",
	project: "Demo",
	workflow_version_id: "raise-gas-v7",
	status: "succeeded",
	note: null,
	is_cancel_requested: false,
	submitted_at: "2026-12-12T10:00:00Z",
	started_at: "2026-12-12T10:00:01Z",
	finished_at: "2026-12-12T10:00:30Z",
	...overrides,
});

// A run's graph, whose values hold the network it pinned.
export const runGraph = (
	form: WorkflowForm,
	overrides: Partial<WorkflowRunGraph> = {},
): WorkflowRunGraph => ({
	id: RUN_ID,
	name: form.name,
	project: "Demo",
	code: RAISE_GAS_CODE,
	workflow: form,
	step_descriptions: {},
	values: {
		base: {
			project: "Demo",
			name: "short-of-supply",
			version_id: "short-of-supply-v3",
		},
		gas_price: 40,
	},
	...overrides,
});

export const runPage = (...items: WorkflowRun[]) => ({
	items,
	total: items.length,
	limit: 10,
	offset: 0,
});

type NodeEntry = Pick<WorkflowRunNode, "step_key" | "status"> &
	Partial<WorkflowRunNode>;

// Each node's id and passes come from its key, and each loop pass from the keys in it.
export function runNodes(
	status: WorkflowRunStatus,
	entries: NodeEntry[],
): WorkflowRunNodes {
	const passes = new Map<string, WorkflowRunPass>();
	const nodes = entries.map((entry) => {
		const parts = entry.step_key.split("/");
		const numbers: number[] = [];
		parts.forEach((part, index) => {
			if (!/^\d+$/.test(part)) return;
			numbers.push(Number(part));
			const loop_key = parts.slice(0, index).join("/");
			passes.set(`${loop_key}/${part}`, {
				loop_key,
				passes: [...numbers],
				status: "succeeded",
				detail: null,
				item: null,
			});
		});
		return {
			step_id: parts.at(-1) ?? entry.step_key,
			passes: numbers,
			detail: null,
			...entry,
		};
	});
	return { status, nodes, passes: [...passes.values()] };
}

export const runSteps = (
	entries: (Pick<WorkflowRunStep, "step_key"> & Partial<WorkflowRunStep>)[],
): WorkflowRunStepPage => ({
	items: entries.map((entry) => ({
		status: "succeeded",
		started_at: "2026-12-12T10:00:01Z",
		finished_at: "2026-12-12T10:00:03Z",
		detail: null,
		item: null,
		reused_from_run_id: null,
		...entry,
	})),
	total: entries.length,
	limit: 200,
	offset: 0,
});

/** The passes of a top-level loop, numbered from 1, each with its status and item. */
export const runPasses = (
	loopKey: string,
	statuses: NodeStatus[],
	items?: WorkflowRunPass["item"][],
): WorkflowRunPass[] =>
	statuses.map((status, index) => ({
		loop_key: loopKey,
		passes: [index + 1],
		status,
		detail: null,
		item: items?.[index] ?? null,
	}));

const previewTable = (name: string, columnCount: number): PreviewTable => ({
	name,
	columns: [
		"snapshot",
		...Array.from(
			{ length: columnCount - 1 },
			(_, index) => `unit-${index + 1}`,
		),
	],
	rows: Array.from({ length: 10 }, (_, row) => [
		`2030-01-01T0${row}:00`,
		...Array.from(
			{ length: columnCount - 1 },
			(_, column) => (row + 1) * (column + 1) * 1250.5,
		),
	]),
	row_count: 8760,
});

export const stepPreview = (
	key: string,
	overrides: Partial<StepPreview> = {},
): StepPreview => ({
	step_key: key,
	value: null,
	is_cut: false,
	tables: [],
	...overrides,
});

export const PREVIEW_TABLES = [
	previewTable("Generator.p", 12),
	previewTable("Bus.marginal_price", 4),
	previewTable("Line.p0", 6),
];

export const SOLVE_PREVIEW = stepPreview("raise-loop/3/solve", {
	value: {
		is_feasible: false,
		objective: null,
		run_id: "8c1d04b2e1aa4c1f9e0b7d3a5c6f2e10",
	},
	tables: PREVIEW_TABLES,
});

export const ADD_GAS: WorkflowFunction = {
	name: "add-gas",
	parameters: [
		{ name: "net", type: "Network" },
		{ name: "mw", type: "float" },
	],
	steps: [
		{
			kind: "step",
			id: "add-gas-change",
			step: "workflow.change",
			keywords: {
				component_type: "Generator",
				name: "gas",
				p_nom: { $add: { $param: "mw" } },
			},
		},
	],
	result: { $output: "add-gas-change" },
};

// The form of the demo workflow top-up-gas, with `mw` given by every call.
export const TOP_UP_GAS: WorkflowForm = {
	name: "top-up-gas",
	variables: [{ name: "base", type: "NetworkRef", framework: "pypsa" }],
	functions: [ADD_GAS],
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "call",
			id: "head-start",
			function: "add-gas",
			arguments: { mw: 10 },
		},
		{
			kind: "loop_until",
			id: "top-up-loop",
			max_passes: 10,
			on_limit: "stop",
			body: [
				{
					kind: "step",
					id: "top-up-solve",
					step: "workflow.solve",
					keywords: { on_infeasible: "continue" },
				},
				{
					kind: "finished_when",
					condition: { $output: "top-up-solve", attributes: ["is_feasible"] },
					value: { $output: "top-up-solve", attributes: ["network"] },
				},
				{
					kind: "call",
					id: "top-up",
					function: "add-gas",
					input: { $loop_input: {} },
					arguments: { mw: 20 },
				},
			],
		},
	],
};

export const TOP_UP_GAS_SIGNATURES: WorkflowFunctionSignature[] = [
	{
		name: "add-gas",
		parameters: [
			{
				name: "net",
				type: NETWORK,
				is_required: true,
				is_keyword_only: false,
			},
			{
				name: "mw",
				type: { kind: "number", is_nullable: false },
				is_required: true,
				is_keyword_only: true,
			},
		],
		output: NETWORK,
	},
];

// The labels tz_ps_workflow gives a function's parameter types.
export const PARAMETER_TYPES: WorkflowVariableType[] = [
	{ name: "Network", label: "Network" },
	{ name: "str", label: "Text" },
	{ name: "int", label: "Whole number" },
	{ name: "float", label: "Number" },
	{ name: "bool", label: "True or false" },
];
