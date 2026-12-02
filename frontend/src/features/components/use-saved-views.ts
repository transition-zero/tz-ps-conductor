import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { create } from "zustand";
import {
	type PersistStorage,
	persist,
	type StorageValue,
} from "zustand/middleware";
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
	setItem: (_, value) => {
		if (isNewer(readStored()))
			throw new Error("A newer version of the app stored these views.");
		localStorage.setItem(NAME, JSON.stringify(value));
	},
	removeItem: () => localStorage.removeItem(NAME),
};

// `stored`: what storage holds as last read, with this tab's own writes. `unsaved`: the
// scopes this tab changed that the browser refused, shown here over `stored` while
// storage still holds `base` for them.
interface State {
	stored: Views;
	unsaved: Record<string, { views: SavedView[]; base: string }>;
}

const baseOf = (views: Views, key: string) =>
	JSON.stringify(Object.hasOwn(views, key) ? views[key] : null);

// Set while another tab's clear or removal of the views is read, which keeps nothing
// this tab could not store.
let cleared = false;

export const useSavedViews = create<State>()(
	persist(() => ({ stored: {}, unsaved: {} }) as State, {
		name: NAME,
		version: VERSION,
		storage,
		partialize: ({ stored }) => ({ views: stored }),
		merge: (persisted, current) => {
			const views = (persisted as { views?: unknown } | undefined)?.views;
			const stored =
				typeof views === "object" && views !== null ? (views as Views) : {};
			const unsaved = cleared
				? {}
				: Object.fromEntries(
						Object.entries(current.unsaved).filter(
							([key, { base }]) => baseOf(stored, key) === base,
						),
					);
			return { ...current, stored, unsaved };
		},
	}),
);

// Rehydration from localStorage runs synchronously, so the state read after it is fresh.
const reread = () => {
	void useSavedViews.persist?.rehydrate();
	return useSavedViews.getState();
};

// Another tab's save lands here before this tab writes over it; a null key is a clear.
window.addEventListener("storage", (event) => {
	if (event.key !== NAME && event.key !== null) return;
	cleared = event.newValue === null;
	reread();
	cleared = false;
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

const shown = ({ stored, unsaved }: State, key: string) =>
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

/** The views saved in this browser for a framework's component type, in the order saved. */
export function useTypeViews(
	framework: string,
	type: string,
): readonly SavedView[] {
	const stored = useSavedViews((state) => state.stored);
	const unsaved = useSavedViews((state) => state.unsaved);
	return useMemo(
		() => shown({ stored, unsaved }, keyOf(framework, type)),
		[stored, unsaved, framework, type],
	);
}

// What storage holds now: another tab's save may not have reached this one yet.
const fresh = (key: string) => shown(reread(), key);

// Writes the one scope over the others as storage holds them, never another scope this
// tab could not store; answers whether storage took it.
function write(key: string, views: SavedView[]): boolean {
	const { stored, unsaved } = useSavedViews.getState();
	try {
		// A refused write throws after the state is set, so the change is kept unsaved in
		// the same, single write. Once storage takes it, the next read finds `base` gone.
		useSavedViews.setState({
			stored: { ...stored, [key]: views },
			unsaved: { ...unsaved, [key]: { views, base: baseOf(stored, key) } },
		});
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
 * no longer as it was, as another tab deleted, renamed or replaced it, nothing changes.
 */
export function renameView(
	framework: string,
	type: string,
	from: SavedView,
	to: string,
	replacing?: SavedView,
): SavedView | undefined {
	const key = keyOf(framework, type);
	const views = fresh(key);
	const source = views.find((each) => sameView(each, from));
	if (source === undefined) {
		toast.add({
			title: t`${from.name} no longer exists, so it was not renamed.`,
			type: "warning",
		});
		return undefined;
	}
	const other = views.find(
		(each) => each !== source && sameName(each.name, to),
	);
	if (other !== undefined && !sameView(other, replacing)) return other;
	write(
		key,
		views.flatMap((each) =>
			each === other ? [] : each === source ? [{ ...each, name: to }] : [each],
		),
	);
	return undefined;
}

/**
 * Deletes `name`, with an Undo that puts it back before the view that followed it, or
 * after the one before it, while its name is free.
 */
export function deleteView(framework: string, type: string, name: string) {
	const key = keyOf(framework, type);
	const views = fresh(key);
	const index = views.findIndex((each) => each.name === name);
	const view = views[index];
	if (view === undefined) return;
	const deleted = write(
		key,
		views.filter((each) => each !== view),
	);
	if (!deleted) return;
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
				write(key, [...now.slice(0, place), view, ...now.slice(place)]);
			},
		},
	});
}
