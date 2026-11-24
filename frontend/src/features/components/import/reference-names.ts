import type { ComponentPage } from "@tz-ps-conductor/sdk/generated/model/componentPage";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { StandardTypePage } from "@tz-ps-conductor/sdk/generated/model/standardTypePage";
import type { Draft } from "../draft/draft";
import { referenceTargets } from "../grid/grid-fields";
import { listedNames, type ReferenceTarget } from "../reference-command";
import type { ReferenceNames } from "./plan-import";

export interface ReferencedTypes {
	components: ReferenceTarget[];
	standard: ReferenceTarget[];
}

export function referencedTypes(
	description: ComponentTypeDescription,
	tokens: ReadonlyMap<string, string>,
): ReferencedTypes {
	const components = new Map<string, ReferenceTarget>();
	const standard = new Map<string, ReferenceTarget>();
	const references = [
		...description.fields
			.filter((field) => !field.is_output)
			.map((field) => field.references),
		...description.port_families.map((family) => family.references),
	];
	for (const reference of references) {
		if (reference?.strength == null) {
			continue;
		}
		for (const target of referenceTargets(reference, tokens)) {
			components.set(target.componentType, target);
			if (reference.also_catalogue) {
				standard.set(target.componentType, target);
			}
		}
	}
	return {
		components: [...components.values()],
		standard: [...standard.values()],
	};
}

// Undefined until every page has loaded.
export function referenceNames(
	draft: Draft | undefined,
	types: ReferencedTypes,
	pages: readonly (ComponentPage | undefined)[],
	standardPages: readonly (StandardTypePage | undefined)[],
): ReferenceNames | undefined {
	const components = new Map<string, ReadonlySet<string>>();
	const standard = new Map<string, ReadonlySet<string>>();
	for (const [index, target] of types.components.entries()) {
		const names = listedNames(draft, [target], [pages[index]], []);
		if (names === undefined) {
			return undefined;
		}
		components.set(target.componentType, names);
	}
	for (const [index, target] of types.standard.entries()) {
		const page = standardPages[index];
		if (page === undefined) {
			return undefined;
		}
		standard.set(
			target.componentType,
			new Set(page.items.map((item) => item.name)),
		);
	}
	return { components, standard };
}
