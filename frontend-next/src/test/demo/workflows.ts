import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { THEN } from "@/features/workflows/form";

export const DEMO_PROJECT = "Demo";

export const DEMO_NETWORKS = [
	"short-of-supply",
	"north-sea-2030",
	"data-centre",
	"iberia-2040",
	"with-enough-gas",
];

// As the engine is proved against in docs/examples/workflow: the test sits between the
// solve and the raise, so the pass that solves raises nothing, and its raise is skipped.
export const RAISE_GAS: WorkflowForm = {
	name: "raise-gas",
	variables: [
		{
			name: "base",
			type: "NetworkRef",
			framework: "pypsa",
			default: { project: DEMO_PROJECT, name: "short-of-supply" },
		},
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

export const YEARLY_BUILD: WorkflowForm = {
	name: "yearly-build",
	variables: [
		{
			name: "base",
			type: "NetworkRef",
			framework: "pypsa",
			default: { project: DEMO_PROJECT, name: "iberia-2040" },
		},
		{ name: "gas_cap_mw", type: "float" },
	],
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "step",
			id: "list-years",
			step: "workflow.list_years",
		},
		{
			kind: "for_each",
			id: "years",
			// The first pass reads the network, not the list of years before it.
			start: { $output: "load" },
			items: { $output: "list-years" },
			body: [
				{
					kind: "step",
					id: "slice",
					step: "workflow.slice_year",
					keywords: { year: { $loop_item: {} } },
				},
				{
					kind: "step",
					id: "cap-gas",
					step: "workflow.add_constraint",
					keywords: {
						name: "gas-cap",
						expression: 'sum(Generator[carrier="gas"].p) <= 1800',
					},
				},
				{
					kind: "step",
					id: "solve",
					step: "workflow.solve",
					keywords: { on_infeasible: "continue" },
				},
				{
					kind: "condition",
					id: "if-feasible",
					condition: { $output: "solve", attributes: ["is_feasible"] },
					[THEN]: [
						{
							kind: "step",
							id: "carry",
							step: "workflow.add_built_assets",
							input: { $loop_input: {} },
							keywords: {
								solved: { $output: "solve", attributes: ["network"] },
								year: { $loop_item: {} },
							},
						},
					],
					otherwise: [
						{
							kind: "step",
							id: "relax",
							step: "workflow.change",
							input: { $loop_input: {} },
							keywords: {
								component_type: "Generator",
								name: "gas",
								p_nom: { $scale: 1.2 },
							},
						},
					],
				},
			],
		},
		{
			kind: "step",
			id: "total",
			step: "workflow.calculate",
			keywords: {
				expression:
					'sum(Generator[carrier="wind"].p_nom_opt) / sum(Generator.p_nom_opt)',
			},
		},
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			input: { $output: "years" },
			keywords: { as_new_version_of: { $var: "base" } },
		},
	],
};

// A workflow that calls one function twice: once to give the gas a head start, and
// again inside the loop, each pass.
export const TOP_UP_GAS = {
	name: "top-up-gas",
	variables: RAISE_GAS.variables,
	functions: [
		{
			id: "add-gas",
			name: "add-gas",
			parameters: [
				{ name: "net", type: "Network" },
				{ name: "mw", type: "float", default: 10 },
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
		},
	],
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
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_version_of: { $var: "base" } },
		},
	],
} as unknown as WorkflowForm;

export const DEMO_WORKFLOWS: {
	form: WorkflowForm;
	title: string;
	description: string;
}[] = [
	{
		form: RAISE_GAS,
		title: "Raise gas until feasible",
		description:
			"Adds 20 MW of gas a pass until the network solves, then saves it.",
	},
	{
		form: YEARLY_BUILD,
		title: "Build year by year",
		description:
			"Solves each year in turn and carries what it built into the next.",
	},
	{
		form: TOP_UP_GAS,
		title: "Top up gas with a function",
		description:
			"Calls one function twice: for a head start, then in each pass of the loop.",
	},
];
