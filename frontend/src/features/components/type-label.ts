import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model/componentTypeSummary";

// url token -> `component_type`, e.g. `storage_units` -> `StorageUnit`.
export type TypeNames = ReadonlyMap<string, string>;

// Both maps share one type, so they travel together: swapped, nothing would catch it.
export interface TypeMaps {
	names: TypeNames;
	tokens: ReadonlyMap<string, string>;
}

export function typeMaps(
	items: readonly Pick<ComponentTypeSummary, "url_token" | "component_type">[],
): TypeMaps {
	return {
		names: new Map(items.map((item) => [item.url_token, item.component_type])),
		tokens: new Map(items.map((item) => [item.component_type, item.url_token])),
	};
}

export function heldTypes<Type extends Pick<ComponentTypeSummary, "url_token">>(
	types: readonly Type[],
	counts: Readonly<Record<string, number>>,
): Type[] {
	return types.filter((type) => (counts[type.url_token] ?? 0) > 0);
}

export function typeNameOf(names: TypeNames, token: string): string {
	return names.get(token) ?? token;
}

// A url token is already the plural, `storage_units` -> `storage units`.
export function typeLabel(token: string): string {
	return token.replaceAll("_", " ");
}

// `Generator` -> `generator`, `StorageUnit` -> `storage unit`.
export function singular(componentType: string): string {
	return componentType.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();
}
