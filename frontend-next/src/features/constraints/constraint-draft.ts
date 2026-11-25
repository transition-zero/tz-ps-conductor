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

/** As the grid writes it: a blank description is none. */
export const fieldValue = (field: ConstraintField, value: string) =>
	field === "description" && value.trim() === "" ? null : value;

/** Sets `values` on the row's constraint, and renames it to `to` last. */
export function editConstraint(
	part: Draft,
	row: DraftRow,
	values: Partial<Record<Exclude<ConstraintField, "name">, string>>,
	to?: string,
): Draft {
	const key = keyOf(row);
	let next = part;
	for (const [field, value] of Object.entries(values)) {
		next = editField(
			next,
			key,
			field,
			fieldValue(field as ConstraintField, value),
			row.saved,
		);
	}
	return to === undefined || to === row.body.name
		? next
		: renameComponent(next, key, to, row.saved, NO_REFERENCES);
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
		if (row.status === "created") {
			const entry = findCreate(part, keyOf(row), row.id);
			if (entry !== undefined) created.add(entry);
		} else {
			deletes.push({
				op: "delete",
				...keyOf(row),
				cascade: false,
				referrers: [],
			});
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
