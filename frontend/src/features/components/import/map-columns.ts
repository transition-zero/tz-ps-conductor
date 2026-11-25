import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { readSeriesHeader } from "#/features/series/csv";
import { unguardFormula } from "#/lib/formula-guard";
import {
	familyMember,
	gridFields,
	legacyDisplayName,
	type TypeSeries,
} from "../grid/grid-fields";

export type Column =
	| { role: "name" }
	| { role: "type" }
	| { role: "field"; field: FieldDescription }
	| { role: "ignored" };

export type ColumnMap =
	| { columns: ReadonlyMap<string, Column>; warnings: string[] }
	| { problem: string };

type Ignored = "unknown" | "output" | "unmapped" | "unit";

type Match = Exclude<Column, { role: "ignored" }> | { ignored: Ignored };

const NAME: Match = { role: "name" };

export const isNameKey = (key: string) => key === "name" || key === "Name";

export function listed(items: readonly string[]): string {
	return items.length < 2
		? (items[0] ?? "")
		: `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const IGNORED_WORDS: Record<Ignored, [one: string, many: string]> = {
	unknown: [
		"matches no field and is ignored.",
		"match no field and are ignored.",
	],
	output: ["is an output and is ignored.", "are outputs and are ignored."],
	unmapped: [
		"cannot be written and is ignored.",
		"cannot be written and are ignored.",
	],
	unit: [
		"names a unit other than its field's and is ignored.",
		"name units other than their fields' and are ignored.",
	],
};

function matcher(
	description: Pick<ComponentTypeDescription, "fields" | "port_families">,
	shown: readonly FieldDescription[],
): (header: string) => Match | undefined {
	const asField = (field: FieldDescription): Match =>
		field.is_output ? { ignored: "output" } : { role: "field", field };
	const displayed = new Map<string, FieldDescription>();
	for (const field of shown) {
		if (!displayed.has(field.display_name)) {
			displayed.set(field.display_name, field);
		}
	}
	const byKey = (key: string): Match | undefined => {
		if (isNameKey(key)) {
			return NAME;
		}
		if (key === "component_type") {
			return { role: "type" };
		}
		if (key === "unmapped") {
			return { ignored: "unmapped" };
		}
		const field = description.fields.find(
			(candidate) => candidate.name === key,
		);
		if (field !== undefined) {
			return asField(field);
		}
		const member = familyMember(description, key);
		if (member !== undefined) {
			return member.input ? asField(member.field) : { ignored: "output" };
		}
		return undefined;
	};
	// A legacy name is its key title-cased, so the key is found by undoing that.
	const byLegacy = (text: string): Match | undefined => {
		const key = text.toLowerCase().replaceAll(" ", "_");
		return legacyDisplayName(key) === text ? byKey(key) : undefined;
	};
	const byDisplay = (text: string): Match | undefined => {
		const field = displayed.get(text);
		return field === undefined ? byLegacy(text) : asField(field);
	};
	return (header) => {
		const text = unguardFormula(header);
		const found = byKey(text) ?? byDisplay(text);
		if (found !== undefined) {
			return found;
		}
		const { name, unit } = readSeriesHeader(text);
		if (unit === undefined) {
			return undefined;
		}
		const named = byKey(name) ?? byDisplay(name);
		return named !== undefined &&
			"role" in named &&
			named.role === "field" &&
			unit !== (named.field.unit ?? "")
			? { ignored: "unit" }
			: named;
	};
}

/**
 * The input of `fields` a pasted header names, matched as an import matches a column,
 * so a header in any form an import accepts fills the same field.
 */
export function fieldMatcher(
	fields: readonly FieldDescription[],
): (header: string) => FieldDescription | undefined {
	const match = matcher({ fields: [...fields], port_families: [] }, fields);
	return (header) => {
		const found = match(header);
		return found !== undefined && "role" in found && found.role === "field"
			? found.field
			: undefined;
	};
}

/**
 * A header matches an attribute name, then a port family's pattern, then a display
 * name the grid shows, then a field's or port's legacy display name, then any of those
 * as `name [unit]` in the field's unit. `rows` and `series` give the port-family members
 * the grid shows, whose display names an export writes.
 */
export function mapColumns(
	description: ComponentTypeDescription,
	headers: readonly string[],
	{ rows, series }: { rows: readonly ComponentBody[]; series: TypeSeries },
): ColumnMap {
	const match = matcher(
		description,
		gridFields(description, rows, { outputs: true, series }),
	);
	const columns = new Map<string, Column>();
	const ignored: Record<Ignored, string[]> = {
		unknown: [],
		output: [],
		unmapped: [],
		unit: [],
	};
	const claimed = new Map<string, string>();
	for (const header of headers) {
		const found = match(header) ?? { ignored: "unknown" };
		if ("ignored" in found) {
			ignored[found.ignored].push(header);
			columns.set(header, { role: "ignored" });
			continue;
		}
		const target =
			found.role === "field"
				? found.field.name
				: found.role === "type"
					? "component_type"
					: "name";
		const earlier = claimed.get(target);
		if (earlier !== undefined) {
			return { problem: `${earlier} and ${header} both name ${target}.` };
		}
		claimed.set(target, header);
		columns.set(header, found);
	}
	if (![...columns.values()].some(({ role }) => role === "name")) {
		return { problem: "The file has no name column." };
	}
	const warnings = (Object.keys(ignored) as Ignored[])
		.filter((why) => ignored[why].length > 0)
		.map((why) => {
			const [one, many] = IGNORED_WORDS[why];
			return `${listed(ignored[why])} ${ignored[why].length === 1 ? one : many}`;
		});
	return { columns, warnings };
}
