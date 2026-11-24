import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { useSyncExternalStore } from "react";
import type { FlowPlace } from "#/lib/flow/flow-layout";

export interface WorkflowDraft {
	workflow: WorkflowForm;
	// The place of each node the modeller moved, by node id. A node with none is placed
	// by the automatic layout.
	layout: Record<string, FlowPlace>;
	// The version the draft was built on, which Save sends as its If-Match. A workflow
	// that was never saved has none.
	baseVersionId?: string;
}

const PREFIX = "conductor.workflow";

const listeners = new Set<() => void>();
// Parsed drafts by key, kept while the stored text is unchanged, so a reader subscribed
// through useSyncExternalStore sees a stable snapshot.
const parsed = new Map<
	string,
	{ raw: string; draft: WorkflowDraft | undefined }
>();
// Drafts a browser refused to keep. They last until the page closes.
const unstored = new Map<string, WorkflowDraft | undefined>();

export function draftKey(project: string, name: string): string {
	return `${PREFIX}.${project}/${name}`;
}

export function readWorkflowDraft(
	project: string,
	name: string,
): WorkflowDraft | undefined {
	const key = draftKey(project, name);
	if (unstored.has(key)) {
		return unstored.get(key);
	}
	const raw = readRaw(key);
	if (raw === null) {
		parsed.delete(key);
		return undefined;
	}
	const held = parsed.get(key);
	if (held?.raw === raw) {
		return held.draft;
	}
	const draft = parse(raw);
	parsed.set(key, { raw, draft });
	return draft;
}

export function writeWorkflowDraft(
	project: string,
	name: string,
	draft: WorkflowDraft | undefined,
): void {
	const key = draftKey(project, name);
	try {
		if (draft === undefined) {
			globalThis.localStorage?.removeItem(key);
		} else {
			globalThis.localStorage?.setItem(key, JSON.stringify(draft));
		}
		unstored.delete(key);
	} catch {
		// A browser with no storage, or a full one, keeps the draft in memory alone, so
		// the edit stands until the page closes.
		unstored.set(key, draft);
	}
	parsed.delete(key);
	for (const listener of listeners) {
		listener();
	}
}

export function useWorkflowDraft(
	project: string,
	name: string,
): WorkflowDraft | undefined {
	return useSyncExternalStore(
		subscribe,
		() => readWorkflowDraft(project, name),
		() => undefined,
	);
}

export function buildEmptyDraft(name: string): WorkflowDraft {
	return { workflow: { name, variables: [], steps: [] }, layout: {} };
}

// Another tab writes the same storage, and only the browser's own event says so.
function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	const report = (event: StorageEvent) => {
		if (event.key === null || event.key.startsWith(PREFIX)) {
			listener();
		}
	};
	globalThis.addEventListener("storage", report);
	return () => {
		listeners.delete(listener);
		globalThis.removeEventListener("storage", report);
	};
}

function readRaw(key: string): string | null {
	try {
		return globalThis.localStorage?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

function parse(raw: string): WorkflowDraft | undefined {
	try {
		const held: unknown = JSON.parse(raw);
		return isDraft(held) ? held : undefined;
	} catch {
		return undefined;
	}
}

// The kinds `WorkflowNode` tells apart, and the fields that hold nodes of their own. A
// graph is drawn by a switch over the kinds that answers nothing for any other value.
const NODE_KINDS = ["step", "loop_until", "condition", "finished_when"];
const NODE_LISTS = ["body", "then", "otherwise"];

function isDraft(value: unknown): value is WorkflowDraft {
	const held = readObject(value);
	return held !== undefined && isForm(held.workflow) && isObject(held.layout);
}

function isForm(value: unknown): value is WorkflowForm {
	const held = readObject(value);
	return (
		held !== undefined &&
		typeof held.name === "string" &&
		Array.isArray(held.variables) &&
		areNodes(held.steps)
	);
}

function areNodes(value: unknown): boolean {
	return Array.isArray(value) && value.every(isNode);
}

function isNode(value: unknown): boolean {
	const held = readObject(value);
	return (
		held !== undefined &&
		typeof held.kind === "string" &&
		NODE_KINDS.includes(held.kind) &&
		NODE_LISTS.every((name) => held[name] === undefined || areNodes(held[name]))
	);
}

function isObject(value: unknown): boolean {
	return readObject(value) !== undefined;
}

function readObject(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}
