import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";

// A run of the demo is a plan worked out when it starts: when each step, pass and loop
// starts and ends, and how. Every read answers the plan as it stands at the moment of
// the read, so a run moves on its own with no timer.

const FEASIBLE_PASS = 5;
const INFEASIBLE = "Infeasible: load at node north cannot be met";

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
	events: PlannedEvent[];
	skipped: Map<string, string[]>;
}

function durationOf(stepName: string): number {
	if (stepName === "workflow.solve") return 2800;
	if (stepName === "workflow.save") return 1100;
	if (stepName === "workflow.load") return 800;
	return 500;
}

function isFeasible(passes: number[], inForEach: boolean): boolean {
	const pass = passes.at(-1);
	if (pass === undefined) return true;
	return inForEach ? pass !== 2 : pass >= FEASIBLE_PASS;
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

function listKeys(nodes: readonly WorkflowNode[], prefix: string): string[] {
	return nodes.flatMap((node) =>
		node.kind === "finished_when"
			? []
			: [
					`${prefix}${node.id}`,
					...(node.kind === "condition"
						? listKeys([...node.then, ...node.otherwise], prefix)
						: node.kind === "step"
							? []
							: listKeys(node.body, `${prefix}${node.id}/1/`)),
				],
	);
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
		if (node.kind === "finished_when") {
			if (holds(node.condition, prefix, clock)) return true;
			continue;
		}
		const key = `${prefix}${node.id}`;
		if (matches(key, clock.from)) clock.reusing = false;
		if (node.kind === "step") {
			const feasible =
				node.step !== "workflow.solve" ||
				passes.length === 0 ||
				isFeasible(passes, inForEach);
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
				},
				durationOf(node.step) + ((key.length * 37) % 300),
			);
		} else if (node.kind === "condition") {
			const start = clock.at;
			const taken = holds(node.condition, prefix, clock);
			const branch = taken ? node.then : node.otherwise;
			clock.skipped.set(
				key,
				listKeys(taken ? node.otherwise : node.then, prefix),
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
		} else {
			const start = clock.at;
			const items =
				node.kind === "for_each"
					? Array.isArray(node.items)
						? node.items
						: [1, 2, 3]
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
		events: [],
		skipped: new Map(),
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
	const visit = (
		list: readonly WorkflowNode[],
		prefix: string,
		around: number[],
	) => {
		for (const node of list) {
			if (node.kind === "finished_when") continue;
			const key = `${prefix}${node.id}`;
			const event = byKey.get(key);
			let held = statusAt(event, now, cancelledAt);
			const condition = skipped.get(key);
			if (condition !== undefined) {
				const decided = byKey.get(condition);
				if (decided !== undefined && decided.start <= now) held = "skipped";
			}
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
			} else if (node.kind !== "step") {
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

function networkTables(key: string, gasMw: number, solved: boolean) {
	const round = (value: number) => Math.round(value * 10) / 10;
	const generators: [string, string, string, number, number, number?][] = [
		["gas", "gas", "north", gasMw, 92],
		["wind", "wind", "north", round(400 + seeded(key, 3) * 80), 0],
		["solar", "solar", "south", round(380 + seeded(key, 5) * 60), 0],
		["coal", "coal", "south", 250, 41],
		["grid", "grid", "south", 180, 160],
		["nuclear", "nuclear", "east", 600, 12],
	];
	const tables = [
		{
			name: "Generator",
			columns: solved
				? ["name", "carrier", "bus", "p_nom", "p_nom_opt", "marginal_cost"]
				: ["name", "carrier", "bus", "p_nom", "marginal_cost"],
			rows: generators.map(([name, carrier, bus, pNom, cost]) =>
				solved
					? [
							name,
							carrier,
							bus,
							pNom,
							round(pNom * (0.6 + seeded(`${key}${name}`, 7) * 0.4)),
							cost,
						]
					: [name, carrier, bus, pNom, cost],
			),
			row_count: 14,
		},
		{
			name: "Bus",
			columns: ["name", "v_nom", "carrier", "x", "y"],
			rows: [
				["north", 380, "AC", 2.1, 57.4],
				["south", 380, "AC", -1.2, 51.5],
				["east", 220, "AC", 4.9, 52.4],
			],
			row_count: 3,
		},
		{
			name: "Load",
			columns: ["name", "bus", "p_set"],
			rows: [
				["north-load", "north", 1820],
				["south-load", "south", 2410],
				["east-load", "east", 960],
			],
			row_count: 3,
		},
	];
	if (solved) {
		tables.push({
			name: "Generator.p",
			columns: ["snapshot", "gas", "wind", "solar", "nuclear"],
			rows: Array.from({ length: 10 }, (_, hour) => [
				`2030-01-01 ${String(hour).padStart(2, "0")}:00`,
				round(gasMw * (0.3 + seeded(`${key}${hour}`, 11) * 0.6)),
				round(320 * seeded(`${key}${hour}`, 13)),
				hour < 7 ? 0 : round(210 * seeded(`${key}${hour}`, 17)),
				600,
			]),
			row_count: 8760,
		});
	}
	return tables;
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
	if (event === undefined) return undefined;
	const held = statusAt(event, now, cancelledAt);
	if (
		held !== "succeeded" &&
		held !== "infeasible" &&
		held !== "reused" &&
		held !== "not_converged"
	)
		return undefined;
	const pass = key.match(/raise-loop\/(\d+)/)?.[1];
	const gasMw =
		pass === undefined
			? key.startsWith("save") || key === "raise-loop"
				? 1000
				: 500
			: 500 + 100 * Number(pass);
	const base = { step_key: key, is_cut: false };
	switch (event.kind === "step" ? event.stepName : "network") {
		case "workflow.solve": {
			const feasible = event.status !== "infeasible";
			return {
				...base,
				value: {
					is_feasible: feasible,
					detail: feasible ? "Optimal" : INFEASIBLE,
					objective: feasible ? Math.round(180_000_000 + gasMw * 32_640) : null,
					run_id: `${runId.slice(0, 4)}${key.length.toString(16)}a0`,
				},
				tables: networkTables(key, gasMw, feasible),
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
					name: "with-enough-gas",
					version_id: "v-7c21e0",
				},
				tables: [],
			};
		default:
			return { ...base, value: null, tables: networkTables(key, gasMw, false) };
	}
}
