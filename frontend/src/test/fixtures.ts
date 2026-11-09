import type { Capabilities } from "#/sdk/generated/model/capabilities";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentPage } from "#/sdk/generated/model/componentPage";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { ComponentTypeSummary } from "#/sdk/generated/model/componentTypeSummary";
import type { ComponentTypeSummaryPage } from "#/sdk/generated/model/componentTypeSummaryPage";
import type { ConstraintVocabulary } from "#/sdk/generated/model/constraintVocabulary";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import type { Framework } from "#/sdk/generated/model/framework";
import type { FrameworkPage } from "#/sdk/generated/model/frameworkPage";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkImport } from "#/sdk/generated/model/networkImport";
import type { NetworkPage } from "#/sdk/generated/model/networkPage";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { PortFamily } from "#/sdk/generated/model/portFamily";
import type { Project } from "#/sdk/generated/model/project";
import type { ProjectPage } from "#/sdk/generated/model/projectPage";
import type { Run } from "#/sdk/generated/model/run";
import type { RunPage } from "#/sdk/generated/model/runPage";
import type { SolveOption } from "#/sdk/generated/model/solveOption";
import type { SolveOptionPage } from "#/sdk/generated/model/solveOptionPage";
import type { Workflow } from "#/sdk/generated/model/workflow";
import type { WorkflowPage } from "#/sdk/generated/model/workflowPage";
import type { WorkflowRun } from "#/sdk/generated/model/workflowRun";
import type { WorkflowRunGraph } from "#/sdk/generated/model/workflowRunGraph";
import type { WorkflowRunNode } from "#/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "#/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPage } from "#/sdk/generated/model/workflowRunPage";
import type { WorkflowRunPass } from "#/sdk/generated/model/workflowRunPass";
import type { WorkflowRunStep } from "#/sdk/generated/model/workflowRunStep";
import type { WorkflowRunStepPage } from "#/sdk/generated/model/workflowRunStepPage";

export function project(
	name: string,
	overrides: Partial<Project> = {},
): Project {
	return {
		name,
		description: "",
		created_at: "2026-08-11T09:00:00Z",
		updated_at: "2026-09-26T09:00:00Z",
		...overrides,
	};
}

export function projectPage(
	items: Project[],
	{
		total = items.length,
		offset = 0,
	}: { total?: number; offset?: number } = {},
): ProjectPage {
	return { items, total, limit: 200, offset };
}

export function network(
	projectName: string,
	name: string,
	overrides: Partial<Network> = {},
): Network {
	return {
		project: projectName,
		name,
		framework: "PyPSA",
		created_at: "2026-08-11T09:00:00Z",
		version_id: `${name}-v1`,
		status: "not_run",
		metadata: {},
		...overrides,
	};
}

export function networkPage(items: Network[]): NetworkPage {
	return { items };
}

export function framework(
	name: string,
	overrides: Partial<Framework> = {},
): Framework {
	return {
		name,
		version: "1.3.0",
		revision: `sha256:${name.toLowerCase()}`,
		component_type_count: 15,
		supports_constraints: true,
		...overrides,
	};
}

export function frameworkPage(items: Framework[]): FrameworkPage {
	return { items };
}

export function componentTypeSummary(
	componentType: string,
	urlToken: string,
	overrides: Partial<ComponentTypeSummary> = {},
): ComponentTypeSummary {
	return {
		component_type: componentType,
		url_token: urlToken,
		description: "",
		field_count: 0,
		...overrides,
	};
}

export function componentTypeSummaryPage(
	items: ComponentTypeSummary[],
): ComponentTypeSummaryPage {
	return { items };
}

export function field(
	name: string,
	overrides: Partial<FieldDescription> = {},
): FieldDescription {
	return {
		name,
		display_name: name,
		description: "",
		value_type: "float",
		unit: null,
		default: null,
		required: null,
		series_support: "none",
		is_output: false,
		kind: overrides.is_output === true ? "result" : "input",
		curve: null,
		references: null,
		default_rank: null,
		...overrides,
	};
}

export function fieldReference(
	componentType: string,
	overrides: Partial<FieldReference> = {},
): FieldReference {
	return {
		kind: "component",
		component_types: [componentType],
		type_from_field: null,
		component_type: null,
		strength: "required",
		also_catalogue: false,
		...overrides,
	};
}

// A PyPSA family by default: members are the name and a port number of 2 or more.
export function portFamily(
	name: string,
	base: string,
	overrides: Partial<PortFamily> = {},
): PortFamily {
	const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return {
		name,
		base,
		input: true,
		pattern: `^${literal}(?:[2-9]|[1-9]\\d+)(?![\\s\\S])`,
		members: `${name}2, ${name}3, …`,
		references: null,
		...overrides,
	};
}

export function componentTypeDescription(
	componentType: string,
	urlToken: string,
	overrides: Partial<ComponentTypeDescription> = {},
): ComponentTypeDescription {
	return {
		component_type: componentType,
		url_token: urlToken,
		description: "",
		fields: [],
		port_families: [],
		referenced_by: [],
		...overrides,
	};
}

export function version(
	versionNumber: number,
	title: string,
	overrides: Partial<NetworkVersion> = {},
): NetworkVersion {
	return {
		version_id: `v-${versionNumber}`,
		version_number: versionNumber,
		title,
		created_at: "2026-08-11T09:00:00Z",
		...overrides,
	};
}

export function component(
	componentType: string,
	name: string,
	attributes: Record<string, unknown> = {},
): ComponentBody {
	return { component_type: componentType, name, ...attributes };
}

export function componentPage(
	items: ComponentBody[],
	{
		total = items.length,
		offset = 0,
		versionId = "v-1",
	}: { total?: number; offset?: number; versionId?: string } = {},
): ComponentPage {
	return { version_id: versionId, items, total, limit: null, offset };
}

export function run(id: string, overrides: Partial<Run> = {}): Run {
	return {
		id,
		status: "queued",
		submitted_at: "2026-10-07T09:00:00Z",
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		objective: null,
		solve_seconds: null,
		network: null,
		output_version_id: null,
		solve_params: {},
		...overrides,
	};
}

export function runPage(
	items: Run[],
	{ total = items.length }: { total?: number } = {},
): RunPage {
	return { items, total, limit: 50, offset: 0 };
}

export function workflowRun(
	id: string,
	overrides: Partial<WorkflowRun> = {},
): WorkflowRun {
	return {
		id,
		name: "raise-gas",
		project: "Demo",
		status: "running",
		note: null,
		submitted_at: "2026-11-20T09:00:00Z",
		started_at: "2026-11-20T09:00:01Z",
		finished_at: null,
		...overrides,
	};
}

export function workflowRunPage(
	items: WorkflowRun[],
	{
		total = items.length,
		offset = 0,
	}: { total?: number; offset?: number } = {},
): WorkflowRunPage {
	return { items, total, limit: 10, offset };
}

// The workflow of milestone 1, as the design's sample of GET /workflow-runs/{id}/graph.
export function workflowRunGraph(
	id: string,
	overrides: Partial<WorkflowRunGraph> = {},
): WorkflowRunGraph {
	return {
		id,
		name: "raise-gas",
		project: "Demo",
		code: "# raise_gas.py, generated by tz_ps_workflow\nfrom tz_ps_composer import Network\n",
		workflow: {
			name: "raise-gas",
			variables: [
				{ name: "base", type: "NetworkRef" },
				{ name: "step_mw", type: "float", default: 20.0 },
				{ name: "max_passes", type: "int", default: 10 },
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
					id: "check-gas",
					step: "workflow.check",
					keywords: {
						has_component: { component_type: "Generator", name: "gas" },
					},
				},
				{
					kind: "loop_until",
					id: "raise-loop",
					max_passes: { $var: "max_passes" },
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
								p_nom: { $add: { $var: "step_mw" } },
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
		},
		step_descriptions: {
			"workflow.load": {
				version: 1,
				label: "Load",
				group: "Storage",
				description: "Reads a network at a version.",
			},
			"workflow.check": {
				version: 1,
				label: "Check",
				group: "Model",
				description: "Stops the run when the network fails a test.",
			},
			"workflow.solve": {
				version: 1,
				label: "Solve",
				group: "Model",
				description: "Solves the network.",
			},
			"workflow.change": {
				version: 1,
				label: "Change",
				group: "Model",
				description: "Changes one value of one component.",
			},
			"workflow.save": {
				version: 1,
				label: "Save",
				group: "Storage",
				description: "Saves the network as a new version.",
			},
		},
		values: {
			base: { project: "Demo", name: "short-of-supply", version_id: "9a3f11" },
			step_mw: 20.0,
			max_passes: 10,
		},
		...overrides,
	};
}

export function workflowRunStep(
	stepKey: string,
	overrides: Partial<WorkflowRunStep> = {},
): WorkflowRunStep {
	return {
		step_key: stepKey,
		status: "succeeded",
		started_at: "2026-11-20T09:00:02Z",
		finished_at: "2026-11-20T09:00:03Z",
		detail: null,
		...overrides,
	};
}

export function workflowRunStepPage(
	items: WorkflowRunStep[],
	{ total = items.length }: { total?: number } = {},
): WorkflowRunStepPage {
	return { items, total, limit: 200, offset: 0 };
}

export function workflowRunNode(
	stepId: string,
	overrides: Partial<WorkflowRunNode> = {},
): WorkflowRunNode {
	return {
		step_key: stepId,
		step_id: stepId,
		passes: [],
		status: "succeeded",
		detail: null,
		...overrides,
	};
}

export function workflowRunPass(
	loopKey: string,
	passes: number[],
	overrides: Partial<WorkflowRunPass> = {},
): WorkflowRunPass {
	return {
		loop_key: loopKey,
		passes,
		status: "succeeded",
		detail: null,
		...overrides,
	};
}

export const INFEASIBLE_REASON = "the load exceeds the supply";

// The design's sample of GET /workflow-runs/{id}/nodes for the workflow of milestone 1:
// pass 1 of the loop was infeasible, and pass 2 runs.
export function workflowRunNodes(
	overrides: Partial<WorkflowRunNodes> = {},
): WorkflowRunNodes {
	return {
		status: "running",
		nodes: [
			workflowRunNode("load"),
			workflowRunNode("check-gas"),
			workflowRunNode("raise-loop", { status: "running" }),
			workflowRunNode("solve", {
				step_key: "raise-loop/1/solve",
				passes: [1],
				status: "infeasible",
				detail: INFEASIBLE_REASON,
			}),
			workflowRunNode("raise", { step_key: "raise-loop/1/raise", passes: [1] }),
			workflowRunNode("solve", {
				step_key: "raise-loop/2/solve",
				passes: [2],
				status: "running",
			}),
			workflowRunNode("raise", {
				step_key: "raise-loop/2/raise",
				passes: [2],
				status: "not_started",
			}),
			workflowRunNode("save", { status: "not_started" }),
		],
		passes: [
			workflowRunPass("raise-loop", [1], {
				status: "infeasible",
				detail: INFEASIBLE_REASON,
			}),
			workflowRunPass("raise-loop", [2], { status: "running" }),
		],
		...overrides,
	};
}

export function workflow(name: string, latestRunId: string): Workflow {
	return { name, latest_run: workflowRun(latestRunId, { name }) };
}

export function workflowPage(items: Workflow[]): WorkflowPage {
	return { items };
}

export function networkImport(
	id: string,
	overrides: Partial<NetworkImport> = {},
): NetworkImport {
	return {
		id,
		status: "queued",
		project: "Sandbox",
		name: "example_3",
		framework: "PyPSA",
		file_name: "example_3.nc",
		submitted_at: "2026-10-09T09:00:00Z",
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		load_failure_reason: null,
		network: null,
		warnings: [],
		...overrides,
	};
}

export function solveOption(
	name: string,
	valueType: SolveOption["value_type"],
	overrides: Partial<SolveOption> = {},
): SolveOption {
	return {
		name,
		value_type: valueType,
		default: null,
		description: `What ${name} does.`,
		allowed_values: null,
		minimum: null,
		applies_when: [],
		...overrides,
	};
}

// Part of PyPSA's constraint vocabulary as the API publishes it: each type's variables,
// then its inputs that may vary over time.
export function pypsaConstraintVocabulary(): ConstraintVocabulary {
	const one = ["name", "carrier", "bus"];
	const two = [...one, "bus0", "bus1"];
	return {
		quantities: [
			{ name: "Generator.p_nom", kind: "variable", filter_keys: one },
			{ name: "Generator.p", kind: "variable", filter_keys: one },
			{ name: "Generator.p_max_pu", kind: "input", filter_keys: one },
			{ name: "Line.s_nom", kind: "variable", filter_keys: two },
			{ name: "Link.p_nom", kind: "variable", filter_keys: two },
			{ name: "Link.p0", kind: "variable", filter_keys: two },
			{ name: "Link.p1", kind: "variable", filter_keys: two },
			{ name: "Link.efficiency", kind: "input", filter_keys: two },
			{ name: "Load.p_set", kind: "input", filter_keys: one },
			{ name: "Process.p_nom", kind: "variable", filter_keys: two },
			{ name: "StorageUnit.p_nom", kind: "variable", filter_keys: one },
			{ name: "StorageUnit.p_dispatch", kind: "variable", filter_keys: one },
			{ name: "Store.e_nom", kind: "variable", filter_keys: one },
			{ name: "Store.e", kind: "variable", filter_keys: one },
			{
				name: "Transformer.s_nom",
				kind: "variable",
				filter_keys: ["name", "bus", "bus0", "bus1"],
			},
		],
		filter_keys: two,
	};
}

const WITH_HIGHS = [{ option: "solver", values: ["highs"] }];

// PyPSA's options as the API publishes them on a machine with HiGHS alone.
export function pypsaSolveOptions(
	solvers: string[] = ["highs"],
): SolveOptionPage {
	return {
		items: [
			solveOption("solver", "string", {
				default: "highs",
				description: "The solver linopy hands the model to.",
				allowed_values: solvers,
			}),
			solveOption("method", "string", {
				description: "The HiGHS method. Left unchosen, HiGHS chooses.",
				allowed_values: ["simplex", "ipm", "hipo", "pdlp"],
				applies_when: WITH_HIGHS,
			}),
			solveOption("threads", "integer", {
				description: "How many threads HiGHS may use.",
				minimum: 1,
				applies_when: WITH_HIGHS,
			}),
			solveOption("crossover", "boolean", {
				description: "Whether HiGHS runs crossover.",
				applies_when: WITH_HIGHS,
			}),
			solveOption("time_limit", "number", {
				description: "The most seconds HiGHS may run before it stops.",
				minimum: 0,
				applies_when: WITH_HIGHS,
			}),
			solveOption("mip_gap", "number", {
				description: "The relative MIP gap at which HiGHS stops.",
				minimum: 0,
				applies_when: WITH_HIGHS,
			}),
			solveOption("solver_options", "mapping", {
				description: "Further HiGHS options, passed on as given.",
				allowed_keys: ["presolve", "random_seed"],
				applies_when: WITH_HIGHS,
			}),
			solveOption("include_objective_constant", "boolean", {
				default: false,
				description: "Whether the objective includes the constant term.",
			}),
			solveOption("linearized_unit_commitment", "boolean", {
				default: false,
				description: "Whether unit commitment is relaxed.",
			}),
			solveOption("transmission_losses", "integer", {
				default: 0,
				minimum: 0,
				description: "How many tangents approximate the losses.",
			}),
			solveOption("assign_all_duals", "boolean", {
				default: false,
				description: "Whether every constraint's dual is kept.",
			}),
			solveOption("compute_infeasibilities", "boolean", {
				default: false,
				description: "Whether an infeasible model's IIS is computed.",
			}),
		],
	};
}

// The server's three answers, worded as it words them.
const NETWORK_HISTORY = {
	kept: {
		is_available: true,
		reason: "configured",
		detail: "This storage keeps every version of each network.",
	},
	"one version": {
		is_available: false,
		reason: "configured",
		detail: "This storage keeps only the current version of each network.",
	},
	"git missing": {
		is_available: false,
		reason: "git-not-installed",
		detail:
			"git is not on the path. Install git, or set storage.warehouse_kind.",
	},
} as const satisfies Record<string, Capabilities["network_history"]>;

export function capabilities(
	history: keyof typeof NETWORK_HISTORY = "kept",
): Capabilities {
	return {
		network_history: { ...NETWORK_HISTORY[history] },
		run_measures: {
			is_available: true,
			reason: "configured",
			detail: "This storage keeps the measures each run computes.",
		},
	};
}
