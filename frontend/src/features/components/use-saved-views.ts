import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { create } from "zustand";
import {
	type PersistStorage,
	persist,
	type StorageValue,
} from "zustand/middleware";
import type { UsageGrid } from "@/features/product-tips/grid-usage";
import { track } from "@/features/product-tips/track";
import { toast } from "@/ui/toast";

export interface SavedView {
	name: string;
	columns: string[];
}

type Views = Record<string, SavedView[]>;

interface Persisted {
	views: Views;
}

const NAME = "conductor:column-views";
const VERSION = 1;

function readStored(): StorageValue<Persisted> | null {
	const text = localStorage.getItem(NAME);
	if (text === null) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

const isNewer = (stored: StorageValue<Persisted> | null) =>
	typeof stored?.version === "number" && stored.version > VERSION;

// localStorage is reached on each call, not once, so storage blocked when the module
// loads refuses each write as a full one does. A newer app's views are read as none and
// never written over: this one cannot read them.
const storage: PersistStorage<Persisted> = {
	getItem: () => {
		try {
			const stored = readStored();
			return isNewer(stored) ? null : stored;
		} catch {
			return null;
		}
	},
	// A read storage refuses leaves a newer app's views unknown, so its error refuses
	// the write too.
	setItem: (_, value) => {
		if (isNewer(readStored()))
			throw new Error("A newer version of the app stored these views.");
		localStorage.setItem(NAME, JSON.stringify(value));
	},
	removeItem: () => localStorage.removeItem(NAME),
};

const baseOf = (views: Views, key: string) =>
	JSON.stringify(Object.hasOwn(views, key) ? views[key] : null);

// What storage holds as last read, with this tab's own writes.
export const useSavedViews = create<{ stored: Views }>()(
	persist(() => ({ stored: {} as Views }), {
		name: NAME,
		version: VERSION,
		storage,
		partialize: ({ stored }) => ({ views: stored }),
		merge: (persisted, current) => {
			const views = (persisted as { views?: unknown } | undefined)?.views;
			return {
				...current,
				stored:
					typeof views === "object" && views !== null ? (views as Views) : {},
			};
		},
	}),
);

// The scopes this tab changed that the browser refused, shown here over `stored` while
// storage still holds `base` for them. Kept out of the persisted state, so recording one
// is no write.
const useUnsaved = create<Record<string, { views: SavedView[]; base: string }>>(
	() => ({}),
);

// Rehydration from localStorage runs synchronously, so the state read after it is fresh.
// `cleared`: another tab cleared or removed the views, which keeps nothing unsaved.
const reread = (cleared = false) => {
	void useSavedViews.persist?.rehydrate();
	const { stored } = useSavedViews.getState();
	const unsaved = useUnsaved.getState();
	const kept = Object.entries(unsaved).filter(
		([key, { base }]) => !cleared && baseOf(stored, key) === base,
	);
	if (kept.length < Object.keys(unsaved).length)
		useUnsaved.setState(Object.fromEntries(kept), true);
	return stored;
};

// Another tab's save lands here before this tab writes over it; a null key is a clear.
window.addEventListener("storage", (event) => {
	let local: Storage;
	try {
		local = localStorage;
	} catch {
		// Blocked storage holds no views of this tab's to read again.
		return;
	}
	if (event.storageArea === local && (event.key === NAME || event.key === null))
		reread(event.newValue === null);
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

const shown = (
	stored: Views,
	unsaved: ReturnType<typeof useUnsaved.getState>,
	key: string,
) =>
	Object.hasOwn(unsaved, key)
		? valid(unsaved[key]?.views)
		: Object.hasOwn(stored, key)
			? valid(stored[key])
			: NO_VIEWS;

const sameView = (a: SavedView, b: SavedView | undefined) =>
	b !== undefined &&
	a.name === b.name &&
	a.columns.length === b.columns.length &&
	a.columns.every((column, index) => column === b.columns[index]);

/** In the order saved. */
export function useTypeViews(
	framework: string,
	type: string,
): readonly SavedView[] {
	const stored = useSavedViews((state) => state.stored);
	const unsaved = useUnsaved();
	return useMemo(
		() => shown(stored, unsaved, keyOf(framework, type)),
		[stored, unsaved, framework, type],
	);
}

// What storage holds now: another tab's save may not have reached this one yet.
const fresh = (key: string) => shown(reread(), useUnsaved.getState(), key);

// Writes the one scope over the others as storage holds them, never another scope this
// tab could not store; answers whether storage took it. A refusal is told by a toast
// unless `quiet`.
function write(key: string, views: SavedView[], quiet = false): boolean {
	const { stored } = useSavedViews.getState();
	try {
		useSavedViews.setState({ stored: { ...stored, [key]: views } });
	} catch {
		// The change is set in memory before storage refuses it. Reading storage again
		// puts memory back without writing what it read.
		reread();
		useUnsaved.setState({ [key]: { views, base: baseOf(stored, key) } });
		if (!quiet)
			toast.add({
				title: t`This browser did not save the view.`,
				type: "warning",
			});
		return false;
	}
	const { [key]: was, ...rest } = useUnsaved.getState();
	if (was !== undefined) useUnsaved.setState(rest, true);
	return true;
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
	grid?: UsageGrid,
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
	if (saved) {
		toast.add({ title: t`Saved view ${name}` });
		if (grid !== undefined)
			track("saved_view_changed", { grid, action: "saved" });
	}
	return undefined;
}

/**
 * Replaces each of the type's views with what `rewrite` makes of it, or drops it where
 * that is undefined, without a word if storage refuses. `rewrite` answers its argument
 * itself where nothing changes.
 */
export function rewriteViews(
	framework: string,
	type: string,
	rewrite: (view: SavedView) => SavedView | undefined,
) {
	const key = keyOf(framework, type);
	const views = fresh(key);
	const kept = views.flatMap((view) => rewrite(view) ?? []);
	if (
		kept.length !== views.length ||
		kept.some((view) => !views.includes(view))
	)
		write(key, kept, true);
}

/**
 * Renames `from` in its place, dropping another view named `to` once `replacing` is that
 * view as storage holds it now; otherwise answers the view to ask about. Where `from` is
 * no longer as it was, as another tab deleted, renamed or replaced it, nothing changes.
 */
export function renameView(
	framework: string,
	type: string,
	from: SavedView,
	to: string,
	replacing?: SavedView,
	grid?: UsageGrid,
): SavedView | undefined {
	const key = keyOf(framework, type);
	const views = fresh(key);
	const source = views.find((each) => sameView(each, from));
	if (source === undefined) {
		const { name } = from;
		toast.add({
			title: t`${name} no longer exists, so it was not renamed.`,
			type: "warning",
		});
		return undefined;
	}
	const other = views.find(
		(each) => each !== source && sameName(each.name, to),
	);
	if (other !== undefined && !sameView(other, replacing)) return other;
	const renamed = write(
		key,
		views.flatMap((each) =>
			each === other ? [] : each === source ? [{ ...each, name: to }] : [each],
		),
	);
	if (renamed && grid !== undefined)
		track("saved_view_changed", { grid, action: "renamed" });
	return undefined;
}

/**
 * Deletes `shown` where storage still holds it as it was shown, with an Undo that puts it
 * back before the view that followed it, or after the one before it, while its name is
 * free.
 */
export function deleteView(
	framework: string,
	type: string,
	shown: SavedView,
	grid?: UsageGrid,
) {
	const key = keyOf(framework, type);
	const views = fresh(key);
	const index = views.findIndex((each) => sameView(each, shown));
	const view = views[index];
	const { name } = shown;
	if (view === undefined) {
		toast.add({
			title: t`${name} no longer exists, so it was not deleted.`,
			type: "warning",
		});
		return;
	}
	const deleted = write(
		key,
		views.filter((each) => each !== view),
	);
	if (!deleted) return;
	if (grid !== undefined)
		track("saved_view_changed", { grid, action: "deleted" });
	const before = views[index - 1]?.name;
	const after = views[index + 1]?.name;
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
				const at = (neighbour: string | undefined) =>
					neighbour === undefined
						? -1
						: now.findIndex((each) => sameName(each.name, neighbour));
				const next = at(after);
				const place =
					next >= 0 ? next : at(before) >= 0 ? at(before) + 1 : now.length;
				const undone = write(key, [
					...now.slice(0, place),
					view,
					...now.slice(place),
				]);
				if (undone && grid !== undefined)
					track("saved_view_changed", { grid, action: "delete_undone" });
			},
		},
	});
}
