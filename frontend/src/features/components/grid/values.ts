import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { DraftRow } from "../draft/draft";

const NON_FINITE = ["Infinity", "-Infinity", "NaN"];

export type Parsed = { value: unknown } | { error: string };

// Commas are read as thousands separators only where they group digits in threes.
const GROUPED = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?(?:[eE][+-]?\d+)?$/;

// `Number` alone would also read hex, binary and octal.
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function withoutGrouping(text: string): string | undefined {
	if (!text.includes(",")) {
		return text;
	}
	return GROUPED.test(text) ? text.replaceAll(",", "") : undefined;
}

// A float takes "Infinity", "-Infinity" and "NaN" when its default is one of them,
// which is how the contract marks an ExtendedFloat.
export function takesNonFinite(field: FieldDescription): boolean {
	return (
		field.value_type === "float" &&
		typeof field.default === "string" &&
		NON_FINITE.includes(field.default)
	);
}

// Text left empty resets the field to its default, which a required field refuses.
export function parseValue(field: FieldDescription, text: string): Parsed {
	const trimmed = text.trim();
	if (trimmed === "") {
		return field.required === true
			? { error: `${field.display_name} is required.` }
			: { value: null };
	}
	switch (field.value_type) {
		case "bool": {
			const lower = trimmed.toLowerCase();
			return lower === "true" || lower === "false"
				? { value: lower === "true" }
				: { error: "Enter true or false." };
		}
		case "int": {
			const digits = withoutGrouping(trimmed);
			return digits !== undefined && /^[+-]?\d+$/.test(digits)
				? { value: Number(digits) }
				: { error: "Enter a whole number." };
		}
		case "float": {
			if (takesNonFinite(field) && NON_FINITE.includes(trimmed)) {
				return { value: trimmed };
			}
			const digits = withoutGrouping(trimmed);
			const number =
				digits !== undefined && DECIMAL.test(digits)
					? Number(digits)
					: Number.NaN;
			if (Number.isFinite(number)) {
				return { value: number };
			}
			return {
				error: takesNonFinite(field)
					? "Enter a number, Infinity, -Infinity or NaN."
					: "Enter a number.",
			};
		}
		default:
			return { value: trimmed };
	}
}

export function nameProblem(
	name: string,
	own: string,
	inUse: ReadonlySet<string>,
): string | undefined {
	if (name === "") {
		return "A name is required.";
	}
	if (name === "." || name === "..") {
		return `A component cannot be named ${name}.`;
	}
	return name !== own && inUse.has(name)
		? `${name} is already in use.`
		: undefined;
}

// A saved name a rename gave up stays taken until the save, so a create or another
// rename can never share an entry key with the renamed component.
export function namesInUse(rows: readonly DraftRow[]): Set<string> {
	return new Set(
		rows.flatMap((row) => [row.body.name, row.saved?.name ?? row.key]),
	);
}

// As `nextNewName` does for projects, but compared exactly, as the API compares
// component names.
export function nextFreeName(base: string, names: Iterable<string>): string {
	let highest = 0;
	for (const name of names) {
		if (name === base) {
			highest = Math.max(highest, 1);
		} else if (name.startsWith(`${base} `)) {
			const rest = name.slice(base.length + 1);
			if (/^\d+$/.test(rest)) {
				highest = Math.max(highest, Number(rest));
			}
		}
	}
	return `${base} ${highest + 1}`;
}

const NUMBER = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 });

export function displayValue(value: unknown): string {
	if (typeof value === "number") {
		return NUMBER.format(value);
	}
	if (typeof value === "object" && value !== null) {
		return `curve · ${Object.keys(value).length} points`;
	}
	return String(value);
}
