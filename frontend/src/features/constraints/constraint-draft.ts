import { t } from "@lingui/core/macro";
import type {
	ComponentBody,
	Constraint,
} from "@tz-ps-conductor/sdk/generated/model";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	type Draft,
	type DraftEntry,
	type DraftRow,
	type EntryKey,
	editField,
	findCreate,
	findEntry,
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

/** A row's text field as a string: "" for one it does not hold. */
export const asText = (value: unknown) =>
	typeof value === "string" ? value : "";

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

export const rowConstraint = (row: DraftRow) => asConstraint(row.body);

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
 * may have changed: an added row by its create's id, wherever a rename moved it. Why
 * not, once its create is gone, its saved constraint deleted, or a stale draft adds
 * another of its name, which only one entry can hold until Re-apply settles it.
 */
function targetOf(part: Draft, row: DraftRow): EntryKey | { refused: string } {
	if (row.status === "created") {
		const entry = findCreate(part, keyOf(row), row.id);
		return entry === undefined
			? { refused: t`It was removed in another tab.` }
			: { type: CUSTOM_CONSTRAINTS, name: entry.name };
	}
	const key = keyOf(row);
	const entry = findEntry(part, key);
	if (entry?.op === "create")
		return {
			refused: t`Your draft adds another constraint of this name. Rename or delete the one it adds, or move your changes to the latest version.`,
		};
	if (entry?.op === "delete") return { refused: t`Deleted` };
	return key;
}

/**
 * Why a saved row takes no edit while a stale draft adds another of its name, which
 * only one entry can hold; none otherwise.
 */
export function clashOf(
	part: Draft | undefined,
	row: DraftRow,
): string | undefined {
	if (part === undefined || row.status !== undefined) return undefined;
	const target = targetOf(part, row);
	return refusedBy(target) ? target.refused : undefined;
}

const refusedBy = (
	target: EntryKey | { refused: string },
): target is { refused: string } => "refused" in target;

/** Whether `each` is `row`, as `part` holds it: an added row by its create's id. */
const sameRow = (each: DraftRow, row: DraftRow) =>
	row.status === "created"
		? each.status === "created" && each.id === row.id && each.key === row.key
		: each.status !== "created" && each.key === row.key;

/**
 * Every name the constraints `part` leaves hold, but `row`'s own: what an edit
 * replayed on `part` may not rename it to, ignoring case.
 */
export function takenBesides(
	part: Draft,
	saved: readonly Constraint[],
	row?: DraftRow,
): string[] {
	const target = row === undefined ? undefined : targetOf(part, row);
	const key = target === undefined || refusedBy(target) ? undefined : target;
	return constraintRows(part, saved)
		.filter(
			(each) =>
				row === undefined ||
				key === undefined ||
				!sameRow(each, { ...row, key: key.name }),
		)
		.flatMap((each) => [each.body.name, each.saved?.name ?? each.key]);
}

/**
 * Sets `values` on the row's constraint, and renames it to `to` last. Changes nothing
 * once the row is gone from `part`, or `to` is a name `taken` holds there, and gives
 * `refuse` the reason.
 */
export function editConstraint(
	part: Draft,
	row: DraftRow,
	values: Partial<Record<Exclude<ConstraintField, "name">, string>>,
	to?: string,
	taken?: (part: Draft) => readonly string[],
	refuse?: (why: string) => void,
): Draft {
	const key = targetOf(part, row);
	if (refusedBy(key)) {
		refuse?.(key.refused);
		return part;
	}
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
	const held =
		taken === undefined ? undefined : constraintNameInUse(to, taken(next));
	if (held !== undefined) {
		refuse?.(t`${held} is already in use.`);
		return part;
	}
	return renameComponent(next, key, to, row.saved, NO_REFERENCES);
}

/**
 * Adds the constraint under the create id `id`, made once so every replay adds the
 * same row. Changes nothing when a name in `taken` holds its name, ignoring case, and
 * tells `refuse` why.
 */
export function addConstraint(
	part: Draft,
	constraint: Constraint,
	id: string,
	taken: readonly string[] = [],
	refuse?: (why: string) => void,
): Draft {
	const { name, description, expression } = constraint;
	if (part.entries.some((entry) => entry.op === "create" && entry.id === id))
		return part;
	const held = constraintNameInUse(name, taken);
	if (held !== undefined) {
		refuse?.(t`${held} is already in use.`);
		return part;
	}
	return {
		...part,
		entries: [
			...part.entries,
			{
				op: "create",
				type: CUSTOM_CONSTRAINTS,
				name,
				id,
				body: {
					expression,
					...(description === undefined || description.trim() === ""
						? {}
						: { description }),
				},
			},
		],
	};
}

/** A row the draft adds leaves it; a saved one is deleted, its edits with it. */
export function deleteConstraints(
	part: Draft,
	rows: readonly DraftRow[],
	refuse?: (row: DraftRow, why: string) => void,
): Draft {
	const created = new Set<DraftEntry>();
	const deletes: DraftEntry[] = [];
	for (const row of rows) {
		if (row.status === "deleted") continue;
		const key = targetOf(part, row);
		if (refusedBy(key)) {
			refuse?.(row, key.refused);
			continue;
		}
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
	if (trimName(text) === "") return t`Enter a name`;
	if (text.includes("\u0000")) return t`A name cannot hold the NUL character`;
	return undefined;
}

/** Why the API refuses `text` as a description: it holds NUL, which no backend stores. */
export const descriptionProblem = (text: string): string | undefined =>
	text.includes("\u0000")
		? t`A description cannot hold the NUL character`
		: undefined;

// Python's `str.isspace`, which the API strips a name of: JavaScript's `trim` leaves
// U+001C–U+001F and U+0085 and takes U+FEFF, which Python keeps.
const SPACE =
	"\\t\\n\\v\\f\\r\\u001c-\\u001f \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const EDGES = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "gu");

/** A name as the API takes it: without the whitespace Python strips at either end. */
export const trimName = (text: string) => text.replace(EDGES, "");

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
		if (constraintNameInUse(name, taken) === undefined) return name;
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
	const name = trimName(text);
	if (own !== undefined && constraintNameKey(name) === constraintNameKey(own))
		return undefined;
	return constraintNameInUse(name, taken);
}

/** A name as the API compares names: stripped as Python strips, then lower-cased. */
export const constraintNameKey = (name: string) => trimName(name).toLowerCase();

/** The name in `names` that `name` clashes with, as the API compares them. */
export const constraintNameInUse = (
	name: string,
	names: readonly string[],
): string | undefined =>
	names.find((held) => constraintNameKey(held) === constraintNameKey(name));
