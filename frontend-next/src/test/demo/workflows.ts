import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { THEN } from "@/features/workflows/form";

export const DEMO_PROJECT = "Demo";

export const DEMO_NETWORKS = [
	"north-sea-2030",
	"data-centre",
	"iberia-2040",
	"with-enough-gas",
];

export const RAISE_GAS: WorkflowForm = {
	name: "raise-gas",
	variables: [
		{
			name: "base",
			type: "NetworkRef",
			framework: "pypsa",
			default: { project: DEMO_PROJECT, name: "north-sea-2030" },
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
			max_passes: 8,
			on_limit: "stop",
			body: [
				{
					kind: "step",
					id: "raise",
					step: "workflow.change",
					keywords: {
						component_type: "Generator",
						name: "gas",
						p_nom: { $add: 100 },
					},
				},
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
			],
		},
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: {
				as_new_network: { project: DEMO_PROJECT, name: "with-enough-gas" },
			},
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
			kind: "for_each",
			id: "years",
			items: [2030, 2035, 2040],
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
						expression: 'sum(Generator[carrier="gas"].p_nom) <= 1800',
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
			keywords: { expression: "sum(Generator.p_nom_opt)" },
		},
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_version_of: { $var: "base" } },
		},
	],
};

export const DEMO_WORKFLOWS: {
	form: WorkflowForm;
	title: string;
	description: string;
}[] = [
	{
		form: RAISE_GAS,
		title: "Raise gas until feasible",
		description:
			"Adds 100 MW of gas a pass until the network solves, then saves it.",
	},
	{
		form: YEARLY_BUILD,
		title: "Build year by year",
		description:
			"Solves each year in turn and carries what it built into the next.",
	},
];
