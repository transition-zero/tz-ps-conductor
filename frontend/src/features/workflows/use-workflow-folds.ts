import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { create } from "zustand";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import { listPathOwners } from "@/features/workflows/run-keys";
import { useWorkflowView } from "@/features/workflows/use-workflow-view";

type Folds = Record<string, string[]>;

// `version` names an earlier version and `run` a run, each viewed read-only, whose
// folds are its own.
export interface FoldScope {
	project: string;
	name: string;
	version?: string;
	run?: string;
}

const foldsKey = ({ project, name, version, run }: FoldScope) =>
	JSON.stringify(
		run !== undefined
			? [project, name, "run", run]
			: version === undefined
				? [project, name]
				: [project, name, version],
	);

const isFoldsKey = (key: string) => {
	try {
		return Array.isArray(JSON.parse(key));
	} catch {
		return false;
	}
};

const isVersionKey = (key: string) => (JSON.parse(key) as string[]).length > 2;

function readStored(): Folds {
	try {
		const text = localStorage.getItem(FOLDS_STORAGE_KEY);
		const held: unknown = text === null ? {} : JSON.parse(text);
		return typeof held === "object" && held !== null && !Array.isArray(held)
			? Object.fromEntries(
					Object.entries(held as Folds).filter(([key]) => isFoldsKey(key)),
				)
			: {};
	} catch {
		return {};
	}
}

// An earlier version's or a run's folds last only the page.
function writeStored(folds: Folds): boolean {
	try {
		const kept = Object.fromEntries(
			Object.entries(folds).filter(([key]) => !isVersionKey(key)),
		);
		localStorage.setItem(FOLDS_STORAGE_KEY, JSON.stringify(kept));
		return true;
	} catch {
		// A browser that will not store them keeps the folds for this page only.
		return false;
	}
}

interface WorkflowFolds {
	// Each workflow's folded frames and, as `open:<path>`, its open calls, by use path
	// and `foldsKey`; never part of a draft. A call starts shut, a frame open.
	folds: Folds;
	setFolded: (
		scope: FoldScope,
		paths: readonly string[],
		isFolded: boolean,
	) => void;
	setOpen: (
		scope: FoldScope,
		paths: readonly string[],
		isOpen: boolean,
	) => void;
	renameFolded: (scope: FoldScope, from: string, to: string) => void;
	// Forgets every entry the canvas no longer draws: `held` lists them as they are stored.
	keepFolded: (scope: FoldScope, held: readonly string[]) => void;
	// A version's or a run's folds of `from` are dropped, not moved.
	moveFolds: (project: string, from: string, to: string) => void;
}

const OPEN = "open:";

export const openEntry = (path: string) => `${OPEN}${path}`;

function toggled(
	held: readonly string[],
	entries: readonly string[],
	isAdded: boolean,
): string[] {
	const next = new Set(held);
	for (const entry of entries)
		if (isAdded) next.add(entry);
		else next.delete(entry);
	return [...next];
}

function renamed(entry: string, from: string, to: string): string {
	const isOpen = entry.startsWith(OPEN);
	const path = (isOpen ? entry.slice(OPEN.length) : entry)
		.split("/")
		.map((part) => (part === from ? to : part))
		.join("/");
	return isOpen ? openEntry(path) : path;
}

const heldIn = (folds: Folds, key: string) =>
	(Object.hasOwn(folds, key) && folds[key]) || [];

/** Which frames of each workflow this viewer has folded, kept in the browser. */
export const useWorkflowFolds = create<WorkflowFolds>()((set) => {
	// The workflows whose folds the browser would not store, so the stored ones are stale.
	const unsaved = new Set<string>();
	const change = (scope: FoldScope, next: (held: string[]) => string[]) =>
		set((state) => {
			const key = foldsKey(scope);
			const held = heldIn(state.folds, key);
			const changed = next(held);
			if (
				changed.length === held.length &&
				changed.every((id, index) => id === held[index])
			)
				return state;
			if (scope.version !== undefined || scope.run !== undefined)
				return { folds: { ...state.folds, [key]: changed } };
			// Another tab may have stored other workflows' folds since this one read them.
			const stored = Object.entries(readStored()).filter(
				([held]) => !unsaved.has(held),
			);
			const folds = {
				...state.folds,
				...Object.fromEntries(stored),
				[key]: changed,
			};
			if (writeStored(folds)) unsaved.clear();
			else unsaved.add(key);
			return { folds };
		});
	return {
		folds: readStored(),
		setFolded: (scope, paths, isFolded) =>
			change(scope, (held) => toggled(held, paths, isFolded)),
		setOpen: (scope, paths, isOpen) =>
			change(scope, (held) => toggled(held, paths.map(openEntry), isOpen)),
		renameFolded: (scope, from, to) =>
			change(scope, (held) => held.map((entry) => renamed(entry, from, to))),
		keepFolded: (scope, kept) =>
			change(scope, (held) => held.filter((entry) => kept.includes(entry))),
		moveFolds: (project, from, to) =>
			set((state) => {
				const fromKey = foldsKey({ project, name: from });
				const isFrom = (key: string) => {
					const [held, name] = JSON.parse(key) as string[];
					return held === project && name === from;
				};
				const stored = Object.entries(readStored()).filter(
					([held]) => !unsaved.has(held),
				);
				const merged = { ...state.folds, ...Object.fromEntries(stored) };
				const moving = heldIn(merged, fromKey);
				const folds = Object.fromEntries([
					...Object.entries(merged).filter(([key]) => !isFrom(key)),
					...(moving.length > 0
						? [[foldsKey({ project, name: to }), moving] as const]
						: []),
				]);
				if (writeStored(folds)) unsaved.clear();
				else {
					unsaved.add(fromKey);
					unsaved.add(foldsKey({ project, name: to }));
				}
				return { folds };
			}),
	};
});

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function useFoldScope(): FoldScope {
	const { project, workflow } = routeApi.useParams();
	const view = useWorkflowView();
	if (view.kind === "version")
		return { project, name: workflow, version: view.versionId };
	if (view.kind === "run") return { project, name: workflow, run: view.runId };
	return { project, name: workflow };
}

export const useIsFolded = (
	scope: FoldScope,
	path: string,
	kind: "frame" | "call" = "frame",
) => useWorkflowFolds((state) => isFoldedIn(state.folds, scope, path, kind));

/** Maps a path to its outermost folded or shut owner, or itself where none is: the node a tree draws for it. */
export function useDrawnPath(
	form: WorkflowForm | null,
): (path: string) => string {
	const scope = useFoldScope();
	const folds = useWorkflowFolds((state) => state.folds);
	return (path) =>
		(form === null
			? undefined
			: listPathOwners(form, path).find((owner) =>
					isFoldedIn(folds, scope, owner.path, owner.isCall ? "call" : "frame"),
				)
		)?.path ?? path;
}

/** Whether the frame at `path` is folded, or the call at `path` shut. */
export const isFoldedIn = (
	folds: Folds,
	scope: FoldScope,
	path: string,
	kind: "frame" | "call" = "frame",
) => {
	const held = heldIn(folds, foldsKey(scope));
	return kind === "call"
		? !held.includes(openEntry(path))
		: held.includes(path);
};

/** Unfolds every frame and opens every call the use `path` is drawn inside. */
export const unfoldPath = (
	scope: FoldScope,
	form: WorkflowForm,
	path: string,
) => unfoldOwners(scope, listPathOwners(form, path));

export function unfoldOwners(
	scope: FoldScope,
	owners: readonly { path: string; isCall: boolean }[],
) {
	const { setFolded, setOpen } = useWorkflowFolds.getState();
	setFolded(
		scope,
		owners.filter((owner) => !owner.isCall).map((owner) => owner.path),
		false,
	);
	setOpen(
		scope,
		owners.filter((owner) => owner.isCall).map((owner) => owner.path),
		true,
	);
}
