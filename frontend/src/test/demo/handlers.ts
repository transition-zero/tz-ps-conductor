import { getCapabilitiesMock } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getComponentsMock } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import { getExportsMock } from "@tz-ps-conductor/sdk/generated/exports/exports.msw";
import { getImportsMock } from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowCreate } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowCreate";
import type { StoredWorkflowVersion } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowVersion";
import type { WorkflowCheckRequest } from "@tz-ps-conductor/sdk/generated/model/workflowCheckRequest";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import { getNetworksMock } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getProjectsMock } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getRegistryMock } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getRunsMock } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getWorkflowRunsMock } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getWorkflowsMock } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { delay, HttpResponse, http } from "msw";
import { checkForm } from "@/test/demo/check";
import { generateCode } from "@/test/demo/codegen";
import { buildRegistryHandlers } from "@/test/demo/registry";
import {
	type Plan,
	planRun,
	readNodes,
	readPreview,
	readSteps,
} from "@/test/demo/simulation";
import { DEMO_STEPS } from "@/test/demo/steps";
import {
	DEMO_NETWORKS,
	DEMO_PROJECT,
	DEMO_WORKFLOWS,
} from "@/test/demo/workflows";

interface StoredEntry {
	versions: {
		version: StoredWorkflowVersion;
		form: WorkflowForm;
		code: string;
	}[];
}

interface DemoRun {
	id: string;
	project: string;
	name: string;
	versionId: string;
	form: WorkflowForm;
	code: string;
	values: Record<string, unknown>;
	submitted: number;
	plan: Plan;
	cancelledAt?: number;
}

const QUEUED_MS = 600;
const LATENCY_MS = 120;
const MINUTE = 60_000;

const iso = (time: number) => new Date(time).toISOString();

let counter = 0;
const nextId = (prefix: string) => {
	counter += 1;
	const hex = (Date.now() + counter * 7919).toString(16).slice(-6);
	return `${prefix}${hex}${counter.toString(16).padStart(2, "0")}`;
};

function project(name: string): Project {
	const stamp = iso(Date.now() - 3 * 24 * 60 * MINUTE);
	return {
		name,
		description: "Sample networks and workflows to try the editor on.",
		created_at: stamp,
		updated_at: stamp,
		network_count: DEMO_NETWORKS.length,
		last_updated_at: iso(Date.now() - 12 * MINUTE),
	};
}

function network(name: string, index: number): Network {
	return {
		project: DEMO_PROJECT,
		name,
		framework: "pypsa",
		created_at: iso(Date.now() - (index + 4) * 24 * 60 * MINUTE),
		updated_at: iso(Date.now() - (index + 1) * 60 * MINUTE),
		version_id: `v-${name}`,
		status: index === 0 ? "succeeded" : "not_run",
		component_counts: { generators: 14, buses: 3, loads: 3, lines: 4 },
	};
}

/** An in-memory server for the workflow editor: stored workflows, checks and runs. */
export class DemoServer {
	readonly stored = new Map<string, StoredEntry>();
	readonly runs: DemoRun[] = [];

	constructor(now = Date.now()) {
		for (const [index, seed] of DEMO_WORKFLOWS.entries()) {
			this.write(
				seed.form,
				seed.title,
				seed.description,
				undefined,
				now - (index + 2) * 60 * MINUTE,
			);
		}
		const raise = this.read("raise-gas");
		if (raise !== undefined) {
			this.start(
				"raise-gas",
				raise.version.version_id,
				raise.form,
				{},
				now - 26 * 60 * MINUTE,
				{
					upTo: "raise-loop/2",
				},
			);
			this.start(
				"raise-gas",
				raise.version.version_id,
				raise.form,
				{},
				now - 12 * MINUTE,
			);
		}
		const topUp = this.read("top-up-gas");
		if (topUp !== undefined)
			this.start(
				"top-up-gas",
				topUp.version.version_id,
				topUp.form,
				{},
				now - 8 * MINUTE,
			);
	}

	read(name: string) {
		return this.stored.get(name)?.versions.at(-1);
	}

	write(
		form: WorkflowForm,
		title: string,
		description: string,
		parent: string | undefined,
		at = Date.now(),
	): StoredWorkflow {
		const entry = this.stored.get(form.name) ?? { versions: [] };
		const code = generateCode(form);
		const version: StoredWorkflowVersion = {
			version_id: nextId("wv"),
			version_number: entry.versions.length + 1,
			title,
			description,
			author: null,
			code_hash: nextId("h"),
			created_at: iso(at),
			parent_version_id: parent ?? null,
			restored_from: null,
			copied_from: null,
		};
		entry.versions.push({ version, form: structuredClone(form), code });
		this.stored.set(form.name, entry);
		return this.toStored(form.name);
	}

	toStored(name: string, versionId?: string): StoredWorkflow {
		const entry = this.stored.get(name);
		const last =
			versionId === undefined
				? entry?.versions.at(-1)
				: entry?.versions.find((held) => held.version.version_id === versionId);
		if (entry === undefined || last === undefined) throw new Error(name);
		return {
			project: DEMO_PROJECT,
			name,
			version: last.version,
			version_count: entry.versions.length,
			code: last.code,
			workflow: structuredClone(last.form),
			unreadable_reason: null,
		};
	}

	start(
		name: string,
		versionId: string,
		form: WorkflowForm,
		values: Record<string, unknown>,
		submitted = Date.now(),
		options: { upTo?: string | null; from?: string | null } = {},
	): DemoRun {
		const run: DemoRun = {
			id: nextId("run"),
			project: DEMO_PROJECT,
			name,
			versionId,
			form: structuredClone(form),
			code: generateCode(form),
			values: {
				...Object.fromEntries(
					form.variables
						.filter((variable) => variable.default !== undefined)
						.map((variable) => [variable.name, variable.default]),
				),
				...values,
			},
			submitted,
			plan: planRun(form, submitted + QUEUED_MS, options),
		};
		this.runs.unshift(run);
		return run;
	}

	statusOf(run: DemoRun, now: number): WorkflowRunStatus {
		if (run.cancelledAt !== undefined && run.cancelledAt <= now)
			return "cancelled";
		if (now < run.submitted + QUEUED_MS) return "queued";
		if (now < run.plan.end) return "running";
		return run.plan.status;
	}

	toRun(run: DemoRun, now = Date.now()): WorkflowRun {
		const status = this.statusOf(run, now);
		const ended = status !== "queued" && status !== "running";
		return {
			id: run.id,
			name: run.name,
			project: run.project,
			workflow_version_id: run.versionId,
			status,
			note:
				status === "stopped" && run.plan.stoppedAfter !== undefined
					? `after '${run.plan.stoppedAfter}'`
					: null,
			is_cancel_requested: run.cancelledAt !== undefined,
			submitted_at: iso(run.submitted),
			started_at: status === "queued" ? null : iso(run.submitted + QUEUED_MS),
			finished_at: ended
				? iso(Math.min(run.plan.end, run.cancelledAt ?? run.plan.end))
				: null,
			// The demo keeps every run, so none of them expires.
			expires_at: null,
		};
	}

	findRun(id: string | undefined) {
		return this.runs.find((run) => run.id === id);
	}

	isLive(name: string, now = Date.now()) {
		return this.runs.find((run) => {
			if (run.name !== name) return false;
			const status = this.statusOf(run, now);
			return status === "queued" || status === "running";
		});
	}
}

const problem = (status: number, slug: string, title: string, detail: string) =>
	HttpResponse.json(
		{ type: `/problems/${slug}`, title, status, detail },
		{ status, headers: { "Content-Type": "application/problem+json" } },
	);

/** The demo's handlers, laid over the SDK's generated ones for every other route. */
export function buildDemoHandlers(server = new DemoServer()) {
	const demo = [
		http.get("*/projects", () =>
			HttpResponse.json({
				items: [project(DEMO_PROJECT)],
				total: 1,
				limit: 50,
				offset: 0,
			}),
		),
		http.get("*/projects/:project", ({ params }) =>
			HttpResponse.json(project(String(params.project))),
		),
		http.get("*/networks", () =>
			HttpResponse.json({ items: DEMO_NETWORKS.map(network) }),
		),
		http.get("*/projects/:project/networks", () =>
			HttpResponse.json({ items: DEMO_NETWORKS.map(network) }),
		),
		http.get("*/workflow-steps", () =>
			HttpResponse.json({ items: DEMO_STEPS }),
		),
		http.get("*/workflow-variable-types", () =>
			HttpResponse.json({
				items: [
					{ name: "NetworkRef", label: "Network" },
					{ name: "float", label: "Number" },
					{ name: "int", label: "Whole number" },
					{ name: "bool", label: "Yes or no" },
					{ name: "str", label: "Text" },
				],
			}),
		),
		http.get("*/projects/:project/stored-workflows", () =>
			HttpResponse.json({
				items: [...server.stored.keys()].map((name) => ({
					name,
					version: server.toStored(name).version,
				})),
			}),
		),
		http.post("*/projects/:project/workflows\\:check", async ({ request }) => {
			await delay(LATENCY_MS * 2);
			const { workflow } = (await request.json()) as WorkflowCheckRequest;
			const refusal = checkForm(workflow);
			return HttpResponse.json(
				refusal === undefined
					? { code: generateCode(workflow), refusal: null }
					: { code: null, refusal },
			);
		}),
		http.post("*/projects/:project/workflows", async ({ request }) => {
			await delay(LATENCY_MS);
			const body = (await request.json()) as StoredWorkflowCreate;
			if (server.stored.has(body.workflow.name))
				return problem(
					409,
					"workflow-exists",
					"Workflow exists",
					`The project already stores '${body.workflow.name}'.`,
				);
			const refusal = checkForm(body.workflow);
			if (refusal !== undefined)
				return problem(
					422,
					"invalid-workflow",
					"Invalid workflow",
					refusal.message,
				);
			const stored = server.write(
				body.workflow,
				body.title,
				body.description ?? "",
				undefined,
			);
			return HttpResponse.json(stored, {
				status: 201,
				headers: { ETag: `"${stored.version.version_id}"` },
			});
		}),
		http.get("*/projects/:project/workflows/:name/versions", ({ params }) =>
			HttpResponse.json({
				items:
					server.stored
						.get(String(params.name))
						?.versions.map((held) => held.version) ?? [],
			}),
		),
		http.get(
			"*/projects/:project/workflows/:name",
			async ({ params, request }) => {
				await delay(LATENCY_MS);
				const name = String(params.name);
				if (!server.stored.has(name))
					return problem(
						404,
						"workflow-not-found",
						"Workflow not found",
						`No workflow '${name}'.`,
					);
				const stored = server.toStored(
					name,
					new URL(request.url).searchParams.get("version") ?? undefined,
				);
				return HttpResponse.json(stored, {
					headers: { ETag: `"${stored.version.version_id}"` },
				});
			},
		),
		http.put(
			"*/projects/:project/workflows/:name",
			async ({ params, request }) => {
				await delay(LATENCY_MS * 2);
				const name = String(params.name);
				const current = server.read(name);
				if (current === undefined)
					return problem(
						404,
						"workflow-not-found",
						"Workflow not found",
						`No workflow '${name}'.`,
					);
				const match = request.headers.get("If-Match");
				if (match === null)
					return problem(
						428,
						"precondition-required",
						"If-Match required",
						"Name the version you read.",
					);
				if (match !== `"${current.version.version_id}"`)
					return problem(
						412,
						"precondition-failed",
						"Workflow changed since the version the If-Match names",
						"Someone saved this workflow after you opened it. Reload it, and make the edit again.",
					);
				const body = (await request.json()) as StoredWorkflowCreate;
				const refusal = checkForm(body.workflow);
				if (refusal !== undefined)
					return problem(
						422,
						"invalid-workflow",
						"Invalid workflow",
						refusal.message,
					);
				if (body.workflow.name !== name) {
					const entry = server.stored.get(name);
					if (entry !== undefined) {
						server.stored.delete(name);
						server.stored.set(body.workflow.name, entry);
					}
				}
				const stored = server.write(
					body.workflow,
					body.title,
					body.description ?? "",
					current.version.version_id,
				);
				return HttpResponse.json(stored, {
					headers: { ETag: `"${stored.version.version_id}"` },
				});
			},
		),
		http.post(
			"*/projects/:project/workflows/:name\\:copy",
			async ({ params, request }) => {
				const name = String(params.name).replace(/:copy$/, "");
				const current = server.read(name);
				const body = (await request.json()) as {
					name: string;
					title?: string | null;
				};
				if (current === undefined)
					return problem(
						404,
						"workflow-not-found",
						"Workflow not found",
						`No workflow '${name}'.`,
					);
				if (server.stored.has(body.name))
					return problem(
						409,
						"workflow-exists",
						"Workflow exists",
						`The project already stores '${body.name}'.`,
					);
				const stored = server.write(
					{ ...current.form, name: body.name },
					body.title ?? current.version.title,
					current.version.description,
					undefined,
				);
				return HttpResponse.json(stored, { status: 201 });
			},
		),
		http.post(
			"*/projects/:project/workflows/:name/versions/:version\\:restore",
			({ params }) => {
				const name = String(params.name);
				const versionId = String(params.version).replace(/:restore$/, "");
				const held = server.stored
					.get(name)
					?.versions.find(
						(version) => version.version.version_id === versionId,
					);
				const current = server.read(name);
				if (held === undefined || current === undefined)
					return problem(
						404,
						"workflow-version-not-found",
						"Version not found",
						`No version '${versionId}'.`,
					);
				const stored = server.write(
					held.form,
					held.version.title,
					held.version.description,
					current.version.version_id,
				);
				return HttpResponse.json(stored);
			},
		),
		http.post(
			"*/projects/:project/workflows/:name/runs",
			async ({ params, request }) => {
				await delay(LATENCY_MS * 2);
				const name = String(params.name);
				const current = server.read(name);
				if (current === undefined)
					return problem(
						404,
						"workflow-not-found",
						"Workflow not found",
						`No workflow '${name}'.`,
					);
				const live = server.isLive(name);
				if (live !== undefined)
					return problem(
						409,
						"workflow-run-in-progress",
						"A run is in progress",
						`The run ${live.id} of '${name}' is still running.`,
					);
				const text = await request.text();
				const body = (text === "" ? {} : JSON.parse(text)) as WorkflowRunCreate;
				const missing = current.form.variables.find(
					(variable) =>
						variable.default === undefined &&
						body.values?.[variable.name] === undefined,
				);
				if (missing !== undefined)
					return problem(
						422,
						"missing-workflow-value",
						"Missing value",
						`The variable '${missing.name}' has no default; give it a value.`,
					);
				const run = server.start(
					name,
					current.version.version_id,
					current.form,
					body.values ?? {},
					Date.now(),
					{
						upTo: body.up_to,
						from: body.from_step_key,
					},
				);
				return HttpResponse.json(server.toRun(run), { status: 202 });
			},
		),
		http.get("*/projects/:project/workflow-runs", ({ request }) => {
			const wanted = new URL(request.url).searchParams.get("workflow");
			const items = server.runs
				.filter((run) => wanted === null || run.name === wanted)
				.map((run) => server.toRun(run));
			return HttpResponse.json({
				items,
				total: items.length,
				limit: 50,
				offset: 0,
			});
		}),
		http.get("*/projects/:project/workflows", () =>
			HttpResponse.json({
				items: [...server.stored.keys()].flatMap((name) => {
					const latest = server.runs.find((run) => run.name === name);
					return latest === undefined
						? []
						: [{ name, latest_run: server.toRun(latest) }];
				}),
			}),
		),
		http.post("*/workflow-runs/:id/cancel", ({ params }) => {
			const run = server.findRun(String(params.id));
			if (run === undefined)
				return problem(
					404,
					"workflow-run-not-found",
					"Run not found",
					"No such run.",
				);
			const now = Date.now();
			const status = server.statusOf(run, now);
			if (
				(status === "queued" || status === "running") &&
				run.cancelledAt === undefined
			)
				run.cancelledAt = now + 400;
			return HttpResponse.json(server.toRun(run, now));
		}),
		http.get("*/workflow-runs/:id/steps", ({ params }) => {
			const run = server.findRun(String(params.id));
			if (run === undefined)
				return problem(
					404,
					"workflow-run-not-found",
					"Run not found",
					"No such run.",
				);
			const items = readSteps(run.plan, Date.now(), run.cancelledAt);
			return HttpResponse.json({
				items,
				total: items.length,
				limit: 500,
				offset: 0,
			});
		}),
		http.get("*/workflow-runs/:id/graph", ({ params }) => {
			const run = server.findRun(String(params.id));
			if (run === undefined)
				return problem(
					404,
					"workflow-run-not-found",
					"Run not found",
					"No such run.",
				);
			return HttpResponse.json({
				id: run.id,
				name: run.name,
				project: run.project,
				code: run.code,
				workflow: run.form,
				step_descriptions: Object.fromEntries(
					DEMO_STEPS.map((step) => [step.name, step]),
				),
				values: run.values,
			});
		}),
		http.get("*/workflow-runs/:id/nodes", ({ params }) => {
			const run = server.findRun(String(params.id));
			if (run === undefined)
				return problem(
					404,
					"workflow-run-not-found",
					"Run not found",
					"No such run.",
				);
			const now = Date.now();
			return HttpResponse.json(
				readNodes(
					run.form,
					run.plan,
					now,
					server.statusOf(run, now),
					run.cancelledAt,
				),
			);
		}),
		http.get("*/workflow-runs/:id/preview", async ({ params, request }) => {
			await delay(LATENCY_MS);
			const run = server.findRun(String(params.id));
			const key = new URL(request.url).searchParams.get("step") ?? "";
			const preview =
				run === undefined
					? undefined
					: readPreview(run.plan, key, run.id, Date.now(), run.cancelledAt);
			if (preview === undefined)
				return problem(
					404,
					"step-preview-not-found",
					"No preview",
					`The run kept no output of '${key}'.`,
				);
			return HttpResponse.json(preview);
		}),
		http.get("*/workflow-runs/:id", ({ params }) => {
			const run = server.findRun(String(params.id));
			if (run === undefined)
				return problem(
					404,
					"workflow-run-not-found",
					"Run not found",
					"No such run.",
				);
			return HttpResponse.json(server.toRun(run));
		}),
	];
	return [
		...demo,
		...buildRegistryHandlers(),
		...getCapabilitiesMock(),
		...getProjectsMock(),
		...getNetworksMock(),
		...getComponentsMock(),
		...getRunsMock(),
		...getImportsMock(),
		...getExportsMock(),
		...getRegistryMock(),
		...getWorkflowsMock(),
		...getWorkflowRunsMock(),
	];
}
