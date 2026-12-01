import { useLingui } from "@lingui/react/macro";
import { useQueries } from "@tanstack/react-query";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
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

export interface ReferenceChoices {
	// Undefined while a target's names are read.
	choices: readonly string[] | undefined;
	// One of the target types, for a sentence.
	kinds: string;
}

interface Read<T> {
	pages: readonly (readonly T[] | undefined)[];
	failed: boolean;
}

const NO_TOKENS: ReadonlyMap<string, string> = new Map();
const NO_TARGETS: ReturnType<typeof referenceTargets> = [];

// Module-level, so each combined read keeps its identity between renders.
function combineRows(
	results: readonly {
		data: { items: ComponentBody[] } | undefined;
		isError: boolean;
	}[],
): Read<ComponentBody> {
	return {
		pages: results.map((each) => each.data?.items),
		failed: results.some((each) => each.isError && each.data === undefined),
	};
}

function combineNames(
	results: readonly {
		data: { items: { name: string }[] } | undefined;
		isError: boolean;
	}[],
): Read<string> {
	return {
		pages: results.map((each) => each.data?.items.map((item) => item.name)),
		failed: results.some((each) => each.isError && each.data === undefined),
	};
}

/**
 * The names one reference field's cells may take: the saved components of its target
 * types at the draft's base version and the drafted ones, not deleted, plus the
 * framework's standard types where the field lists them. None for a field that names
 * nothing, none once a read failed, and nothing is read while no field is given.
 */
export function useReferenceChoices(
	editing: EditScope | undefined,
	field: FieldDescription | undefined,
): ReferenceChoices | undefined {
	const { t } = useLingui();
	const tokens = editing?.tokens ?? NO_TOKENS;
	const targets = useMemo(
		() =>
			field === undefined ? [] : referenceTargets(field.references, tokens),
		[field, tokens],
	);
	const catalogued =
		field?.references?.also_catalogue === true ? targets : NO_TARGETS;
	const draft = useDraft(
		editing?.project ?? "",
		editing?.name ?? "",
		targets.length > 0,
	);
	const rows = useQueries({
		queries: targets.map((target) =>
			referenceRowsQueryOptions(
				editing?.project ?? "",
				editing?.name ?? "",
				target.token,
				editing?.base,
			),
		),
		combine: combineRows,
	});
	const standard = useQueries({
		queries: catalogued.map((target) =>
			getListFrameworkStandardTypesQueryOptions(
				editing?.framework ?? "",
				target.token,
			),
		),
		combine: combineNames,
	});
	const kinds =
		targets.length === 0
			? ""
			: targets
					.map((target) => typeNounOne(target.token) ?? target.componentType)
					.reduce((list, next) => t`${list} or ${next}`);
	return useMemo(() => {
		if (targets.length === 0 || rows.failed || standard.failed)
			return undefined;
		const read = [...rows.pages, ...standard.pages];
		if (read.some((page) => page === undefined))
			return { choices: undefined, kinds };
		const drafted = targets.flatMap((target, index) =>
			overlayRows(draft, target.token, target.componentType, [
				...(rows.pages[index] ?? []),
			])
				.filter((each) => each.status !== "deleted")
				.map((each) => each.body.name),
		);
		const named = [
			...drafted,
			...standard.pages.flatMap((page) => [...(page ?? [])]),
		];
		return {
			choices: [...new Set(named)].sort((a, b) => a.localeCompare(b)),
			kinds,
		};
	}, [targets, rows, standard, draft, kinds]);
}
