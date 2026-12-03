import { t } from "@lingui/core/macro";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	createNetworkDashboard,
	deleteNetworkDashboard,
	getListNetworkDashboardsQueryKey,
	getNetworkDashboard,
	reorderNetworkDashboards,
	restoreDefaultNetworkDashboard,
	writeNetworkDashboard,
} from "@tz-ps-conductor/sdk/generated/dashboards/dashboards";
import type {
	Card,
	Dashboard,
	DashboardPage,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import { create } from "zustand";
import { SAVE_PAUSE } from "@/features/visualisation/constants";
import { dashboardsQueryOptions } from "@/features/visualisation/dashboards";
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
}

export const useDashboardSaves = create<{ unsaved: Record<string, Unsaved> }>()(
	() => ({ unsaved: {} }),
);

const timers = new Map<string, ReturnType<typeof setTimeout>>();
// The save in flight for a dashboard, which a rename waits out: two writes on one
// revision would refuse the second.
const flights = new Map<string, Promise<void>>();

const ifMatch = ({ revision }: Dashboard) => ({
	headers: { "If-Match": `"${revision}"` },
});

/** A network's dashboards, read and written: every change shows at once and saves after. */
export function dashboardActions(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	const keyOf = (id: string) => JSON.stringify([project, name, id]);
	const listKey = getListNetworkDashboardsQueryKey(project, name);
	const served = () =>
		queryClient.getQueryData<DashboardPage>(listKey)?.items ?? [];
	const serve = (change: (items: Dashboard[]) => Dashboard[]) =>
		queryClient.setQueryData<DashboardPage>(
			listKey,
			(page) => page && { items: change(page.items) },
		);
	const unsavedOf = (id: string) =>
		useDashboardSaves.getState().unsaved[keyOf(id)];
	const hold = (id: string, unsaved: Unsaved | undefined) =>
		useDashboardSaves.setState(({ unsaved: all }) => {
			const { [keyOf(id)]: _, ...rest } = all;
			return { unsaved: unsaved ? { ...rest, [keyOf(id)]: unsaved } : rest };
		});
	const viewOf = (id: string) =>
		unsavedOf(id)?.draft ?? served().find((each) => each.id === id);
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
			draft: { ...now.draft, name: stored.name, revision: stored.revision },
			state: "waiting",
		});
		wait(id, 0);
	};

	const refused = (id: string, error: unknown) => {
		const now = unsavedOf(id);
		if (now === undefined) return;
		if (error instanceof ApiError && error.status === 412) {
			hold(id, { ...now, state: "conflict" });
			return;
		}
		hold(id, { ...now, state: "failed" });
		const toastId: string = toast.add({
			title: t`The dashboard was not saved`,
			description: problemOf(error)?.detail,
			type: "error",
			actionProps: {
				children: t`Retry`,
				onClick: () => {
					toast.close(toastId);
					void save(id);
				},
			},
		});
	};

	async function send(id: string, sent: Dashboard) {
		hold(id, { draft: sent, state: "saving" });
		try {
			landed(
				id,
				sent,
				await writeNetworkDashboard(
					project,
					name,
					id,
					{ name: sent.name, cards: sent.cards },
					ifMatch(sent),
				),
			);
		} catch (error) {
			refused(id, error);
		}
	}

	function save(id: string) {
		clearTimeout(timers.get(keyOf(id)));
		const unsaved = unsavedOf(id);
		if (
			unsaved === undefined ||
			unsaved.state === "saving" ||
			unsaved.state === "conflict"
		)
			return;
		const flight = send(id, unsaved.draft).finally(() => {
			if (flights.get(keyOf(id)) === flight) flights.delete(keyOf(id));
		});
		flights.set(keyOf(id), flight);
		return flight;
	}

	async function reorder(ids: readonly string[]) {
		const before = served();
		serve((items) =>
			ids.flatMap((id) => items.find((each) => each.id === id) ?? []),
		);
		try {
			await reorderNetworkDashboards(project, name, { ids: [...ids] });
		} catch (error) {
			serve(() => before);
			throw error;
		}
	}

	/**
	 * Shows the name at once and saves the cards on screen with it. Rejects only where
	 * the name is taken; on any other refusal the old name comes back with a toast.
	 */
	async function rename(id: string, next: string): Promise<void> {
		await flights.get(keyOf(id));
		const view = viewOf(id);
		if (view === undefined || unsavedOf(id)?.state === "conflict") return;
		clearTimeout(timers.get(keyOf(id)));
		const named = (to: string) => {
			serve((items) =>
				items.map((each) => (each.id === id ? { ...each, name: to } : each)),
			);
			const now = unsavedOf(id);
			if (now) hold(id, { ...now, draft: { ...now.draft, name: to } });
		};
		named(next);
		const sent = unsavedOf(id)?.draft ?? { ...view, name: next };
		try {
			landed(
				id,
				sent,
				await writeNetworkDashboard(
					project,
					name,
					id,
					{ name: next, cards: view.cards },
					ifMatch(view),
				),
			);
		} catch (error) {
			if (error instanceof ApiError && error.status === 412) {
				hold(id, { draft: { ...view, name: next }, state: "conflict" });
				return;
			}
			named(view.name);
			if (unsavedOf(id)) wait(id);
			if (problemOf(error)?.type === "/problems/dashboard-exists") throw error;
			const toastId: string = toast.add({
				title: t`The dashboard was not saved`,
				description: problemOf(error)?.detail,
				type: "error",
				actionProps: {
					children: t`Retry`,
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
		change(id: string, change: (cards: readonly Card[]) => Card[]) {
			const view = viewOf(id);
			if (view === undefined) return;
			const state = unsavedOf(id)?.state;
			hold(id, {
				draft: { ...view, cards: change(view.cards) },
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
			const unsaved = unsavedOf(id);
			if (unsaved === undefined) return;
			try {
				const { revision } = await getNetworkDashboard(project, name, id);
				hold(id, { draft: { ...unsaved.draft, revision }, state: "waiting" });
				await save(id);
			} catch (error) {
				refused(id, error);
			}
		},

		rename,

		/**
		 * Adds a dashboard after the others; `at` then moves it to that place among them
		 * all, shown or hidden.
		 */
		async add(
			named: string,
			cards: readonly Card[],
			{
				at,
				needsResults = false,
			}: { at?: number; needsResults?: boolean } = {},
		) {
			const created = await createNetworkDashboard(project, name, {
				name: named,
				cards: [...cards],
				needs_results: needsResults,
			});
			serve((items) => [...items, created]);
			if (at !== undefined && at < served().length - 1) {
				const ids = served()
					.map((each) => each.id)
					.filter((each) => each !== created.id);
				ids.splice(at, 0, created.id);
				await reorder(ids);
			}
			return created;
		},

		reorder,

		async restoreDefault(id: string) {
			clearTimeout(timers.get(keyOf(id)));
			const restored = await restoreDefaultNetworkDashboard(project, name, id);
			hold(id, undefined);
			serve((items) => items.map((each) => (each.id === id ? restored : each)));
		},

		/** Deletes a dashboard, with this browser's unsaved changes to it. */
		async remove(id: string) {
			const view = viewOf(id);
			if (view === undefined) return;
			clearTimeout(timers.get(keyOf(id)));
			await deleteNetworkDashboard(project, name, id);
			hold(id, undefined);
			serve((items) => items.filter((each) => each.id !== id));
		},
	};
}

/**
 * A network's dashboards as this browser shows them: the server's, each under the
 * changes made here that are not yet saved.
 */
export function useDashboards(project: string, name: string) {
	const queryClient = useQueryClient();
	const query = useQuery(dashboardsQueryOptions(project, name));
	const unsaved = useDashboardSaves((state) => state.unsaved);
	const items = query.data?.items;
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
		() => dashboardActions(queryClient, project, name),
		[queryClient, project, name],
	);
	return {
		dashboards,
		error: query.error,
		refetch: query.refetch,
		actions,
		/** The dashboards a 412 stopped saving. */
		conflicts: mine.flatMap(({ id, state }) =>
			state === "conflict" ? [id] : [],
		),
		saving: mine.some(({ state }) => state === "waiting" || state === "saving"),
		unsaved: mine.length > 0,
	};
}
