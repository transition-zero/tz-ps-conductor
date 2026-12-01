import { useLingui } from "@lingui/react/macro";
import { useQueries } from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	referenceRowsQueryOptions,
	referenceTargets,
} from "@/features/components/utils";
import { overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import { typeNounOne } from "@/features/networks/utils";

const NO_TOKENS: ReadonlyMap<string, string> = new Map();

// Module-level, so the queries' combined result keeps its identity between renders.
function readOf<T>(
	results: readonly {
		data: T | undefined;
		isError: boolean;
		refetch: () => unknown;
	}[],
) {
	return results.map((each) => ({
		data: each.data,
		failed: each.isError && each.data === undefined,
		retry: () => void each.refetch(),
	}));
}

export interface ReferenceNames {
	// One of the target types, for a sentence.
	kinds: string;
	// Undefined while any target is read, or once a read failed.
	names: ReadonlySet<string> | undefined;
	failed: boolean;
	retry: () => void;
	// The names read so far, to suggest; only `names` can refuse one.
	sorted: readonly string[];
}

/**
 * Each reference field's names to pick from: the saved components of its target types
 * at the draft's base version and the drafted ones, not deleted, and the framework's
 * standard types where it lists them. It reads nothing while no scope is given.
 */
export function useReferenceNames(
	editing: EditScope | undefined,
	fields: readonly FieldDescription[],
): ReadonlyMap<string, ReferenceNames> {
	const { t } = useLingui();
	const project = editing?.project ?? "";
	const name = editing?.name ?? "";
	const framework = editing?.framework ?? "";
	const base = editing?.base;
	const tokens = editing?.tokens ?? NO_TOKENS;
	const draft = useDraft(project, name, editing !== undefined);
	const targeted = useMemo(
		() =>
			fields.flatMap((field) => {
				const targets = referenceTargets(field.references, tokens);
				return targets.length === 0 ? [] : [{ field, targets }];
			}),
		[fields, tokens],
	);
	const types = useMemo(
		() => [
			...new Map(
				targeted.flatMap(({ targets }) =>
					targets.map((target) => [target.token, target] as const),
				),
			).values(),
		],
		[targeted],
	);
	const catalogued = useMemo(
		() => [
			...new Set(
				targeted
					.filter(({ field }) => field.references?.also_catalogue === true)
					.flatMap(({ targets }) => targets.map((target) => target.token)),
			),
		],
		[targeted],
	);
	const rows = useQueries({
		queries: types.map((target) =>
			referenceRowsQueryOptions(project, name, target.token, base),
		),
		combine: readOf,
	});
	const standard = useQueries({
		queries: catalogued.map((token) =>
			getListFrameworkStandardTypesQueryOptions(framework, token),
		),
		combine: readOf,
	});
	return useMemo(
		() =>
			new Map(
				targeted.map(({ field, targets }) => {
					const reads = targets.map((target) => {
						const query =
							rows[types.findIndex((each) => each.token === target.token)];
						const items = query?.data?.items;
						return {
							failed: query?.failed === true,
							retry: () => query?.retry(),
							names:
								items === undefined
									? undefined
									: overlayRows(
											draft,
											target.token,
											target.componentType,
											items,
										)
											.filter((each) => each.status !== "deleted")
											.map((each) => each.body.name),
						};
					});
					const lists =
						field.references?.also_catalogue === true
							? targets.map((target) => {
									const query = standard[catalogued.indexOf(target.token)];
									return {
										failed: query?.failed === true,
										retry: () => query?.retry(),
										names: query?.data?.items.map((each) => each.name),
									};
								})
							: [];
					const all = [...reads, ...lists];
					const known = all.flatMap((each) => each.names ?? []);
					return [
						field.name,
						{
							kinds: targets
								.map(
									(target) => typeNounOne(target.token) ?? target.componentType,
								)
								.reduce((list, next) => t`${list} or ${next}`),
							names: all.some((each) => each.names === undefined)
								? undefined
								: new Set(known),
							failed: all.some((each) => each.failed),
							retry: () => {
								for (const each of all) if (each.failed) each.retry();
							},
							sorted: [...new Set(known)].sort((a, b) => a.localeCompare(b)),
						},
					] as const;
				}),
			),
		[targeted, types, catalogued, rows, standard, draft, t],
	);
}
