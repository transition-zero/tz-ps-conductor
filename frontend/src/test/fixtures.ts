import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model/capabilities";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentOutputs } from "@tz-ps-conductor/sdk/generated/model/componentOutputs";
import type { ComponentPage } from "@tz-ps-conductor/sdk/generated/model/componentPage";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model/componentTypeSummary";
import type { ComponentTypeSummaryPage } from "@tz-ps-conductor/sdk/generated/model/componentTypeSummaryPage";
import type { ConstraintVocabulary } from "@tz-ps-conductor/sdk/generated/model/constraintVocabulary";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { FieldReference } from "@tz-ps-conductor/sdk/generated/model/fieldReference";
import type { Framework } from "@tz-ps-conductor/sdk/generated/model/framework";
import type { FrameworkMeasures } from "@tz-ps-conductor/sdk/generated/model/frameworkMeasures";
import type { FrameworkPage } from "@tz-ps-conductor/sdk/generated/model/frameworkPage";
import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import type { MeasureDescription } from "@tz-ps-conductor/sdk/generated/model/measureDescription";
import type { MethodPrecondition } from "@tz-ps-conductor/sdk/generated/model/methodPrecondition";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkExport } from "@tz-ps-conductor/sdk/generated/model/networkExport";
import type { NetworkFileFormat } from "@tz-ps-conductor/sdk/generated/model/networkFileFormat";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import type { NetworkMethodPage } from "@tz-ps-conductor/sdk/generated/model/networkMethodPage";
import type { NetworkPage } from "@tz-ps-conductor/sdk/generated/model/networkPage";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import type { PortFamily } from "@tz-ps-conductor/sdk/generated/model/portFamily";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import type { ProjectPage } from "@tz-ps-conductor/sdk/generated/model/projectPage";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunMethod } from "@tz-ps-conductor/sdk/generated/model/runMethod";
import type { RunMethodPage } from "@tz-ps-conductor/sdk/generated/model/runMethodPage";
import type { RunPage } from "@tz-ps-conductor/sdk/generated/model/runPage";
import type { SolveOption } from "@tz-ps-conductor/sdk/generated/model/solveOption";
import type { SolveOptionPage } from "@tz-ps-conductor/sdk/generated/model/solveOptionPage";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import type { WorkflowPage } from "@tz-ps-conductor/sdk/generated/model/workflowPage";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunGraph } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraph";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunPage";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import type { WorkflowRunStepPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunStepPage";

export function project(
	name: string,
	overrides: Partial<Project> = {},
): Project {
	return {
		name,
		description: "",
		created_at: "2026-08-11T09:00:00Z",
		updated_at: "2026-09-26T09:00:00Z",
		network_count: 0,
		last_updated_at: "2026-09-26T09:00:00Z",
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
		updated_at: "2026-08-11T09:00:00Z",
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
		display: {
			glyph: "generic",
			rank: 0,
			visibility: "always",
			section: { slug: "other", rank: 0 },
			parent: null,
		},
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
		group: null,
		paired_input: null,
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
		display: {
			glyph: "generic",
			rank: 0,
			visibility: "always",
			section: { slug: "other", rank: 0 },
			parent: null,
		},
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
		outputs,
	}: {
		total?: number;
		offset?: number;
		versionId?: string;
		outputs?: ComponentOutputs;
	} = {},
): ComponentPage {
	return {
		version_id: versionId,
		items,
		total,
		limit: null,
		offset,
		...(outputs === undefined ? {} : { outputs }),
	};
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
		method: "optimize",
		solve_params: {},
		warnings: [],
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
		code: "# raise_gas.py, generated by tz_ps_workflow\nfrom tz_ps_conductor import Network\n",
		workflow: {
			name: "raise-gas",
			variables: [
				{ name: "base", type: "NetworkRef", framework: "pypsa" },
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
		format: "pypsa-netcdf",
		file_name: "example_3.nc",
		submitted_at: "2026-10-09T09:00:00Z",
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		load_failure_reason: null,
		network: null,
		problems: [],
		warnings: [],
		dropped_warnings: 0,
		...overrides,
	};
}

export function networkExport(
	id: string,
	overrides: Partial<NetworkExport> = {},
): NetworkExport {
	return {
		id,
		status: "queued",
		project: "Iberia 2035",
		name: "iberia-base",
		version_id: "iberia-base-v1",
		framework: "PyPSA",
		format: "pypsa-netcdf",
		file_name: "iberia-base.nc",
		has_file: false,
		submitted_at: "2026-11-12T09:00:00Z",
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		problems: [],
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
		group: { slug: "pypsa", label: "PyPSA" },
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
		measure_keys: two.filter((key) => key !== "name"),
	};
}

export function measureDescription(
	name: string,
	unit: string,
	dimensions: MeasureDescription["dimensions"],
	description: string,
	componentTypes: string[] | null = null,
): MeasureDescription {
	return {
		name,
		arguments: dimensions.length === 0 ? [] : ["components?"],
		description,
		unit,
		dimensions,
		component_types: componentTypes,
	};
}

export function pypsaMeasures(): FrameworkMeasures {
	const each = ["components"] as MeasureDescription["dimensions"];
	const overTime = ["components", "time"] as MeasureDescription["dimensions"];
	return {
		measures: [
			measureDescription(
				"optimal_capacity",
				"MW",
				each,
				"The capacity the solve chose for each component.",
			),
			measureDescription(
				"installed_capacity",
				"MW",
				each,
				"The capacity each component had before the solve.",
			),
			measureDescription(
				"optimal_energy_capacity",
				"MWh",
				each,
				"The energy capacity the solve chose for each store and storage unit.",
				["StorageUnit", "Store"],
			),
			measureDescription(
				"installed_energy_capacity",
				"MWh",
				each,
				"The energy capacity each store and storage unit had before the solve.",
				["StorageUnit", "Store"],
			),
			measureDescription(
				"supply",
				"MWh",
				overTime,
				"The energy each component put into the system in each timestep.",
			),
			measureDescription(
				"withdrawal",
				"MWh",
				overTime,
				"The energy each component took out of the system in each timestep.",
			),
			measureDescription(
				"capex",
				"currency",
				each,
				"The capital cost of each component's capacity.",
			),
			measureDescription(
				"opex",
				"currency",
				overTime,
				"The operating cost of each component in each timestep.",
			),
			measureDescription(
				"start_up_opex",
				"currency",
				overTime,
				"The start-up cost each component paid in each timestep, which opex includes.",
			),
			measureDescription(
				"shut_down_opex",
				"currency",
				overTime,
				"The shut-down cost each component paid in each timestep, which opex includes.",
			),
			measureDescription(
				"revenue",
				"currency",
				overTime,
				"What each component earned at the market price in each timestep.",
			),
			measureDescription(
				"congestion_rent",
				"currency",
				overTime,
				"What each line earned from the price difference between its buses, in each timestep.",
				["Line"],
			),
			measureDescription(
				"load_weighted_price",
				"currency/MWh",
				each,
				"Each bus's price over the horizon, weighted at each timestep by the objective weighting and by all that the bus withdraws.",
				["Bus"],
			),
		],
		built_ins: [
			measureDescription(
				"capacity_factor",
				"p.u.",
				each,
				"The supply over the horizon as a share of what the optimal capacity could supply.",
			),
			measureDescription(
				"curtailment",
				"MWh",
				overTime,
				"The energy each component could have supplied but did not, in each timestep.",
			),
			measureDescription(
				"market_value",
				"currency/MWh",
				each,
				"The average price each component's supply earned, which is revenue over supply.",
			),
			measureDescription(
				"total_timestep_weight",
				"unitless",
				[],
				"The sum of the snapshot weighting that counts energy: generators for PyPSA, or 1 at each timestep for a framework that names none.",
			),
			measureDescription(
				"objective",
				"currency",
				[],
				"The objective value of the solve.",
			),
		],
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
				description:
					"HiGHS comes with Conductor. Another solver is offered only when it is installed and licensed.",
				allowed_values: solvers,
			}),
			solveOption("algorithm", "string", {
				description: "The HiGHS algorithm. Left unchosen, HiGHS chooses.",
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
				default: true,
				description: "Whether every constraint's dual is kept.",
			}),
			solveOption("compute_infeasibilities", "boolean", {
				default: false,
				description: "Whether an infeasible model's IIS is computed.",
			}),
		],
	};
}

export function runMethod(
	name: string,
	label: string,
	overrides: Partial<RunMethod> = {},
): RunMethod {
	return {
		name,
		label,
		description: `What ${label} does.`,
		preconditions: [],
		writes: "results",
		has_objective: true,
		options: [],
		...overrides,
	};
}

// PyPSA's methods as the API publishes them on a machine with HiGHS alone.
export function pypsaMethods(solvers: string[] = ["highs"]): RunMethodPage {
	const fix = {
		preconditions: ["has_results" as const],
		writes: "inputs" as const,
		has_objective: false,
	};
	return {
		items: [
			runMethod("optimize", "Optimize", {
				description:
					"Finds the dispatch, and the capacities marked extendable, that meet demand at the least total cost.",
				options: pypsaSolveOptions(solvers).items,
			}),
			runMethod("pf", "Power flow", {
				description:
					"Finds the voltages and the flows that the set-points give, by a full AC power flow at each timestep.",
				has_objective: false,
				options: [
					solveOption("x_tol", "number", {
						label: "Tolerance",
						default: 1e-6,
						minimum: 0,
						description:
							"The largest power mismatch, in per unit, at which a timestep counts as converged.",
					}),
					solveOption("use_seed", "boolean", {
						default: false,
						description:
							"Whether each timestep starts from the voltages the version holds.",
					}),
					solveOption("distribute_slack", "boolean", {
						default: false,
						description: "Whether the slack is shared among the generators.",
					}),
					solveOption("slack_weights", "string", {
						default: "p_set",
						allowed_values: ["p_set", "p_nom"],
						description: "How the slack is shared.",
						applies_when: [{ option: "distribute_slack", values: [true] }],
					}),
				],
			}),
			runMethod("fix_optimal_capacities", "Fix optimal capacities", {
				...fix,
				description:
					"Each extendable capacity takes the optimum that run found, and stops being extendable.",
			}),
			runMethod("fix_optimal_dispatch", "Fix optimal dispatch", {
				...fix,
				description: "Each set-point takes the dispatch that run found.",
			}),
		],
	};
}

const UNMET: Record<MethodPrecondition, string> = {
	has_results:
		"This version holds no results. Run a method that writes results first.",
	fixed_capacities:
		"This version leaves some capacities free. Fix its capacities first.",
	no_cyclic_storage:
		"This version holds cyclic storage. Turn cyclic storage off first.",
};

// Every method of `methods` available on `version_id`, but those `refused` names.
export function networkMethods(
	refused: Record<string, MethodPrecondition> = {},
	methods: RunMethodPage = pypsaMethods(),
	version_id = "v-8",
): NetworkMethodPage {
	return {
		version_id,
		items: methods.items.map(({ name }) => {
			const reason = refused[name];
			return reason === undefined
				? { name, is_available: true, reason: null, detail: "" }
				: { name, is_available: false, reason, detail: UNMET[reason] };
		}),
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
	{ mcp = false }: { mcp?: boolean } = {},
): Capabilities {
	return {
		network_history: { ...NETWORK_HISTORY[history] },
		run_measures: {
			is_available: true,
			reason: "configured",
			detail: "This storage keeps the measures each run computes.",
		},
		network_files: networkFiles([
			fileFormat("pypsa-netcdf", { can_export: true }),
		]),
		mcp_server: mcp
			? {
					is_available: true,
					reason: "configured",
					detail: "This server serves MCP at /api/mcp.",
				}
			: {
					is_available: false,
					reason: "configured",
					detail:
						"This server does not serve MCP. Set mcp.enabled to true and serve on a loopback host.",
				},
	};
}

export function fileFormat(
	format: string,
	overrides: Partial<NetworkFileFormat> = {},
): NetworkFileFormat {
	return {
		format,
		framework: "PyPSA",
		title: "PyPSA NetCDF",
		file_extension: ".nc",
		can_import: true,
		can_export: false,
		...overrides,
	};
}

// The server's two answers, worded as it words them.
export function networkFiles(
	formats: NetworkFileFormat[],
): Capabilities["network_files"] {
	return formats.some((format) => format.can_import || format.can_export)
		? {
				is_available: true,
				reason: "configured",
				detail: "This server installs these network file formats.",
				formats,
			}
		: {
				is_available: false,
				reason: "configured",
				detail:
					"This server reads and writes no network files. Install a file package, such as the one the 'pypsa' extra installs.",
				formats,
			};
}

export function capabilitiesWithFormats(
	formats: NetworkFileFormat[],
): Capabilities {
	return { ...capabilities(), network_files: networkFiles(formats) };
}

// What the server writes as an import's `error` for a file the reader could not open.
// `_DIAGNOSIS_BY_LOAD_FAILURE` and `_REMEDY_BY_LOAD_FAILURE`, in
// `backend/src/tz_ps_conductor/network_imports.py`, hold the two halves; the reader's
// own words go between them when it gave any.
export const UNREADABLE_WORDS =
	"The server could not read this file as a file in this format. Check that the file is complete and that you chose the correct format. Then upload the file again.";

export const NO_NETWORK_WORDS =
	"The server read the file, but it found no network of this format in it. Choose the format that matches the file, or upload a file that holds a network.";

// A pydantic refusal the reader did not type, in the form `build_validation_summary`
// writes. Synthetic coverage of the shape: this one was made by building a
// `ComponentModel` with numbers for its identifiers, which no file reaches, because the
// projection and the translate step both hand the model strings.
export const STRIPPED_REFUSAL =
	"name: Input should be a valid string; component_type: Input should be a valid string";

// Each message below is one the server writes. The problems come from the builders in
// `backend/libs/tz_ps_models/src/tz_ps_models/network_import.py` and the warnings from
// the reader's own log lines; both were read off a real import of a file that produces
// them. A message never repeats the place that `component_type`, `name` and `attribute`
// carry, so a client may put the place in front of it.
export const REFUSED_LINK_BUS: LocatedMessage = {
	type: "value-required",
	component_type: "Link",
	name: "l0",
	attribute: "bus0",
	message:
		"The value 5 is not valid, and the component cannot be built without it: Input should be a valid string. Correct the value in the file, then import it again.",
};

// The one problem whose place names no component: one frame holds the series of every
// component of its type. No NetCDF upload has been seen to make one, because the
// projection gives every frame the network's own snapshot index, so only the view's
// handling of the shape is covered here.
export const MISALIGNED_SERIES: LocatedMessage = {
	type: "series-misaligned",
	component_type: "Generator",
	name: null,
	attribute: "p_max_pu",
	message:
		"The series is written over rows that are not the network's own timesteps. Write the series over the file's own timesteps, or leave it out, then import the file again.",
};

export const STRUCTURED_TIMESTEPS: LocatedMessage = {
	type: "structured-timesteps",
	component_type: null,
	name: null,
	attribute: null,
	message:
		"The time axis holds (2030, 2030-01-01 00:00:00), which is several labels rather than one timestep. Write the file's time axis as one flat list of timesteps, then import it again.",
};

export const SKIPPED_ROW: LocatedMessage = {
	type: "network-file-warning",
	component_type: "Carrier",
	name: null,
	attribute: null,
	message:
		"The file holds a row with no name, so it was skipped, losing the 'co2_emissions' it held: a component needs a name",
};

export const VALUE_LEFT_OUT: LocatedMessage = {
	type: "network-file-value-left-out",
	component_type: "Generator",
	name: "g0",
	attribute: "efficiency",
	message:
		"The value 'x' is not valid, so it was left unset: Input should be a valid number, unable to parse string as a number",
};

export const SERIES_LEFT_OUT: LocatedMessage = {
	type: "network-file-value-left-out",
	component_type: "Generator",
	name: "g0",
	attribute: "p_max_pu",
	message:
		"The series holds 'a' at 2030-01-01 00:00:00, which is not valid, so the series was left out: Input should be a valid number, unable to parse string as a number",
};

// The cap the collector keeps, `MAX_KEPT_PROBLEMS` in the same module, and the cap the
// import keeps its warnings under, `MAX_KEPT_WARNINGS` in `network_imports.py`. A list
// shorter than its cap never carries a count of what was left out.
export const MAX_KEPT_PROBLEMS = 100;
export const MAX_KEPT_WARNINGS = 500;

// A file of many refused rows, each at a place of its own, as `_build_numbers_for_buses`
// writes one.
export function keptProblems(count = MAX_KEPT_PROBLEMS): LocatedMessage[] {
	return Array.from({ length: count }, (_, at) => ({
		...REFUSED_LINK_BUS,
		name: `l${at}`,
	}));
}

export function moreProblems(beyond: number): LocatedMessage {
	return {
		type: "more-problems",
		component_type: null,
		name: null,
		attribute: null,
		message: `The file holds ${beyond} more problem${beyond === 1 ? "" : "s"} than this list shows. Correct the problems listed here, then import the file again to see the rest.`,
	};
}

export function keptWarnings(
	first: LocatedMessage[] = [],
	count = MAX_KEPT_WARNINGS,
): LocatedMessage[] {
	// Plain copies: the reader logs the same warning for each row that holds it, and
	// `keyed` tells two of one text apart.
	const rest = Array.from({ length: count - first.length }, () => SKIPPED_ROW);
	return [...first, ...rest];
}

// A failed import's `error` holds the server's listing of the same problems, which the
// view must never show while `problems` has items. The fixtures carry this sentinel in
// its place: no server writes it, so any of it on screen is the view showing a field it
// must not. The constants above are the texts the view does show, so those stay
// faithful.
export const UNSHOWN_ERROR =
	"<<the server's listing of these problems, which no view may show>>";
