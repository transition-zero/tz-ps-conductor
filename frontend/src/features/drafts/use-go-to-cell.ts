import { linkOptions, useRouter } from "@tanstack/react-router";
import { readColumnFilters } from "@/features/components/column-filters";
import {
	type CellTarget,
	useSaveVersion,
} from "@/features/drafts/use-save-version";

/**
 * Opens a cell of the current version's table. A table already open keeps its column
 * filters, which the grid clears if they hide the row.
 */
export function useGoToCell() {
	const router = useRouter();
	return (target: Omit<CellTarget, "version">) => {
		const { project, name, type } = target;
		const table = linkOptions({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project, name, type },
		});
		const open = router.matchRoute(table) !== false;
		const { changed, only }: Record<string, unknown> =
			router.state.location.search;
		// Before the target is set, and past the blocker, which lets a change within one
		// page through but a turn late: after the grid's clear, it would put the filters back.
		void router.navigate({
			...table,
			...(open && {
				search: ({ filter }) => ({ filter: readColumnFilters(filter) }),
				ignoreBlocker: true,
			}),
		});
		useSaveVersion.getState().goTo({
			...target,
			unfiltered: open && (changed !== undefined || only !== undefined),
		});
	};
}
