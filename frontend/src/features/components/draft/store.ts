import { toast } from "sonner";
import {
	type Draft,
	type DraftEntry,
	type EntryKey,
	emptyDraft,
} from "./draft";

export const draftKey = (project: string, network: string) =>
	`composer.draft.${project}/${network}`;

const listeners = new Set<() => void>();
// Parsed drafts by key, reused while the stored text is unchanged, so a reader
// subscribed through useSyncExternalStore sees a stable snapshot.
const parsed = new Map<string, { raw: string; draft: Draft | undefined }>();
// Drafts written while storage refused them; they last until the page closes.
const unstored = new Map<string, Draft | undefined>();
const revisions = new Map<string, number>();
let warned = false;

const bump = (key: string) => revisions.set(key, (revisions.get(key) ?? 0) + 1);

// Changes on every write, even one that leaves the draft as it was, so a caller can
// tell its own write from a later one.
export const draftRevision = (project: string, network: string): number =>
	revisions.get(draftKey(project, network)) ?? 0;

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKey(value: unknown): value is Record<string, unknown> & EntryKey {
	return (
		isObject(value) &&
		typeof value.type === "string" &&
		typeof value.name === "string"
	);
}

function isEntry(value: unknown): value is DraftEntry {
	if (!isKey(value)) {
		return false;
	}
	switch (value.op) {
		case "create":
			return isObject(value.body);
		case "update":
			return isObject(value.patch) && isObject(value.before);
		case "delete":
			return (
				typeof value.cascade === "boolean" &&
				Array.isArray(value.referrers) &&
				value.referrers.every(isKey)
			);
		default:
			return false;
	}
}

function parse(raw: string): Draft | undefined {
	try {
		const value = JSON.parse(raw) as Partial<Draft> | null;
		return typeof value?.baseVersion === "string" &&
			Array.isArray(value.entries) &&
			value.entries.every(isEntry)
			? { baseVersion: value.baseVersion, entries: value.entries }
			: undefined;
	} catch {
		return undefined;
	}
}

export function readDraft(project: string, network: string): Draft | undefined {
	const key = draftKey(project, network);
	if (unstored.has(key)) {
		return unstored.get(key);
	}
	let raw: string | null;
	try {
		raw = localStorage.getItem(key);
	} catch {
		return undefined;
	}
	if (raw === null) {
		return undefined;
	}
	const cached = parsed.get(key);
	if (cached?.raw === raw) {
		return cached.draft;
	}
	const draft = parse(raw);
	parsed.set(key, { raw, draft });
	return draft;
}

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

export function writeDraft(
	project: string,
	network: string,
	draft: Draft | undefined,
): void {
	const key = draftKey(project, network);
	const kept =
		draft === undefined || draft.entries.length === 0 ? undefined : draft;
	try {
		if (kept === undefined) {
			localStorage.removeItem(key);
		} else {
			localStorage.setItem(key, JSON.stringify(kept));
		}
		unstored.delete(key);
	} catch {
		unstored.set(key, kept);
		warnUnstored();
	}
	bump(key);
	notify();
}

function warnUnstored() {
	if (warned) {
		return;
	}
	warned = true;
	toast.warning("This browser would not store your draft.", {
		description:
			"It is kept in this tab only and will be lost if the page reloads. Save it soon.",
	});
}

// A page load starts with every draft in storage; tests call this between them.
export function forgetUnstoredDrafts(): void {
	unstored.clear();
	parsed.clear();
	warned = false;
}

function onStorage(event: StorageEvent) {
	if (event.key === null) {
		for (const key of revisions.keys()) {
			bump(key);
		}
		notify();
	} else if (event.key.startsWith("composer.draft.")) {
		bump(event.key);
		notify();
	}
}

export function subscribeDrafts(listener: () => void): () => void {
	if (listeners.size === 0) {
		window.addEventListener("storage", onStorage);
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) {
			window.removeEventListener("storage", onStorage);
		}
	};
}

// A draft started here holds `baseVersion`; one already kept holds its own.
export function updateDraft(
	project: string,
	network: string,
	baseVersion: string,
	change: (draft: Draft) => Draft,
): void {
	writeDraft(
		project,
		network,
		change(readDraft(project, network) ?? emptyDraft(baseVersion)),
	);
}
