import { useQueries } from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	referenceRowsQueryOptions,
	referenceTargets,
} from "@/features/components/utils";
import { overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";

export interface ReferenceNames {
	// The target types, by component_type, joined for a sentence.
	kinds: string;
	// Undefined while any target is read.
	names: ReadonlySet<string> | undefined;
	sorted: readonly string[];
}

// Each reference field's names to pick from: the saved and drafted components of its
// target types, not deleted, and the framework's standard types where it lists them.
export function useReferenceNames(
	editing: EditScope,
	fields: readonly FieldDescription[],
): ReadonlyMap<string, ReferenceNames> {
	const { project, name, framework, tokens } = editing;
	const draft = useDraft(project, name);
	const targeted = fields.flatMap((field) => {
		const targets = referenceTargets(field.references, tokens);
		return targets.length === 0 ? [] : [{ field, targets }];
	});
	const types = [
		...new Map(
			targeted.flatMap(({ targets }) =>
				targets.map((target) => [target.token, target] as const),
			),
		).values(),
	];
	const catalogued = [
		...new Set(
			targeted
				.filter(({ field }) => field.references?.also_catalogue === true)
				.flatMap(({ targets }) => targets.map((target) => target.token)),
		),
	];
	const rows = useQueries({
		queries: types.map((target) =>
			referenceRowsQueryOptions(project, name, target.token),
		),
	});
	const standard = useQueries({
		queries: catalogued.map((token) =>
			getListFrameworkStandardTypesQueryOptions(framework, token),
		),
	});
	return new Map(
		targeted.map(({ field, targets }) => {
			const reads = targets.map((target) => {
				const index = types.findIndex((each) => each.token === target.token);
				const items = rows[index]?.data?.items;
				return items === undefined
					? undefined
					: overlayRows(draft, target.token, target.componentType, items)
							.filter((each) => each.status !== "deleted")
							.map((each) => each.body.name);
			});
			const lists =
				field.references?.also_catalogue === true
					? targets.map((target) =>
							standard[catalogued.indexOf(target.token)]?.data?.items.map(
								(each) => each.name,
							),
						)
					: [];
			const all = [...reads, ...lists];
			const names = all.some((each) => each === undefined)
				? undefined
				: new Set(all.flatMap((each) => each ?? []));
			return [
				field.name,
				{
					kinds: targets.map((target) => target.componentType).join(" / "),
					names,
					sorted: [...new Set(all.flatMap((each) => each ?? []))].sort((a, b) =>
						a.localeCompare(b),
					),
				},
			];
		}),
	);
}
