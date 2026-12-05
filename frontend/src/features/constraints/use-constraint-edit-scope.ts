import { useLingui } from "@lingui/react/macro";
import type {
	Constraint,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import type {
	EditScope,
	WriteUndo,
} from "@/features/components/use-edit-scope";
import { tickId } from "@/features/components/utils";
import {
	CUSTOM_CONSTRAINTS,
	isExpressionField,
} from "@/features/constraints/constants";
import {
	addConstraint,
	clashOf,
	constraintNameInUse,
	constraintNameProblem,
	constraintNameTaken,
	constraintRows,
	deleteConstraints,
	descriptionProblem,
	editConstraint,
	namesTaken,
	restoreConstraint,
	revertConstraintCells,
	revertConstraintField,
	takenBesides,
	trimName,
} from "@/features/constraints/constraint-draft";
import { type Draft, type DraftRow, sameValue } from "@/features/drafts/draft";
import { constraintPart } from "@/features/drafts/record";
import {
	draftKey,
	readDraftRecord,
	updateConstraints,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftUndo, watchStep } from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { toast } from "@/ui/toast";

const NO_TOKENS: ReadonlyMap<string, string> = new Map();
const NO_COLOURS: ReadonlySet<string> = new Set();

const asText = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * The draft scope for a network's custom constraints, written to the draft's
 * constraint part by the constraint rules. Undefined for an earlier version and before
 * the network is read. `saved` is the version's list, `base` its version.
 */
export function useConstraintEditScope({
	project,
	name,
	version,
	framework,
	base,
	saved,
	fields,
}: {
	project: string;
	name: string;
	version: string | undefined;
	framework: string;
	base: string | undefined;
	saved: readonly Constraint[] | undefined;
	fields: readonly FieldDescription[];
}): EditScope | undefined {
	const { t } = useLingui();
	return useMemo((): EditScope | undefined => {
		if (version !== undefined || base === undefined || saved === undefined)
			return undefined;
		const recordKey = draftKey(project, name);
		const part = () => constraintPart(readDraftRecord(project, name));
		const rowsNow = () => constraintRows(part(), saved);
		const ownRow = (rows: readonly DraftRow[], row: DraftRow | undefined) =>
			row === undefined
				? undefined
				: rows.find((each) => tickId(each) === tickId(row));
		// The names another row holds where the edit lands, which may be another tab's draft.
		const takenIn = (row?: DraftRow) => (next: Draft) =>
			takenBesides(next, saved, row);
		// `edit` runs again on another tab's draft until stored, and gives `refuse` each
		// reason it left a change out of that draft. Once stored, `stored` hears the reasons
		// of the run that landed.
		const write = (
			edit: (part: Draft, refuse: (why: string) => void) => Draft,
			keepEmptied = false,
			stored?: (refused: string[]) => void,
			// Undo or a discard took the write out before it was stored.
			dropped?: () => void,
		) => {
			let refused: string[] = [];
			const replay = (current: Draft) => {
				refused = [];
				return edit(current, (why) => refused.push(why));
			};
			return useDraftUndo.getState().undoable(
				project,
				name,
				() =>
					updateConstraints(project, name, base, replay, (outcome) => {
						if (outcome === "stored") stored?.(refused);
						else if (outcome === "changed") dropped?.();
					}),
				keepEmptied,
			);
		};
		// As `write`, answering how it settled.
		const settledWrite = (
			edit: (part: Draft, refuse: (why: string) => void) => Draft,
			stored?: (refused: string[]) => void,
		) =>
			new Promise<WriteOutcome>((done) => {
				let refused: string[] = [];
				const replay = (current: Draft) => {
					refused = [];
					return edit(current, (why) => refused.push(why));
				};
				useDraftUndo.getState().undoable(
					project,
					name,
					() =>
						updateConstraints(project, name, base, replay, (outcome) => {
							if (outcome === "stored") stored?.(refused);
							done(outcome);
						}),
					true,
				);
			});
		const stepUndo = (step: number | undefined): WriteUndo | undefined =>
			step === undefined
				? undefined
				: {
						undo: () => useDraftUndo.getState().undoStep(project, name, step),
						onStale: (listener) => watchStep(project, name, step, listener),
					};
		const tell = (refused: readonly string[]) => {
			for (const title of refused) toast.add({ title, type: "error" });
		};
		// The last save's marks on the cells a stored write changed; no field clears every
		// mark of the row.
		const settled = (cells: readonly { row: DraftRow; field?: string }[]) => {
			const state = useSaveVersion.getState();
			state.clearRefusals(
				recordKey,
				CUSTOM_CONSTRAINTS,
				cells.flatMap(({ row, field }) =>
					field === undefined ? [] : [{ name: tickId(row), field }],
				),
			);
			for (const { row, field } of cells)
				if (field === undefined)
					state.clearRefusal(recordKey, CUSTOM_CONSTRAINTS, tickId(row));
		};
		const notChanged = (row: DraftRow, refuse: (why: string) => void) => {
			const named = asText(row.body.name);
			return (why: string) => refuse(t`${named} was not changed: ${why}`);
		};
		const change = (
			next: Draft,
			row: DraftRow,
			field: string,
			value: unknown,
			refuse: (why: string) => void,
		) =>
			field === "name"
				? editConstraint(
						next,
						row,
						{},
						trimName(asText(value)),
						takenIn(row),
						refuse,
					)
				: editConstraint(
						next,
						row,
						{ [field]: asText(value) },
						undefined,
						undefined,
						refuse,
					);
		// Every write as one draft change, answering its Undo and how many cells the
		// stored replay changed; a refused row's cells keep their marks.
		const writeCells = (
			writes: readonly { row: DraftRow; field: string; value: unknown }[],
			creates: readonly (Constraint & { id: string })[] = [],
		): WriteUndo | undefined => {
			let refusedRows = new Set<string>();
			let count = 0;
			let counted = (_: number) => {};
			const changed = new Promise<number>((resolve) => {
				counted = resolve;
			});
			const step = write(
				(current, refuse) => {
					refusedRows = new Set();
					count = 0;
					const edited = writes.reduce((next, { row, field, value }) => {
						const after = change(next, row, field, value, (why) => {
							refusedRows.add(tickId(row));
							notChanged(row, refuse)(why);
						});
						if (!sameValue(after, next)) count += 1;
						return after;
					}, current);
					return creates.reduce(
						(next, each) =>
							addConstraint(next, each, each.id, takenIn()(next), (why) => {
								const named = each.name;
								refuse(t`${named} was not added: ${why}`);
							}),
						edited,
					);
				},
				creates.length > 0,
				(refused) => {
					tell(refused);
					settled(writes.filter(({ row }) => !refusedRows.has(tickId(row))));
					counted(count);
				},
				() => counted(0),
			);
			const undo = stepUndo(step);
			return undo && { ...undo, changed };
		};
		const taken = (current: Draft | undefined) =>
			current === undefined
				? saved.map((each) => each.name)
				: takenBesides(current, saved);
		return {
			key: JSON.stringify([project, name, CUSTOM_CONSTRAINTS, base]),
			project,
			name,
			framework,
			base,
			type: CUSTOM_CONSTRAINTS,
			tokens: NO_TOKENS,
			fields,
			edit: (row, field, value) => void writeCells([{ row, field, value }]),
			revert: (row, field) =>
				void write(
					(current) => revertConstraintField(current, row, field),
					false,
					(refused) => {
						if (refused.length === 0) settled([{ row, field }]);
					},
				),
			revertible: () => true,
			editCells: (writes) => writeCells(writes),
			importRows: (writes, creates) =>
				writeCells(
					writes,
					creates.map((each) => ({
						name: each.name,
						expression: asText(each.expression),
						...(typeof each.description === "string" && {
							description: each.description,
						}),
						id: crypto.randomUUID(),
					})),
				),
			revertCells: (cells) =>
				void write(
					(current) => revertConstraintCells(current, cells),
					false,
					(refused) => {
						if (refused.length === 0) settled(cells);
					},
				),
			rename: (row, to) => void writeCells([{ row, field: "name", value: to }]),
			namesInUse: (key) => {
				const rows = rowsNow();
				return new Set(
					namesTaken(
						rows,
						rows.find((each) => tickId(each) === key),
					),
				);
			},
			nameOf: trimName,
			nameProblem: (text, own) => {
				const rows = rowsNow();
				const held = constraintNameTaken(
					text,
					own === undefined ? undefined : asText(own.body.name),
					namesTaken(rows, ownRow(rows, own)),
				);
				return (
					constraintNameProblem(text) ??
					(held === undefined ? undefined : t`${held} is already in use.`)
				);
			},
			fieldProblem: (field, text) => {
				if (isExpressionField(CUSTOM_CONSTRAINTS, field))
					return t`expression is written in its panel`;
				return field === "description" ? descriptionProblem(text) : undefined;
			},
			editable: (row) =>
				row.status !== "deleted" && clashOf(part(), row) === undefined,
			deleteRows: (rows) => {
				let refusedRows = new Set<string>();
				void write(
					(current, refuse) => {
						refusedRows = new Set();
						return deleteConstraints(current, rows, (row, why) => {
							const named = asText(row.body.name);
							refusedRows.add(tickId(row));
							refuse(t`${named} was not deleted: ${why}`);
						});
					},
					true,
					(refused) => {
						tell(refused);
						settled(
							rows
								.filter((row) => !refusedRows.has(tickId(row)))
								.map((row) => ({ row })),
						);
					},
				);
			},
			restoreRow: (row) =>
				void write((current) => restoreConstraint(current, row)),
			coloursInUse: () => NO_COLOURS,
			addRow: (base) => {
				const id = crypto.randomUUID();
				let added: string | undefined;
				void write((current) => {
					const held = taken(current);
					let next = 1n;
					while (constraintNameInUse(`${base} ${next}`, held) !== undefined)
						next += 1n;
					const changed = addConstraint(
						current,
						{ name: `${base} ${next}`, expression: "" },
						id,
						held,
					);
					added = changed === current ? undefined : id;
					return changed;
				});
				return added;
			},
			addComponents: async (bodies) => {
				const clashes: string[] = [];
				const outcome = await settledWrite((current, refuse) => {
					clashes.length = 0;
					return bodies.reduce((next, body) => {
						const held = constraintNameInUse(body.name, takenIn()(next));
						if (held !== undefined) {
							clashes.push(held);
							return next;
						}
						return addConstraint(
							next,
							{
								name: body.name,
								expression: asText(body.expression),
								...(typeof body.description === "string" && {
									description: body.description,
								}),
							},
							crypto.randomUUID(),
							takenIn()(next),
							refuse,
						);
					}, current);
				});
				return outcome !== "changed" && clashes.length > 0
					? { taken: [...new Set(clashes)] }
					: outcome;
			},
			applyEdit: async (row, writes, to) => {
				let refused: string[] = [];
				const outcome = await settledWrite(
					(current, refuse) =>
						editConstraint(
							current,
							row,
							Object.fromEntries(
								writes.map(({ field, value }) => [field, asText(value)]),
							),
							to === undefined ? undefined : trimName(to),
							takenIn(row),
							notChanged(row, refuse),
						),
					(said) => {
						refused = said;
						if (said.length === 0)
							settled([
								...writes.map(({ field }) => ({ row, field })),
								...(to === undefined ? [] : [{ row, field: "name" }]),
							]);
					},
				);
				if (refused.length > 0) {
					tell(refused);
					return "told";
				}
				return outcome === "changed" ? "dropped" : "applied";
			},
			retry: () => void write((current) => current),
		};
	}, [version, framework, base, saved, project, name, fields, t]);
}
