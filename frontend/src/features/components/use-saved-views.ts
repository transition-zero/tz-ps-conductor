import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { toast } from "@/ui/toast";

export interface SavedView {
	name: string;
	columns: string[];
}

// By `${framework}:${type}`.
type Views = Record<string, SavedView[]>;

// `unsaved`: this tab holds a change the browser refused, which a re-read would drop.
export const useSavedViews = create<{ views: Views; unsaved: boolean }>()(
	persist(() => ({ views: {} as Views, unsaved: false as boolean }), {
		name: "conductor:column-views",
		version: 1,
		partialize: ({ views }) => ({ views }),
	}),
);

const reread = () => {
	if (!useSavedViews.getState().unsaved)
		void useSavedViews.persist?.rehydrate();
};

// Another tab's save lands here before this tab writes over it.
window.addEventListener("storage", (event) => {
	if (event.key === useSavedViews.persist?.getOptions().name) reread();
});

const NO_VIEWS: readonly SavedView[] = [];

const keyOf = (framework: string, type: string) => `${framework}:${type}`;

// Storage is the browser's to edit, so a hand-edited entry is left out, not trusted.
const valid = (views: unknown): readonly SavedView[] =>
	Array.isArray(views)
		? views.filter(
				(view): view is SavedView =>
					typeof view?.name === "string" &&
					Array.isArray(view.columns) &&
					view.columns.every((column: unknown) => typeof column === "string"),
			)
		: NO_VIEWS;

const own = (views: Views, key: string) =>
	Object.hasOwn(views ?? {}, key) ? valid(views[key]) : NO_VIEWS;

export const sameName = (a: string, b: string) =>
	a.toLocaleLowerCase() === b.toLocaleLowerCase();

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

function write(
	framework: string,
	type: string,
	change: (views: readonly SavedView[]) => SavedView[],
) {
	// Another tab's save may not have reached this one through its storage event yet.
	reread();
	const key = keyOf(framework, type);
	try {
		// A refused write throws after the state is set, so `unsaved` goes in with the change.
		useSavedViews.setState(({ views }) => ({
			views: { ...views, [key]: change(own(views, key)) },
			unsaved: true,
		}));
		useSavedViews.setState({ unsaved: false });
	} catch {
		toast.add({
			title: t`This browser did not save the view.`,
			type: "warning",
		});
	}
}

/** Saves `columns` as `name`, in the place of a view of that name in any case. */
export function saveView(
	framework: string,
	type: string,
	name: string,
	columns: Iterable<string>,
) {
	const view = { name, columns: [...columns] };
	write(framework, type, (views) =>
		views.some((each) => sameName(each.name, name))
			? views.map((each) => (sameName(each.name, name) ? view : each))
			: [...views, view],
	);
}

/** Renames `from` in its place; a different view already named `to` goes. */
export function renameView(
	framework: string,
	type: string,
	from: string,
	to: string,
) {
	write(framework, type, (views) =>
		views.flatMap((each) =>
			each.name === from
				? [{ ...each, name: to }]
				: sameName(each.name, to)
					? []
					: [each],
		),
	);
}

/** Deletes `name`, with an Undo that puts it back in its place while its name is free. */
export function deleteView(framework: string, type: string, name: string) {
	reread();
	const views = own(useSavedViews.getState().views, keyOf(framework, type));
	const index = views.findIndex((each) => each.name === name);
	const view = views[index];
	if (view === undefined) return;
	write(framework, type, (now) => now.filter((each) => each.name !== name));
	const id: string = toast.add({
		title: t`Deleted view ${name}`,
		actionProps: {
			children: t`Undo`,
			onClick: () => {
				toast.close(id);
				reread();
				const now = own(useSavedViews.getState().views, keyOf(framework, type));
				if (now.some((each) => sameName(each.name, name))) {
					toast.add({
						title: t`A view named ${name} exists now, so Undo was not applied.`,
						type: "warning",
					});
					return;
				}
				write(framework, type, (current) => [
					...current.slice(0, index),
					view,
					...current.slice(index),
				]);
			},
		},
	});
}
