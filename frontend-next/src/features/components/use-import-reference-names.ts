import { useQueries } from "@tanstack/react-query";
import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import type { ImportReferences } from "@/features/components/import-plan";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	referenceRowsQueryOptions,
	referenceTargets,
} from "@/features/components/utils";
import { overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";

interface ReadPages<T> {
	data: (T | undefined)[];
	failed: boolean;
	pending: boolean;
}

// A read that failed again after it answered keeps its answer.
function readPages<T>(
	results: readonly { data: T | undefined; isError: boolean }[],
): ReadPages<T> {
	return {
		data: results.map((result) => result.data),
		failed: results.some(
			(result) => result.isError && result.data === undefined,
		),
		pending: results.some((result) => result.data === undefined),
	};
}

/**
 * The names the references of an import's columns may take, read at `version`, the one
 * the table shows. A typed reference reads only the types in `typesNamed`, the
 * lower-cased names its rows give; a type outside them is not read, and fails nothing.
 * Fetched only while `enabled`, so a closed dialog keeps what it read and asks for
 * nothing.
 */
export function useImportReferenceNames(
	editing: EditScope,
	description: ComponentTypeDescription,
	written: readonly FieldDescription[],
	typesNamed: ReadonlySet<string>,
	version: string,
	enabled: boolean,
): ImportReferences | "failed" | undefined {
	const { project, name, framework, tokens } = editing;
	const draft = useDraft(project, name);
	const { components, standard } = useMemo(() => {
		const components = new Map<string, string>();
		const standard = new Map<string, string>();
		const names = new Set(written.map((each) => each.name));
		const retyped = description.fields.filter((each) => {
			const sibling = each.references?.type_from_field;
			return sibling != null && names.has(sibling);
		});
		const references = [...written, ...retyped]
			.filter((each) => !each.is_output)
			.map((each) => each.references);
		for (const reference of references) {
			if (reference?.strength == null) continue;
			if (reference.type_from_field !== null) {
				for (const [componentType, token] of tokens) {
					if (!typesNamed.has(componentType.trim().toLowerCase())) continue;
					components.set(componentType, token);
					if (reference.also_catalogue) {
						standard.set(componentType, token);
					}
				}
			}
			for (const target of referenceTargets(reference, tokens)) {
				components.set(target.componentType, target.token);
				if (reference.also_catalogue) {
					standard.set(target.componentType, target.token);
				}
			}
		}
		return { components: [...components], standard: [...standard] };
	}, [description, written, typesNamed, tokens]);
	const rows = useQueries({
		queries: components.map(([, token]) => ({
			...referenceRowsQueryOptions(project, name, token, version),
			enabled,
		})),
		combine: readPages,
	});
	const catalogue = useQueries({
		queries: standard.map(([, token]) => ({
			...getListFrameworkStandardTypesQueryOptions(framework, token),
			enabled,
		})),
		combine: readPages,
	});
	const failed = rows.failed || catalogue.failed;
	const pending = rows.pending || catalogue.pending;
	const pages = rows.data;
	const shipped = catalogue.data;
	return useMemo(() => {
		if (failed) return "failed";
		if (pending) return undefined;
		return {
			components: new Map(
				components.map(([componentType, token], index) => [
					componentType,
					new Set(
						overlayRows(draft, token, componentType, pages[index]?.items ?? [])
							.filter((row) => row.status !== "deleted")
							.map((row) => row.body.name),
					),
				]),
			),
			standard: new Map(
				standard.map(([componentType], index) => [
					componentType,
					new Set((shipped[index]?.items ?? []).map((item) => item.name)),
				]),
			),
		};
	}, [failed, pending, components, standard, draft, pages, shipped]);
}
