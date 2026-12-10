import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import {
	type ColumnFilters,
	readColumnFilters,
} from "@/features/components/column-filters";
import { readOnlyNames } from "@/features/components/utils";

const NO_FILTERS: ColumnFilters = {};

/** The column filters the URL's `filter` holds, for `useColumnFilters`. */
export function useUrlColumnFilters() {
	const navigate = useNavigate();
	const router = useRouter();
	const raw: unknown = useSearch({
		strict: false,
		select: (search: Record<string, unknown>) => search.filter,
	});
	const held = useMemo(() => readColumnFilters(raw) ?? NO_FILTERS, [raw]);
	const change = useCallback(
		(next: (filters: ColumnFilters) => ColumnFilters, replace = false) => {
			// Written back as text: the router would turn a typed `1e3` into `1000`.
			const only = readOnlyNames(router.history.location.search);
			return navigate({
				to: ".",
				search: ({ filter, ...rest }: Record<string, unknown>) => {
					const kept = readColumnFilters(next(readColumnFilters(filter) ?? {}));
					return {
						...rest,
						...(only.length > 0 && {
							only: only.length === 1 ? only[0] : only,
						}),
						...(kept !== undefined && { filter: kept }),
					};
				},
				replace,
				resetScroll: false,
				ignoreBlocker: true,
			});
		},
		[navigate, router],
	);
	return { held, change };
}
