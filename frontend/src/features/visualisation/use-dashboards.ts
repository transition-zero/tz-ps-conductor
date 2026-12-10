import { t } from "@lingui/core/macro";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StartingViewPage } from "@tz-ps-conductor/sdk/generated/model";
import {
	getListFrameworkStartingViewsQueryKey,
	getListFrameworkStartingViewsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	createNetworkView,
	deleteNetworkView,
	getListNetworkViewsQueryKey,
	getNetworkView,
	reorderNetworkViews,
	writeNetworkView,
} from "@tz-ps-conductor/sdk/generated/views/views";
import { useMemo } from "react";
import { create } from "zustand";
import { SAVE_PAUSE } from "@/features/visualisation/constants";
import {
	type DashboardList,
	dashboardsQueryOptions,
} from "@/features/visualisation/dashboards";
import type { Card, Dashboard } from "@/features/visualisation/model";
import { holdsDefault, writeView } from "@/features/visualisation/saved-views";
import {
	readStartingViews,
	readView,
	startingCards,
} from "@/features/visualisation/views";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

/**
 * A dashboard this browser changed and the server has not yet taken: `conflict` after a
 * 412, when nothing more is sent until the person chooses, and `failed` after any other
 * refusal.
 */
interface Unsaved {
	draft: Dashboard;
	state: "waiting" | "saving" | "conflict" | "failed";
	// Which 412 the conflict is, so Overwrite answers only the one it was asked about.
	conflict?: number;
}

const unfinished = (card: Card) =>
	card.kind === "metric" &&
	card.source.kind === "formula" &&
	card.source.value.expression === "";
// The tab order's write queue; no view has an empty id.
const ORDER = "";

export const useDashboardSaves = create<{ unsaved: Record<string, Unsaved> }>()(
	() => ({ unsaved: {} }),
);

let conflicts = 0;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
// Each dashboard's writes, run one after another, so each sends the revision the one
// before answered: two writes on one revision would refuse the second.
const queues = new Map<string, Promise<void>>();
// A network's starting views being written, which every change waits out.
const storing = new Map<string, Promise<void>>();
// A network's starting views a write has set out to make and not yet made.
const pending = new Map<string, Set<string>>();

// A starting view not yet saved: the server gives every view it holds a revision.
const unstored = ({ revision }: Dashboard) => revision === "";

const ifMatch = ({ revision }: Dashboard) => ({
	headers: { "If-Match": `"${revision}"` },
});

/** A network's dashboards, read and written: every change shows at once and saves after. */
export function dashboardActions(
	queryClient: QueryClient,
	project: string,
	name: string,
	framework: string,
	period: readonly string[],
) {
	const keyOf = (id: string) => JSON.stringify([project, name, id]);
	const listKey = getListNetworkViewsQueryKey(project, name);
	const starting = () =>
		readStartingViews(
			queryClient.getQueryData<StartingViewPage>(
				getListFrameworkStartingViewsQueryKey(framework),
			)?.items ?? [],
		);
	const stored = () => queryClient.getQueryData<DashboardList>(listKey)?.items;
	// A network that has saved nothing shows the starting views, unsaved.
	const served = () => (stored()?.length === 0 ? starting() : (stored() ?? []));
	const serve = (change: (items: Dashboard[]) => Dashboard[]) =>
		queryClient.setQueryData<DashboardList>(
			listKey,
			(page) => page && { items: change(page.items) },
		);
	// A starting view's id, once it is saved, names the view saved from it.
	const real = (id: string) => {
		const items = served();
		return items.some((each) => each.id === id)
			? id
			: (items.find((each) => each.layout === id)?.id ?? id);
	};
	const unsavedOf = (id: string) =>
		useDashboardSaves.getState().unsaved[keyOf(id)];
	const hold = (id: string, unsaved: Unsaved | undefined) =>
		useDashboardSaves.setState(({ unsaved: all }) => {
			const { [keyOf(id)]: _, ...rest } = all;
			return { unsaved: unsaved ? { ...rest, [keyOf(id)]: unsaved } : rest };
		});
	const viewOf = (id: string) =>
		unsavedOf(id)?.draft ?? served().find((each) => each.id === id);
	const queued = <T>(id: string, write: () => Promise<T>): Promise<T> => {
		const key = keyOf(id);
		const run = (queues.get(key) ?? Promise.resolve()).then(write);
		const tail = run.then(
			() => {},
			() => {},
		);
		queues.set(key, tail);
		void tail.then(() => {
			if (queues.get(key) === tail) queues.delete(key);
		});
		return run;
	};

	/**
	 * Writes the starting views not yet saved, in order. Each takes its place in the list
	 * as it is made, with any change made to it, so a write refused part way loses nothing
	 * and the next one makes only what is still missing.
	 */
	function store(): Promise<void> {
		const key = JSON.stringify([project, name]);
		const flying = storing.get(key);
		if (flying) return flying;
		const shown = served();
		const owed = pending.get(key) ?? new Set();
		// A list read since may have dropped a starting view still to be made.
		const missing = [
			...shown.filter(unstored),
			...starting().filter(
				(view) =>
					(owed.has(view.id) || unsavedOf(view.id) !== undefined) &&
					!shown.some((each) => each.id === view.id || each.layout === view.id),
			),
		];
		if (missing.length === 0) return Promise.resolve();
		for (const view of missing) owed.add(view.id);
		pending.set(key, owed);
		const moved: string[] = [];
		const flight = (async () => {
			try {
				for (const view of missing) {
					const saved = {
						...readView(
							await createNetworkView(project, name, writeView(view, period)),
						),
						cards: view.cards,
					};
					owed.delete(view.id);
					// A read of the list since may hold the view already, or lack the rest.
					serve((items) => {
						const placed = (items.length === 0 ? shown : items).map((each) =>
							each.id === view.id ? saved : each,
						);
						return placed.some((each) => each.id === saved.id)
							? placed
							: [...placed, saved];
					});
					const now = unsavedOf(view.id);
					if (now === undefined) continue;
					hold(view.id, undefined);
					hold(saved.id, {
						draft: { ...now.draft, id: saved.id, revision: saved.revision },
						state: "waiting",
					});
					moved.push(saved.id);
				}
			} finally {
				storing.delete(key);
				for (const id of moved) wait(id, 0);
			}
		})();
		storing.set(key, flight);
		return flight;
	}
	const wait = (id: string, pause = SAVE_PAUSE) => {
		clearTimeout(timers.get(keyOf(id)));
		timers.set(
			keyOf(id),
			setTimeout(() => void save(id), pause),
		);
	};

	// What the server stored takes the place of what it held; a change made while the
	// save was in flight stays unsaved, on the revision the save answered.
	const landed = (id: string, sent: Dashboard, stored: Dashboard) => {
		// The cards sent, not their echo, so each keeps the settings read from it.
		serve((items) =>
			items.map((each) =>
				each.id === id ? { ...stored, cards: sent.cards } : each,
			),
		);
		const now = unsavedOf(id);
		if (now === undefined || now.draft === sent) {
			hold(id, undefined);
			return;
		}
		hold(id, {
			draft: {
				...now.draft,
				name: now.draft.name === sent.name ? stored.name : now.draft.name,
				revision: stored.revision,
			},
			state: "waiting",
		});
		wait(id, 0);
	};

	const refused = (id: string, error: unknown) => {
		const now = unsavedOf(id);
		if (now === undefined) return;
		if (error instanceof ApiError && error.status === 412) {
			hold(id, { ...now, state: "conflict", conflict: ++conflicts });
			return;
		}
		hold(id, { ...now, state: "failed" });
		const toastId: string = toast.add({
			title: t`The dashboard was not saved`,
			description: problemOf(error)?.detail,
			type: "error",
			actionProps: {
				children: t`Try again`,
				onClick: () => {
					toast.close(toastId);
					void save(id);
				},
			},
		});
	};

	// Sends a dashboard's unsaved change as it stands when its turn comes.
	const put = (id: string) =>
		queued(id, async () => {
			await store();
			if (real(id) !== id) return;
			const now = unsavedOf(id);
			if (now === undefined || now.state === "conflict") return;
			// The server refuses an empty formula; the change goes once a value is picked.
			if (now.draft.cards.some(unfinished)) return;
			hold(id, { draft: now.draft, state: "saving" });
			landed(
				id,
				now.draft,
				readView(
					await writeNetworkView(
						project,
						name,
						id,
						writeView(now.draft, period),
						ifMatch(now.draft),
					),
				),
			);
		});

	function save(id: string) {
		clearTimeout(timers.get(keyOf(id)));
		return put(id).catch((error: unknown) => refused(id, error));
	}

	// A change left waiting when a write that cleared its timer is refused.
	const resume = (id: string) => {
		if (unsavedOf(id)?.state === "waiting") wait(id);
	};

	async function reorder(order: readonly string[]) {
		await store();
		const ids = order.map(real);
		const before = served().map((each) => each.id);
		serve((items) =>
			ids.flatMap((id) => items.find((each) => each.id === id) ?? []),
		);
		try {
			await queued(ORDER, () => reorderNetworkViews(project, name, { ids }));
		} catch (error) {
			// The order alone goes back: a save may have moved a view on since.
			serve((items) => [
				...before.flatMap((id) => items.find((each) => each.id === id) ?? []),
				...items.filter((each) => !before.includes(each.id)),
			]);
			throw error;
		}
	}

	/**
	 * Shows the name at once and saves it, with any change to the cards, after the writes
	 * before it. Rejects only where the name is taken; on any other refusal the old name
	 * comes back with a toast.
	 */
	async function rename(shown: string, next: string): Promise<void> {
		await store();
		const id = real(shown);
		const view = viewOf(id);
		const state = unsavedOf(id)?.state;
		if (view === undefined || state === "conflict") return;
		clearTimeout(timers.get(keyOf(id)));
		hold(id, {
			draft: { ...view, name: next },
			state: state === "saving" ? "saving" : "waiting",
		});
		try {
			await put(id);
		} catch (error) {
			if (error instanceof ApiError && error.status === 412) {
				refused(id, error);
				return;
			}
			const now = unsavedOf(id);
			if (now) {
				const draft = { ...now.draft, name: view.name };
				const held = served().find((each) => each.id === id);
				hold(
					id,
					draft.cards === held?.cards ? undefined : { draft, state: "waiting" },
				);
				resume(id);
			}
			if (problemOf(error)?.type === "/problems/view-exists") throw error;
			const toastId: string = toast.add({
				title: t`The dashboard was not saved`,
				description: problemOf(error)?.detail,
				type: "error",
				actionProps: {
					children: t`Try again`,
					onClick: () => {
						toast.close(toastId);
						void rename(id, next);
					},
				},
			});
		}
	}

	return {
		/** Changes a dashboard's cards on screen now, and saves once the changes pause. */
		change(shown: string, change: (cards: readonly Card[]) => Card[]) {
			const id = real(shown);
			const view = viewOf(id);
			if (view === undefined) return;
			const held = unsavedOf(id);
			const state = held?.state;
			hold(id, {
				...held,
				draft: { ...view, cards: change(view.cards) },
				state: state === "conflict" || state === "saving" ? state : "waiting",
			});
			if (state !== "conflict" && state !== "saving") wait(id);
		},

		/** Links or unlinks a dashboard's timelines, and saves it as a change of cards is. */
		setLinkTimelines(shown: string, linked: boolean) {
			const id = real(shown);
			const view = viewOf(id);
			if (view === undefined) return;
			const held = unsavedOf(id);
			const state = held?.state;
			hold(id, {
				...held,
				draft: { ...view, link_timelines: linked },
				state: state === "conflict" || state === "saving" ? state : "waiting",
			});
			if (state !== "conflict" && state !== "saving") wait(id);
		},

		/** Drops this browser's unsaved changes for the server's copy. */
		reload(id: string) {
			hold(id, undefined);
			return queryClient.invalidateQueries({ queryKey: listKey });
		},

		/** Saves this browser's copy over the one the server holds now. */
		async overwrite(id: string) {
			const asked = unsavedOf(id);
			if (asked?.state !== "conflict") return;
			try {
				const { revision } = await getNetworkView(project, name, id);
				// The change as it stands now: it may have grown, or Reload dropped it.
				const now = unsavedOf(id);
				if (now?.state !== "conflict" || now.conflict !== asked.conflict)
					return;
				hold(id, { draft: { ...now.draft, revision }, state: "waiting" });
				await save(id);
			} catch (error) {
				const now = unsavedOf(id);
				if (now?.state !== "conflict" || now.conflict !== asked.conflict)
					return;
				refused(id, error);
			}
		},

		rename,

		/**
		 * Adds a dashboard after the others; `at` then moves it back to that place among
		 * them all, shown or hidden, or says it stayed at the end.
		 */
		async add(
			named: string,
			cards: readonly Card[],
			{
				at,
				needsResults = false,
				layout = null,
			}: { at?: number; needsResults?: boolean; layout?: string | null } = {},
		) {
			await store();
			const sent = {
				name: named,
				cards: [...cards],
				needs_results: needsResults,
				layout,
			};
			const created = {
				...readView(
					await createNetworkView(project, name, writeView(sent, period)),
				),
				cards: sent.cards,
			};
			serve((items) => [...items, created]);
			if (at !== undefined && at < served().length - 1) {
				const ids = served()
					.map((each) => each.id)
					.filter((each) => each !== created.id);
				ids.splice(at, 0, created.id);
				await reorder(ids).catch((error: unknown) =>
					toast.add({
						title: t`The dashboard was not put back in its place`,
						description: problemOf(error)?.detail,
						type: "error",
					}),
				);
			}
			return created;
		},

		reorder,

		/** Whether "Restore default" would change a view made from a starting one. */
		canRestore(view: Dashboard) {
			const cards = startingCards(starting(), view.layout);
			return cards !== undefined && !holdsDefault(view.cards, cards);
		},

		/** Puts back the cards of the starting view of this view's layout. */
		async restoreDefault(shown: string) {
			await store();
			const id = real(shown);
			const view = viewOf(id);
			if (view === undefined) return;
			clearTimeout(timers.get(keyOf(id)));
			try {
				await queued(id, async () => {
					const { items } = await queryClient.fetchQuery(
						getListFrameworkStartingViewsQueryOptions(framework),
					);
					const cards = startingCards(readStartingViews(items), view.layout);
					if (cards === undefined) return;
					const held = served().find((each) => each.id === id) ?? view;
					const sent = { ...held, cards };
					const restored = readView(
						await writeNetworkView(
							project,
							name,
							id,
							writeView(sent, period),
							ifMatch(held),
						),
					);
					hold(id, undefined);
					serve((items) =>
						items.map((each) =>
							each.id === id ? { ...restored, cards: sent.cards } : each,
						),
					);
				});
			} catch (error) {
				resume(id);
				throw error;
			}
		},

		/** Deletes a dashboard, with this browser's unsaved changes to it. */
		async remove(shown: string) {
			await store();
			const id = real(shown);
			const view = viewOf(id);
			if (view === undefined) return;
			clearTimeout(timers.get(keyOf(id)));
			try {
				await queued(id, () => deleteNetworkView(project, name, id));
			} catch (error) {
				resume(id);
				throw error;
			}
			hold(id, undefined);
			serve((items) => items.filter((each) => each.id !== id));
		},
	};
}

/**
 * A network's dashboards as this browser shows them: the server's, each under the
 * changes made here that are not yet saved.
 */
export function useDashboards(
	project: string,
	name: string,
	framework: string,
	period: readonly string[],
) {
	const queryClient = useQueryClient();
	const query = useQuery(dashboardsQueryOptions(project, name));
	const empty = query.data?.items.length === 0;
	const starting = useQuery(
		getListFrameworkStartingViewsQueryOptions(framework),
	);
	const unsaved = useDashboardSaves((state) => state.unsaved);
	const items = empty
		? starting.data && readStartingViews(starting.data.items)
		: query.data?.items;
	const mine = useMemo(
		() =>
			(items ?? []).flatMap((each) => {
				const held = unsaved[JSON.stringify([project, name, each.id])];
				return held ? [{ id: each.id, ...held }] : [];
			}),
		[items, unsaved, project, name],
	);
	const dashboards = useMemo(
		() =>
			items?.map(
				(each) => mine.find(({ id }) => id === each.id)?.draft ?? each,
			),
		[items, mine],
	);
	const actions = useMemo(
		() => dashboardActions(queryClient, project, name, framework, period),
		[queryClient, project, name, framework, period],
	);
	return {
		dashboards,
		error: query.error ?? (empty ? starting.error : null),
		refetch: () =>
			Promise.all([query.refetch(), ...(empty ? [starting.refetch()] : [])]),
		actions,
		/** The dashboards a 412 stopped saving. */
		conflicts: mine.flatMap(({ id, state }) =>
			state === "conflict" ? [id] : [],
		),
		saving: mine.some(({ state }) => state === "waiting" || state === "saving"),
		unsaved: mine.length > 0,
	};
}
