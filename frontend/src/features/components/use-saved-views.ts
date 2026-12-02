import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { toast } from "@/ui/toast";

export interface SavedView {
	name: string;
	columns: string[];
}

type Views = Record<string, SavedView[]>;

const NAME = "conductor:column-views";

// `unsaved`: the scopes this tab changed and the browser refused to store, which a re-read
// keeps over what storage holds.
export const useSavedViews = create<{ views: Views; unsaved: Views }>()(
	persist(() => ({ views: {} as Views, unsaved: {} as Views }), {
		name: NAME,
		version: 1,
		partialize: ({ views }) => ({ views }),
		// Nothing stored, as after another tab cleared storage, reads as no views.
		merge: (persisted, current) => {
			const stored = (persisted as { views?: unknown } | undefined)?.views;
			return {
				...current,
				views: {
					...(typeof stored === "object" && stored !== null
						? (stored as Views)
						: {}),
					...current.unsaved,
				},
			};
		},
	}),
);

// Rehydration from localStorage runs synchronously, so the state read after it is fresh.
const reread = () => {
	void useSavedViews.persist?.rehydrate();
	return useSavedViews.getState().views;
};

// Another tab's save lands here before this tab writes over it; a null key is a clear.
window.addEventListener("storage", (event) => {
	if (event.key === NAME || event.key === null) reread();
});

const NO_VIEWS: readonly SavedView[] = [];

const keyOf = (framework: string, type: string) => `${framework}:${type}`;

// `toLowerCase`, not `toLocaleLowerCase`, so a name matches the same way in every locale.
export const sameName = (a: string, b: string) =>
	a.toLowerCase() === b.toLowerCase();

// Storage is the browser's to edit, so a hand-edited entry is left out, not trusted, and of
// two names alike but for case the first is kept.
function valid(views: unknown): readonly SavedView[] {
	if (!Array.isArray(views)) return NO_VIEWS;
	const kept: SavedView[] = [];
	for (const view of views)
		if (
			typeof view?.name === "string" &&
			view.name.trim() !== "" &&
			Array.isArray(view.columns) &&
			view.columns.every((column: unknown) => typeof column === "string") &&
			!kept.some((each) => sameName(each.name, view.name))
		)
			kept.push(view);
	return kept;
}

const own = (views: Views, key: string) =>
	Object.hasOwn(views ?? {}, key) ? valid(views[key]) : NO_VIEWS;

const sameView = (a: SavedView, b: SavedView | undefined) =>
	b !== undefined &&
	a.name === b.name &&
	a.columns.length === b.columns.length &&
	a.columns.every((column, index) => column === b.columns[index]);

/** The views saved in this browser for a framework's component type, in the order saved. */
export function useTypeViews(
	framework: string,
	type: string,
): readonly SavedView[] {
	const views = useSavedViews((state) => state.views);
	return useMemo(
		() => own(views, keyOf(framework, type)),
		[views, framework, type],
	);
}

// What storage holds now: another tab's save may not have reached this one yet.
const fresh = (key: string) => own(reread(), key);

// Writes the one scope over the others as freshly read; answers whether storage took it.
function write(key: string, views: SavedView[]): boolean {
	try {
		// A refused write throws after the state is set, so `unsaved` goes in with the change.
		useSavedViews.setState((state) => ({
			views: { ...state.views, [key]: views },
			unsaved: { ...state.unsaved, [key]: views },
		}));
		useSavedViews.setState({ unsaved: {} });
		return true;
	} catch {
		toast.add({
			title: t`This browser did not save the view.`,
			type: "warning",
		});
		return false;
	}
}

/**
 * Saves `columns` as `name`, in the place of a view of that name in any case once
 * `replacing` is that view as storage holds it now; otherwise answers the view to ask about.
 */
export function saveView(
	framework: string,
	type: string,
	name: string,
	columns: Iterable<string>,
	replacing?: SavedView,
): SavedView | undefined {
	const key = keyOf(framework, type);
	const views = fresh(key);
	const other = views.find((each) => sameName(each.name, name));
	if (other !== undefined && !sameView(other, replacing)) return other;
	const view = { name, columns: [...columns] };
	const saved = write(
		key,
		other === undefined
			? [...views, view]
			: views.map((each) => (each === other ? view : each)),
	);
	if (saved) toast.add({ title: t`Saved view ${name}` });
	return undefined;
}

/**
 * Renames `from` in its place, dropping another view named `to` once `replacing` is that
 * view as storage holds it now; otherwise answers the view to ask about. Where `from` is
 * gone, as another tab deleted or renamed it, nothing changes.
 */
export function renameView(
	framework: string,
	type: string,
	from: string,
	to: string,
	replacing?: SavedView,
): SavedView | undefined {
	const key = keyOf(framework, type);
	const views = fresh(key);
	if (!views.some((each) => each.name === from)) {
		toast.add({
			title: t`${from} no longer exists, so it was not renamed.`,
			type: "warning",
		});
		return undefined;
	}
	const other = views.find(
		(each) => each.name !== from && sameName(each.name, to),
	);
	if (other !== undefined && !sameView(other, replacing)) return other;
	write(
		key,
		views.flatMap((each) =>
			each === other
				? []
				: each.name === from
					? [{ ...each, name: to }]
					: [each],
		),
	);
	return undefined;
}

/** Deletes `name`, with an Undo that puts it back in its place while its name is free. */
export function deleteView(framework: string, type: string, name: string) {
	const key = keyOf(framework, type);
	const views = fresh(key);
	const index = views.findIndex((each) => each.name === name);
	const view = views[index];
	if (view === undefined) return;
	write(
		key,
		views.filter((each) => each !== view),
	);
	const id: string = toast.add({
		title: t`Deleted view ${name}`,
		actionProps: {
			children: t`Undo`,
			onClick: () => {
				toast.close(id);
				const now = fresh(key);
				if (now.some((each) => sameName(each.name, name))) {
					toast.add({
						title: t`A view named ${name} exists now, so Undo was not applied.`,
						type: "warning",
					});
					return;
				}
				write(key, [...now.slice(0, index), view, ...now.slice(index)]);
			},
		},
	});
}
