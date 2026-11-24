import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";

const type = (
	kind: WorkflowStepValueType["kind"],
	extra: Partial<WorkflowStepValueType> = {},
): WorkflowStepValueType => ({ kind, is_optional: false, ...extra });

const parameter = (
	name: string,
	held: WorkflowStepValueType,
	extra: Partial<WorkflowStepParameter> = {},
): WorkflowStepParameter => ({
	name,
	type: held,
	is_required: true,
	is_keyword_only: false,
	...extra,
});

const NETWORK = type("network");
const CHANGE = type("bound_change");

const SOLVE_RESULT = type("model", {
	fields: [
		{ name: "is_feasible", type: type("boolean") },
		{ name: "detail", type: type("string", { is_optional: true }) },
		{ name: "objective", type: type("number", { is_optional: true }) },
		{ name: "run_id", type: type("string") },
		{ name: "network", type: NETWORK },
	],
});

const step = (
	name: string,
	label: string,
	group: string,
	description: string,
	parameters: WorkflowStepParameter[],
	output: WorkflowStepValueType,
): WorkflowStepDescription => ({
	name,
	version: 1,
	label,
	group,
	description,
	package: "tz-ps-workflow",
	is_editable: true,
	parameters,
	output,
});

/** Every built-in step, as `GET /workflow-steps` describes it. */
export const DEMO_STEPS: WorkflowStepDescription[] = [
	step(
		"workflow.load",
		"Load",
		"Storage",
		"Reads one saved version of a network from its project.",
		[parameter("version", type("network_ref"))],
		NETWORK,
	),
	step(
		"workflow.save",
		"Save",
		"Storage",
		"Saves the network as a new version of a network, or as a new network.",
		[
			parameter("net", NETWORK),
			parameter(
				"as_new_version_of",
				type("network_ref", { is_optional: true }),
				{
					is_required: false,
					is_keyword_only: true,
					default: null,
				},
			),
			parameter("as_new_network", type("network_ref", { is_optional: true }), {
				is_required: false,
				is_keyword_only: true,
				default: null,
			}),
			parameter("title", type("string"), {
				is_required: false,
				is_keyword_only: true,
				default: "workflow save",
			}),
		],
		type("network_ref"),
	),
	step(
		"workflow.check",
		"Check",
		"Model",
		"Stops the run when the network has no component of the given type and name.",
		[
			parameter("net", NETWORK),
			parameter(
				"has_component",
				type("model", {
					fields: [
						{ name: "component_type", type: type("string") },
						{ name: "name", type: type("string") },
					],
				}),
			),
		],
		NETWORK,
	),
	step(
		"workflow.change",
		"Change",
		"Model",
		"Sets, adds to or multiplies one or more values of one component, but not a time series.",
		[
			parameter("net", NETWORK),
			parameter("component_type", type("string")),
			parameter("name", type("string")),
			parameter("attributes", type("attribute_changes"), {
				is_required: false,
			}),
		],
		NETWORK,
	),
	step(
		"workflow.add_constraint",
		"Add constraint",
		"Model",
		"Adds a custom constraint to the network.",
		[
			parameter("net", NETWORK),
			parameter("name", type("string")),
			parameter("expression", type("expression")),
			parameter("description", type("string"), {
				is_required: false,
				default: "",
			}),
		],
		NETWORK,
	),
	step(
		"workflow.update_constraint",
		"Change constraint",
		"Model",
		"Sets, adds to or multiplies the number alone on one side of a custom constraint.",
		[
			parameter("net", NETWORK),
			parameter("name", type("string")),
			parameter("bound", CHANGE),
		],
		NETWORK,
	),
	step(
		"workflow.remove_constraint",
		"Remove constraint",
		"Model",
		"Removes a custom constraint from the network.",
		[parameter("net", NETWORK), parameter("name", type("string"))],
		NETWORK,
	),
	step(
		"workflow.list_years",
		"List years",
		"Model",
		"Gives each calendar year of the network's time axis, in the order of the axis.",
		[parameter("net", NETWORK)],
		type("tuple", { items: [type("integer")] }),
	),
	step(
		"workflow.slice_year",
		"Slice year",
		"Model",
		"Gives a new network that holds only the timesteps of one calendar year, and no fixed asset whose life does not include that year.",
		[parameter("net", NETWORK), parameter("year", type("integer"))],
		NETWORK,
	),
	step(
		"workflow.add_built_assets",
		"Add built assets",
		"Model",
		"Adds to the network a fixed copy of each asset that the solve of one year built, named for the year, with the capacity that it built and that year as its build year.",
		[
			parameter("net", NETWORK),
			parameter("solved", NETWORK),
			parameter("year", type("integer")),
		],
		NETWORK,
	),
	step(
		"workflow.solve",
		"Solve",
		"Model",
		"Solves the network and gives the solved network and its objective. A failed solve stops the run, except an infeasible solve when on_infeasible is CONTINUE.",
		[
			parameter("net", NETWORK),
			parameter(
				"on_infeasible",
				type("enum", { allowed_values: ["fail", "continue"] }),
				{ is_required: false, default: "fail" },
			),
			parameter("params", type("mapping", { is_optional: true }), {
				is_required: false,
				default: null,
			}),
		],
		SOLVE_RESULT,
	),
	step(
		"workflow.calculate",
		"Calculate",
		"Calculate",
		"Works out one number from an expression over a solved network.",
		[parameter("net", NETWORK), parameter("expression", type("expression"))],
		type("number"),
	),
];
