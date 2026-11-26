import { t } from "@lingui/core/macro";
import type {
	ComponentBody,
	Constraint,
} from "@tz-ps-conductor/sdk/generated/model";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	createComponent,
	type Draft,
	type DraftEntry,
	type DraftRow,
	type EntryKey,
	editField,
	findCreate,
	nameIn,
	overlayRows,
	type RenameScope,
	renameComponent,
	restoreComponent,
	revertField,
	revertFields,
	revertName,
	sameKey,
} from "@/features/drafts/draft";
import { nameInUse } from "@/features/forms/names";

// A constraint names nothing a rename would follow.
const NO_REFERENCES: RenameScope = {
	incoming: [],
	componentType: "",
	savedOf: () => undefined,
};

const keyOf = (row: DraftRow): EntryKey => ({
	type: CUSTOM_CONSTRAINTS,
	name: row.key,
});

export type ConstraintField = "name" | "expression" | "description";

/** The saved constraints with the draft's changes over them, as the grid shows them. */
export const constraintRows = (
	part: Draft | undefined,
	saved: readonly Constraint[],
): DraftRow[] =>
	overlayRows(
		part,
		CUSTOM_CONSTRAINTS,
		"",
		saved as unknown as readonly ComponentBody[],
	);

function asConstraint(body: ComponentBody): Constraint {
	const description = body.description;
	return {
		name: String(body.name),
		expression: String(body.expression ?? ""),
		...(typeof description === "string" ? { description } : {}),
	};
}

/**
 * The list the draft leaves: the saved constraints in their order with the draft's
 * changes applied, the deleted ones left out, the added ones last.
 */
export const constraintsAfter = (
	part: Draft | undefined,
	saved: readonly Constraint[],
): Constraint[] =>
	constraintRows(part, saved)
		.filter((row) => row.status !== "deleted")
		.map((row) => asConstraint(row.body));

const blank = (value: unknown) =>
	value === undefined ||
	value === null ||
	(typeof value === "string" && value.trim() === "");

/** Whether two descriptions read the same: none and an empty one alike. */
export const sameDescription = (a: unknown, b: unknown) =>
	blank(a) ? blank(b) : a === b;

// A blank description is none, unless the saved one is blank as the API answers it,
// which it then keeps, so clearing it is no change.
function fieldValue(row: DraftRow, field: string, value: string) {
	if (field !== "description" || value.trim() !== "") return value;
	const saved = row.saved?.description;
	return typeof saved === "string" && blank(saved) ? saved : null;
}

/**
 * Where the row the grid drew stands in `part`, which a replay over another tab's draft
 * may have changed: an added row by its create's id, wherever a rename moved it; none
 * once its create is gone from the draft.
 */
function targetOf(part: Draft, row: DraftRow): EntryKey | undefined {
	if (row.status === "created") {
		const entry = findCreate(part, keyOf(row), row.id);
		return entry === undefined
			? undefined
			: { type: CUSTOM_CONSTRAINTS, name: entry.name };
	}
	return keyOf(row);
}

/**
 * Sets `values` on the row's constraint, and renames it to `to` last. Changes nothing
 * once the row is gone from `part`, or `to` is a name `taken` holds there.
 */
export function editConstraint(
	part: Draft,
	row: DraftRow,
	values: Partial<Record<Exclude<ConstraintField, "name">, string>>,
	to?: string,
	taken?: (part: Draft) => readonly string[],
): Draft {
	const key = targetOf(part, row);
	if (key === undefined) return part;
	let next = part;
	for (const [field, value] of Object.entries(values)) {
		next = editField(
			next,
			key,
			field,
			fieldValue(row, field, value),
			row.saved,
		);
	}
	if (to === undefined || to === nameIn(next, key)) return next;
	if (taken !== undefined && nameInUse(to, taken(next)) !== undefined)
		return part;
	return renameComponent(next, key, to, row.saved, NO_REFERENCES);
}

export function addConstraint(part: Draft, constraint: Constraint): Draft {
	const { description, ...rest } = constraint;
	return createComponent(part, CUSTOM_CONSTRAINTS, {
		...rest,
		...(description === undefined || description.trim() === ""
			? {}
			: { description }),
	});
}

/** A row the draft adds leaves it; a saved one is deleted, its edits with it. */
export function deleteConstraints(
	part: Draft,
	rows: readonly DraftRow[],
): Draft {
	const created = new Set<DraftEntry>();
	const deletes: DraftEntry[] = [];
	for (const row of rows) {
		if (row.status === "deleted") continue;
		const key = targetOf(part, row);
		if (key === undefined) continue;
		if (row.status === "created") {
			const entry = findCreate(part, key, row.id);
			if (entry !== undefined) created.add(entry);
		} else {
			deletes.push({ op: "delete", ...key, cascade: false, referrers: [] });
		}
	}
	if (created.size === 0 && deletes.length === 0) return part;
	const entries = part.entries.filter(
		(entry) =>
			!created.has(entry) && !deletes.some((each) => sameKey(each, entry)),
	);
	return { ...part, entries: [...entries, ...deletes] };
}

export const restoreConstraint = (part: Draft, row: DraftRow): Draft =>
	restoreComponent(part, keyOf(row));

export const revertConstraintField = (
	part: Draft,
	row: DraftRow,
	field: string,
): Draft =>
	field === "name"
		? revertName(part, keyOf(row), NO_REFERENCES)
		: revertField(part, keyOf(row), field);

/** Why `text` cannot name a constraint, by the API's rules: blank, or holding NUL. */
export function constraintNameProblem(text: string): string | undefined {
	if (text.trim() === "") return t`Enter a name`;
	if (text.includes("\u0000")) return t`A name cannot hold the NUL character`;
	return undefined;
}

/**
 * The name for a copy of `source`: its trailing number counted on, or ` 2` and up,
 * past every name in `taken`, ignoring case.
 *
 * @example copyName("gas_cap", ["gas_cap", "GAS_CAP 2"]) // "gas_cap 3"
 */
export function copyName(source: string, taken: readonly string[]): string {
	const numbered = /^(.*?)(\d+)$/.exec(source);
	const [, prefix = `${source} `, digits = "1"] = numbered ?? [];
	for (let next = BigInt(digits) + 1n; ; next++) {
		const name = `${prefix}${String(next).padStart(digits.length, "0")}`;
		if (nameInUse(name, taken) === undefined) return name;
	}
}

export const revertConstraintCells = (
	part: Draft,
	cells: readonly { row: DraftRow; field: string }[],
): Draft =>
	revertFields(
		part,
		CUSTOM_CONSTRAINTS,
		cells.map(({ row, field }) => ({ name: row.key, field })),
	);

/** Every name another row holds, or gave up in the draft, which stays taken until the save. */
export const namesTaken = (
	rows: readonly DraftRow[],
	except?: DraftRow,
): string[] =>
	rows
		.filter((row) => row !== except)
		.flatMap((row) => [row.body.name, row.saved?.name ?? row.key]);

/** Why `text` cannot name a constraint; `own` is the name it already holds. */
export function constraintNameTaken(
	text: string,
	own: string | undefined,
	taken: readonly string[],
): string | undefined {
	const name = text.trim();
	if (own !== undefined && name.toLowerCase() === own.toLowerCase())
		return undefined;
	return nameInUse(name, taken);
}
