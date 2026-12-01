import { useLingui } from "@lingui/react/macro";

export function useTypeName(
	type: string,
	componentType: string | undefined,
): string {
	const { t } = useLingui();
	const names = new Map([
		["buses", t`Bus`],
		["lines", t`Line`],
		["links", t`Link`],
		["transformers", t`Transformer`],
		["generators", t`Generator`],
		["loads", t({ message: "Load", context: "component type" })],
		["storage_units", t`Storage unit`],
		["stores", t({ message: "Store", context: "component type" })],
	]);
	return names.get(type) ?? componentType ?? type;
}
