import { getRouteApi } from "@tanstack/react-router";
import { create } from "zustand";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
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
	// The folded frames of each workflow, by `foldsKey`; never part of a draft.
	folds: Folds;
	setFolded: (
		scope: FoldScope,
		ids: readonly string[],
		isFolded: boolean,
	) => void;
	renameFolded: (scope: FoldScope, from: string, to: string) => void;
	// Forgets the folds of frames the workflow no longer holds.
	keepFolded: (scope: FoldScope, ids: readonly string[]) => void;
	// A version's or a run's folds of `from` are dropped, not moved.
	moveFolds: (project: string, from: string, to: string) => void;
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
		setFolded: (scope, ids, isFolded) =>
			change(scope, (held) => {
				const next = new Set(held);
				for (const id of ids)
					if (isFolded) next.add(id);
					else next.delete(id);
				return [...next];
			}),
		renameFolded: (scope, from, to) =>
			change(scope, (held) => held.map((id) => (id === from ? to : id))),
		keepFolded: (scope, ids) =>
			change(scope, (held) => held.filter((id) => ids.includes(id))),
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

export const useIsFolded = (scope: FoldScope, id: string) =>
	useWorkflowFolds((state) => isFoldedIn(state.folds, scope, id));

export const isFoldedIn = (folds: Folds, scope: FoldScope, id: string) =>
	heldIn(folds, foldsKey(scope)).includes(id);
