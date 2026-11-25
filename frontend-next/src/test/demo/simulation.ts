import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import {
	isCall,
	readResultId,
	readWireFunctions,
	substitute,
	type WireCall,
	type WireFunction,
} from "@/test/demo/functions";

// A run of the demo is a plan worked out when it starts: when each step, pass and loop
// starts and ends, and how. Every read answers the plan as it stands at the moment of
// the read, so a run moves on its own with no timer.

const INFEASIBLE = "pypsa solve warning: infeasible";
const START_GAS_MW = 30;
const PEAK_LOAD_MW = 100;

// What a Change of the gas generator's p_nom does to it, read off the draft: a reference
// counts as the example's 20 MW.
function changeGas(node: WorkflowNode, gasMw: number): number {
	if (node.kind !== "step" || node.step !== "workflow.change") return gasMw;
	if (node.keywords?.name !== "gas") return gasMw;
	const change = node.keywords?.p_nom;
	if (typeof change !== "object" || change === null) return gasMw;
	const held = change as Record<string, unknown>;
	const operand = (key: string) =>
		typeof held[key] === "number" ? (held[key] as number) : 20;
	if ("$add" in held) return gasMw + operand("$add");
	if ("$scale" in held) return gasMw * operand("$scale");
	if ("$set" in held) return operand("$set");
	return gasMw;
}

export interface PlannedEvent {
	key: string;
	stepId: string;
	kind: "step" | "loop" | "pass" | "condition";
	stepName?: string;
	passes: number[];
	start: number;
	end: number;
	status: "succeeded" | "infeasible" | "not_converged" | "reused";
	detail: string | null;
	item: unknown;
	loopKey?: string;
	// The key of the step whose output a call gives.
	resultKey?: string;
	// The gas generator's capacity in the network the step gave.
	gasMw?: number;
}

export interface Plan {
	events: PlannedEvent[];
	// The keys of the nodes a condition did not take, by the key of the condition.
	skipped: Map<string, string[]>;
	end: number;
	status: WorkflowRunStatus;
	stoppedAfter?: string;
}

interface Clock {
	at: number;
	upTo?: string;
	from?: string;
	reusing: boolean;
	stopped: boolean;
	stoppedAfter?: string;
	notConverged: boolean;
	// The short-of-supply network: its gas is 30 MW and its peak load 100 MW.
	gasMw: number;
	events: PlannedEvent[];
	skipped: Map<string, string[]>;
	functions: WireFunction[];
}

// A call runs its function's steps under its own key, its arguments put in.
function readCallBody(
	node: unknown,
	functions: readonly WireFunction[],
): { call: WireCall; body: WorkflowNode[]; resultId?: string } | undefined {
	if (!isCall(node)) return undefined;
	const held = functions.find((fn) => fn.id === node.function);
	if (held === undefined) return { call: node, body: [] };
	return {
		call: node,
		body: substitute(held, node),
		resultId: readResultId(held),
	};
}

function durationOf(stepName: string): number {
	if (stepName === "workflow.solve") return 2800;
	if (stepName === "workflow.save") return 1100;
	if (stepName === "workflow.load") return 800;
	return 500;
}

// The yearly build's second year is short of capacity, so it takes the other branch.
function isYearFeasible(passes: number[]): boolean {
	return passes.at(-1) !== 2;
}

function matches(key: string, target: string | undefined): boolean {
	return (
		target !== undefined && (key === target || key.startsWith(`${target}/`))
	);
}

function holds(condition: unknown, prefix: string, clock: Clock): boolean {
	const reads: string[] = [];
	const visit = (value: unknown) => {
		if (Array.isArray(value)) value.forEach(visit);
		else if (typeof value === "object" && value !== null) {
			const held = value as Record<string, unknown>;
			if (typeof held.$output === "string") reads.push(held.$output);
			Object.values(held).forEach(visit);
		}
	};
	visit(condition);
	const negated =
		typeof condition === "object" && condition !== null && "$not" in condition;
	const failed = reads.some(
		(id) =>
			clock.events.filter((event) => event.key === `${prefix}${id}`).at(-1)
				?.detail === INFEASIBLE,
	);
	return negated ? failed : !failed;
}

function record(
	clock: Clock,
	event: Omit<PlannedEvent, "start" | "end">,
	length: number,
) {
	const reused = clock.reusing && clock.from !== undefined;
	const start = clock.at;
	const end = start + (reused ? 60 : length);
	clock.at = end;
	const planned: PlannedEvent = {
		...event,
		start,
		end,
		status: reused ? "reused" : event.status,
	};
	clock.events.push(planned);
	return planned;
}

function listKeys(
	nodes: readonly WorkflowNode[],
	prefix: string,
	functions: readonly WireFunction[],
): string[] {
	return nodes.flatMap((node) => {
		const called = readCallBody(node, functions);
		if (called !== undefined)
			return [
				`${prefix}${called.call.id}`,
				...listKeys(called.body, `${prefix}${called.call.id}/`, functions),
			];
		return node.kind === "finished_when"
			? []
			: [
					`${prefix}${node.id}`,
					...(node.kind === "condition"
						? listKeys([...node.then, ...node.otherwise], prefix, functions)
						: node.kind === "step" || node.kind === "call"
							? []
							: listKeys(node.body, `${prefix}${node.id}/1/`, functions)),
				];
	});
}

function runBlock(
	nodes: readonly WorkflowNode[],
	prefix: string,
	passes: number[],
	clock: Clock,
	inForEach: boolean,
	item: unknown,
): boolean {
	for (const node of nodes) {
		if (clock.stopped) return false;
		const called = readCallBody(node, clock.functions);
		if (called !== undefined) {
			const key = `${prefix}${called.call.id}`;
			if (matches(key, clock.from)) clock.reusing = false;
			const start = clock.at;
			runBlock(called.body, `${key}/`, passes, clock, inForEach, item);
			clock.events.push({
				key,
				stepId: called.call.id,
				kind: "step",
				stepName: `function:${called.call.function}`,
				passes,
				start,
				end: clock.at,
				status: "succeeded",
				detail: null,
				item: null,
				gasMw: clock.gasMw,
				resultKey:
					called.resultId === undefined
						? undefined
						: `${key}/${called.resultId}`,
			});
			if (key === clock.upTo && !clock.stopped) {
				clock.stopped = true;
				clock.stoppedAfter = key;
			}
			continue;
		}
		if (node.kind === "finished_when") {
			if (holds(node.condition, prefix, clock)) return true;
			continue;
		}
		const key = `${prefix}${node.id}`;
		if (matches(key, clock.from)) clock.reusing = false;
		if (node.kind === "step") {
			clock.gasMw = changeGas(node, clock.gasMw);
			const feasible =
				node.step !== "workflow.solve" ||
				(inForEach ? isYearFeasible(passes) : clock.gasMw >= PEAK_LOAD_MW);
			record(
				clock,
				{
					key,
					stepId: node.id,
					kind: "step",
					stepName: node.step,
					passes,
					status: feasible ? "succeeded" : "infeasible",
					detail: feasible ? null : INFEASIBLE,
					item: null,
					gasMw: clock.gasMw,
				},
				durationOf(node.step) + ((key.length * 37) % 300),
			);
		} else if (node.kind === "condition") {
			const start = clock.at;
			const taken = holds(node.condition, prefix, clock);
			const branch = taken ? node.then : node.otherwise;
			clock.skipped.set(
				key,
				listKeys(taken ? node.otherwise : node.then, prefix, clock.functions),
			);
			runBlock(branch, prefix, passes, clock, inForEach, item);
			clock.events.push({
				key,
				stepId: node.id,
				kind: "condition",
				passes,
				start,
				end: clock.at,
				status: "succeeded",
				detail: null,
				item: null,
			});
		} else if (node.kind !== "call") {
			const start = clock.at;
			const items =
				node.kind === "for_each"
					? Array.isArray(node.items)
						? node.items
						: [2030, 2035, 2040]
					: [];
			const limit =
				node.kind === "loop_until"
					? typeof node.max_passes === "number"
						? node.max_passes
						: 8
					: items.length;
			let finished = node.kind === "for_each";
			for (let pass = 1; pass <= limit && !clock.stopped; pass += 1) {
				const passStart = clock.at;
				const passItem = node.kind === "for_each" ? items[pass - 1] : null;
				const before = clock.events.length;
				const done = runBlock(
					node.body,
					`${key}/${pass}/`,
					[...passes, pass],
					clock,
					node.kind === "for_each",
					passItem,
				);
				const inside = clock.events.slice(before);
				const passInfeasible = inside.some(
					(event) => event.status === "infeasible",
				);
				clock.events.push({
					key: `${key}/${pass}`,
					stepId: node.id,
					kind: "pass",
					passes: [...passes, pass],
					start: passStart,
					end: clock.at,
					status:
						clock.reusing && clock.from !== undefined
							? "reused"
							: passInfeasible
								? "infeasible"
								: "succeeded",
					detail: passInfeasible ? INFEASIBLE : null,
					item: passItem,
					loopKey: key,
				});
				if (matches(`${key}/${pass}`, clock.upTo) && !clock.stopped) {
					clock.stopped = true;
					clock.stoppedAfter = `${key}/${pass}`;
				}
				if (done && node.kind === "loop_until") {
					finished = true;
					break;
				}
			}
			const converged = finished || clock.stopped;
			clock.events.push({
				key,
				stepId: node.id,
				kind: "loop",
				passes,
				start,
				end: clock.at,
				status: converged ? "succeeded" : "not_converged",
				detail: null,
				item: null,
			});
			if (
				!converged &&
				node.kind === "loop_until" &&
				node.on_limit === "stop"
			) {
				clock.notConverged = true;
				clock.stopped = true;
				return false;
			}
		}
		if (key === clock.upTo && !clock.stopped) {
			clock.stopped = true;
			clock.stoppedAfter = key;
		}
	}
	return false;
}

/** The plan of a run of `form` that starts at `start`, in milliseconds since the epoch. */
export function planRun(
	form: WorkflowForm,
	start: number,
	options: { upTo?: string | null; from?: string | null } = {},
): Plan {
	const clock: Clock = {
		at: start,
		upTo: options.upTo ?? undefined,
		from: options.from ?? undefined,
		reusing: true,
		stopped: false,
		notConverged: false,
		gasMw: START_GAS_MW,
		events: [],
		skipped: new Map(),
		functions: readWireFunctions(form),
	};
	runBlock(form.steps, "", [], clock, false, null);
	return {
		events: clock.events,
		skipped: clock.skipped,
		end: clock.at,
		status: clock.notConverged
			? "not_converged"
			: clock.stoppedAfter !== undefined
				? "stopped"
				: "succeeded",
		stoppedAfter: clock.stoppedAfter,
	};
}

function statusAt(
	event: PlannedEvent | undefined,
	now: number,
	cancelledAt: number | undefined,
): NodeStatus {
	if (event === undefined) return "not_started";
	if (cancelledAt !== undefined && event.start >= cancelledAt)
		return "not_started";
	if (event.start > now) return "not_started";
	if (event.end > now)
		return cancelledAt !== undefined ? "cancelled" : "running";
	return event.status;
}

/** `GET /workflow-runs/{id}/nodes` for a plan, at `now`. */
export function readNodes(
	form: WorkflowForm,
	plan: Plan,
	now: number,
	status: WorkflowRunStatus,
	cancelledAt?: number,
): WorkflowRunNodes {
	const byKey = new Map(plan.events.map((event) => [event.key, event]));
	const skipped = new Map<string, string>();
	for (const [condition, keys] of plan.skipped)
		for (const key of keys) skipped.set(key, condition);
	const nodes: WorkflowRunNode[] = [];
	const passes: WorkflowRunPass[] = [];
	const functions = readWireFunctions(form);
	const visit = (
		list: readonly WorkflowNode[],
		prefix: string,
		around: number[],
	) => {
		for (const node of list) {
			const called = readCallBody(node, functions);
			if (called !== undefined) {
				const key = `${prefix}${called.call.id}`;
				const event = byKey.get(key);
				let held = statusAt(event, now, cancelledAt);
				const condition = skipped.get(key);
				if (
					condition !== undefined &&
					(byKey.get(condition)?.start ?? now + 1) <= now
				)
					held = "skipped";
				nodes.push({
					step_key: key,
					step_id: called.call.id,
					passes: around,
					status: held,
					detail: null,
				});
				visit(called.body, `${key}/`, around);
				continue;
			}
			if (node.kind === "finished_when") continue;
			const key = `${prefix}${node.id}`;
			const event = byKey.get(key);
			let held = statusAt(event, now, cancelledAt);
			const condition = skipped.get(key);
			if (condition !== undefined) {
				const decided = byKey.get(condition);
				if (decided !== undefined && decided.start <= now) held = "skipped";
			}
			// A step after a loop's test, in the pass whose test held, never runs.
			const pass = prefix === "" ? undefined : byKey.get(prefix.slice(0, -1));
			if (event === undefined && pass !== undefined && pass.end <= now)
				held = "skipped";
			nodes.push({
				step_key: key,
				step_id: node.id,
				passes: around,
				status: held,
				detail:
					held === "infeasible" || held === "failed"
						? (event?.detail ?? null)
						: null,
			});
			if (node.kind === "condition") {
				visit([...node.then, ...node.otherwise], prefix, around);
			} else if (node.kind !== "step" && node.kind !== "call") {
				const started = plan.events.filter(
					(planned) =>
						planned.kind === "pass" &&
						planned.loopKey === key &&
						planned.start <= now &&
						(cancelledAt === undefined || planned.start < cancelledAt),
				);
				for (const pass of started) {
					const passStatus = statusAt(pass, now, cancelledAt);
					passes.push({
						loop_key: key,
						passes: pass.passes,
						status: passStatus,
						detail: passStatus === "infeasible" ? pass.detail : null,
						item: (pass.item ?? null) as WorkflowRunPass["item"],
					});
				}
				const numbers =
					started.length > 0
						? started.map((pass) => pass.passes.at(-1) ?? 1)
						: [1];
				for (const number of numbers)
					visit(node.body, `${key}/${number}/`, [...around, number]);
			}
		}
	};
	visit(form.steps, "", []);
	return { status, nodes, passes };
}

/** `GET /workflow-runs/{id}/steps` for a plan, at `now`. */
export function readSteps(
	plan: Plan,
	now: number,
	cancelledAt?: number,
): WorkflowRunStep[] {
	return plan.events
		.filter(
			(event) =>
				event.start <= now &&
				(cancelledAt === undefined || event.start < cancelledAt),
		)
		.sort((left, right) => left.start - right.start)
		.map((event) => {
			const held = statusAt(event, now, cancelledAt);
			const ended = held !== "running";
			return {
				step_key: event.key,
				status: held === "not_started" || held === "skipped" ? "running" : held,
				started_at: new Date(event.start).toISOString(),
				finished_at: ended
					? new Date(
							Math.min(event.end, cancelledAt ?? event.end),
						).toISOString()
					: null,
				detail: held === "infeasible" ? event.detail : null,
				item: (event.item ?? null) as WorkflowRunStep["item"],
				reused_from_run_id: held === "reused" ? "earlier" : null,
			};
		});
}

function seeded(key: string, salt: number): number {
	let hash = salt;
	for (const character of key)
		hash = (hash * 31 + character.charCodeAt(0)) % 100_003;
	return hash / 100_003;
}

function hourly(label: string, value: (hour: number) => number) {
	return {
		name: label,
		columns: [
			"timestep",
			label.startsWith("Load")
				? "demand"
				: label.startsWith("Bus")
					? "bus"
					: "gas",
		],
		rows: Array.from({ length: 10 }, (_, hour) => [
			`2030-01-01T${String(hour).padStart(2, "0")}:00`,
			value(hour),
		]),
		row_count: 24,
	};
}

// The tables a preview of the short-of-supply network holds on a real server: each
// component type, then each series attribute, the solved ones after a solve.
function networkTables(gasMw: number, solved: boolean) {
	return [
		{ name: "Bus", columns: ["name"], rows: [["bus"]], row_count: 1 },
		...(solved
			? [hourly("Bus.marginal_price", () => 50), hourly("Bus.p", () => 0)]
			: []),
		{
			name: "Load",
			columns: ["name", "bus"],
			rows: [["demand", "bus"]],
			row_count: 1,
		},
		hourly("Load.p_set", () => 60),
		{
			name: "Generator",
			columns: ["name", "bus", "marginal_cost", "p_nom"],
			rows: [["gas", "bus", 50, gasMw]],
			row_count: 1,
		},
		...(solved ? [hourly("Generator.p", () => 60)] : []),
	];
}

/** `GET /workflow-runs/{id}/preview` for one key of a plan, or undefined for a 404. */
export function readPreview(
	plan: Plan,
	key: string,
	runId: string,
	now: number,
	cancelledAt?: number,
): StepPreview | undefined {
	const event = plan.events.find((held) => held.key === key);
	// A loop, a pass and a condition keep no preview of their own.
	if (event === undefined || event.kind !== "step") return undefined;
	if (event.resultKey !== undefined) {
		const result = readPreview(plan, event.resultKey, runId, now, cancelledAt);
		return result === undefined ? undefined : { ...result, step_key: key };
	}
	const held = statusAt(event, now, cancelledAt);
	if (held !== "succeeded" && held !== "infeasible" && held !== "reused")
		return undefined;
	const gasMw = event.gasMw ?? START_GAS_MW;
	const base = { step_key: key, is_cut: false };
	switch (event.stepName) {
		case "workflow.solve": {
			const feasible = event.detail !== INFEASIBLE;
			return {
				...base,
				value: {
					is_feasible: feasible,
					detail: feasible ? null : INFEASIBLE,
					objective: feasible
						? Math.round(1480 * 50 + (gasMw - 100) * 25)
						: null,
					run_id: `${runId.slice(-8)}${Math.floor(seeded(key, 23) * 0xffffff).toString(16)}`,
				},
				tables: networkTables(gasMw, feasible),
			};
		}
		case "workflow.calculate":
			return {
				...base,
				value: Math.round(4_210 + seeded(key, 19) * 300),
				tables: [],
			};
		case "workflow.list_years":
			return { ...base, value: [2030, 2035, 2040], tables: [] };
		case "workflow.save":
			return {
				...base,
				value: {
					project: "Demo",
					name: "short-of-supply",
					version_id: `5e${runId.slice(-6)}${Math.floor(seeded(key, 29) * 0xffff).toString(16)}`,
				},
				tables: [],
			};
		default:
			return { ...base, value: null, tables: networkTables(gasMw, false) };
	}
}
