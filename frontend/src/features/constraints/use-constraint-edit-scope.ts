import { useLingui } from "@lingui/react/macro";
import type {
	Constraint,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import { trackRemoved } from "@/features/components/track-edits";
import type {
	CellsSettled,
	EditScope,
	ImportLeft,
	WriteUndo,
} from "@/features/components/use-edit-scope";
import {
	draftId,
	type SkippedCells,
	tickId,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	addConstraint,
	asText,
	clashOf,
	constraintNameInUse,
	constraintNameKey,
	constraintNameProblem,
	constraintRows,
	deleteConstraints,
	descriptionProblem,
	editConstraint,
	expressionProblem,
	namesTaken,
	restoreConstraint,
	revertConstraintCells,
	revertConstraintField,
	takenBesides,
	trimName,
} from "@/features/constraints/constraint-draft";
import {
	isExpressionField,
	spansLines,
} from "@/features/constraints/constraint-fields";
import { type Draft, type DraftRow, sameValue } from "@/features/drafts/draft";
import { constraintPart } from "@/features/drafts/record";
import {
	draftKey,
	readDraftRecord,
	updateConstraints,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import {
	stepIsCurrent,
	useDraftUndo,
	watchStep,
} from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useInstantCheck } from "@/features/expressions/use-instant-check";
import { toast } from "@/ui/toast";

const NO_TOKENS: ReadonlyMap<string, string> = new Map();
const NO_COLOURS: ReadonlySet<string> = new Set();
const NO_ROWS: ReadonlySet<string> = new Set();

/**
 * The draft scope for a network's custom constraints, written to the draft's
 * constraint part by the constraint rules. Undefined for an earlier version, in a
 * reader and before the network is read. `saved` is the version's list, `base` its
 * version. An expression is refused only by the instant check against `framework`'s
 * facts.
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
	const reads = useDraftAccessOf({ project, name }) === "reader";
	const instant = useInstantCheck(
		version === undefined && base !== undefined ? framework : undefined,
	);
	return useMemo((): EditScope | undefined => {
		if (
			version !== undefined ||
			reads ||
			base === undefined ||
			saved === undefined
		)
			return undefined;
		const recordKey = draftKey(project, name);
		const part = () => constraintPart(readDraftRecord(project, name));
		const rowsNow = () => constraintRows(part(), saved);
		// Kept for the draft it was read from: a form checks each of its names on every
		// render. Each key holds the first name the rows give it.
		let lastTaken:
			| {
					part: Draft | undefined;
					own: string | undefined;
					byKey: ReadonlyMap<string, string>;
			  }
			| undefined;
		const takenNow = (own: DraftRow | undefined) => {
			const current = part();
			const ownId = own === undefined ? undefined : tickId(own);
			if (
				lastTaken === undefined ||
				lastTaken.part !== current ||
				lastTaken.own !== ownId
			) {
				const rows = constraintRows(current, saved);
				const byKey = new Map<string, string>();
				for (const held of namesTaken(rows, ownRow(rows, own))) {
					const key = constraintNameKey(held);
					if (!byKey.has(key)) byKey.set(key, held);
				}
				lastTaken = { part: current, own: ownId, byKey };
			}
			return lastTaken.byKey;
		};
		const ownRow = (rows: readonly DraftRow[], row: DraftRow | undefined) =>
			row === undefined
				? undefined
				: rows.find((each) => tickId(each) === tickId(row));
		// The names another row holds where the edit lands, which may be another tab's draft.
		const takenIn = (row?: DraftRow) => (next: Draft) =>
			takenBesides(next, saved, row);
		// `edit` runs again on another tab's draft until stored, and gives `refuse` each
		// reason it left a change out of that draft. `settle` hears each outcome, with the
		// reasons of the run it settled.
		// A refresh can run the edit again before it settles, so `settle` hears the run the
		// write stored, which `committed` is told of straight after it.
		const write = (
			edit: (part: Draft, refuse: (why: string) => void) => Draft,
			keepEmptied = false,
			settle?: (outcome: WriteOutcome, refused: string[]) => void,
			committed?: () => void,
		) => {
			let refused: string[] = [];
			let stored: string[] | undefined;
			const replay = (current: Draft) => {
				refused = [];
				return edit(current, (why) => refused.push(why));
			};
			return useDraftUndo.getState().undoable(
				project,
				name,
				() =>
					updateConstraints(
						project,
						name,
						base,
						replay,
						(outcome) => settle?.(outcome, stored ?? refused),
						() => {
							stored = refused;
							committed?.();
						},
					),
				keepEmptied,
			);
		};
		// `heard` hears every outcome, a later one too: a write refused here stays in the
		// draft, and the next write's run of it may refuse more.
		const settledWrite = (
			edit: (part: Draft, refuse: (why: string) => void) => Draft,
			until: readonly WriteOutcome[],
			heard?: (outcome: WriteOutcome, refused: string[]) => void,
		) =>
			new Promise<{ outcome: WriteOutcome; refused: string[] }>((done) => {
				write(edit, true, (outcome, refused) => {
					heard?.(outcome, refused);
					if (until.includes(outcome)) done({ outcome, refused });
				});
			});
		const stepUndo = (step: number | undefined): WriteUndo | undefined =>
			step === undefined
				? undefined
				: {
						undo: () => useDraftUndo.getState().undoStep(project, name, step),
						onStale: (listener) => watchStep(project, name, step, listener),
						current: () => stepIsCurrent(project, name, step),
					};
		const tell = (refused: readonly string[]) => {
			for (const title of refused) toast.add({ title, type: "error" });
		};
		// For one write, which a refused store leaves to be run again: each reason once.
		// A `quiet` call records what its caller said itself.
		const teller = () => {
			const told = new Set<string>();
			return (refused: readonly string[], quiet = false) => {
				const fresh = refused.filter((why) => !told.has(why));
				for (const why of fresh) told.add(why);
				if (!quiet) tell(fresh);
			};
		};
		// The last save's marks on the cells a stored write changed; no field clears every
		// mark of the row.
		const clearMarks = (
			cells: readonly { row: DraftRow; field?: string }[],
		) => {
			const state = useSaveVersion.getState();
			state.clearRefusals(
				recordKey,
				CUSTOM_CONSTRAINTS,
				cells.flatMap(({ row, field }) =>
					field === undefined ? [] : [{ name: draftId(row), field }],
				),
			);
			for (const { row, field } of cells)
				if (field === undefined)
					state.clearRefusal(recordKey, CUSTOM_CONSTRAINTS, draftId(row));
		};
		const notChanged = (row: DraftRow, refuse: (why: string) => void) => {
			const named = asText(row.body.name);
			return (why: string) => refuse(t`${named} was not changed: ${why}`);
		};
		// The rows whose expression `part` holds over several lines, read only for a write
		// of an expression.
		const spreadIn = (
			part: Draft,
			writes: readonly { field: string }[],
		): ReadonlySet<string> =>
			writes.some(({ field }) => isExpressionField(CUSTOM_CONSTRAINTS, field))
				? new Set(
						constraintRows(part, saved)
							.filter((each) =>
								spansLines(
									CUSTOM_CONSTRAINTS,
									"expression",
									each.body.expression,
								),
							)
							.map(tickId),
					)
				: NO_ROWS;
		const change = (
			next: Draft,
			row: DraftRow,
			field: string,
			value: unknown,
			refuse: (why: string) => void,
			spread: ReadonlySet<string>,
		) => {
			if (
				isExpressionField(CUSTOM_CONSTRAINTS, field) &&
				spread.has(tickId(row))
			) {
				const name = field;
				refuse(t`${name} spans several lines`);
				return next;
			}
			return field === "name"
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
		};
		// Every write as one draft change. `settled` answers, on every outcome, how many
		// cells the run it settled changed, the cells it refused, and the refusals as
		// sentences; a refused row's cells keep their marks.
		// An import keeps its Undo though it empties the draft, hears what it left out, and
		// writes `whole` values, which a multi-line expression takes as the form's do.
		// `tells` toasts the refusals of every run that settles, or under "later" only those
		// after the first, whose caller lists them itself.
		const writeCells = (
			writes: readonly { row: DraftRow; field: string; value: unknown }[],
			{
				creates = [],
				keepEmptied = creates.length > 0,
				left,
				whole = false,
				tells,
			}: {
				creates?: readonly (Constraint & { id: string })[];
				keepEmptied?: boolean;
				left?: (left: ImportLeft) => void;
				whole?: boolean;
				tells?: "every" | "later";
			} = {},
		) => {
			const tellOnce = teller();
			let answered = false;
			let count = 0;
			let refusedCells = new Map<string, SkippedCells>();
			let refusedNames: string[] = [];
			let changedRows = new Set<string>();
			let stored:
				| {
						count: number;
						refusedCells: typeof refusedCells;
						refusedNames: readonly string[];
						changedRows: ReadonlySet<string>;
				  }
				| undefined;
			let settle = (_: CellsSettled & { reasons: string[] }) => {};
			const settled = new Promise<CellsSettled & { reasons: string[] }>(
				(resolve) => {
					settle = resolve;
				},
			);
			const step = write(
				(current, refuse) => {
					count = 0;
					refusedCells = new Map();
					refusedNames = [];
					changedRows = new Set();
					const spread = whole ? NO_ROWS : spreadIn(current, writes);
					const edited = writes.reduce((next, { row, field, value }) => {
						const after = change(
							next,
							row,
							field,
							value,
							(why) => {
								const key = draftId(row);
								const held = refusedCells.get(key);
								if (held === undefined)
									refusedCells.set(key, {
										key,
										name: asText(row.body.name),
										reason: why,
										cells: 1,
									});
								else held.cells += 1;
								notChanged(row, refuse)(why);
							},
							spread,
						);
						if (!sameValue(after, next)) {
							count += 1;
							changedRows.add(tickId(row));
						}
						return after;
					}, current);
					// By key, the name each is taken by, kept as each create lands rather than
					// read again from the whole list.
					const takenBy = new Map(
						takenIn()(edited).map((each) => [constraintNameKey(each), each]),
					);
					return creates.reduce((next, each) => {
						const named = each.name;
						const held = takenBy.get(constraintNameKey(named));
						if (held !== undefined) {
							refusedNames.push(named);
							const why = t`${held} is already in use.`;
							refuse(t`${named} was not added: ${why}`);
							return next;
						}
						takenBy.set(constraintNameKey(named), named);
						return addConstraint(next, each, each.id);
					}, edited);
				},
				keepEmptied,
				(outcome, reasons) => {
					if (outcome === "changed") {
						settle({ count: 0, refused: [], reasons: [] });
						return;
					}
					const run = stored ?? {
						count,
						refusedCells,
						refusedNames,
						changedRows,
					};
					settle({
						count: run.count,
						refused: [...run.refusedCells.values()],
						reasons,
					});
					if (tells !== undefined)
						tellOnce(reasons, tells === "later" && !answered);
					answered = true;
					if (outcome !== "stored") return;
					clearMarks(
						writes.filter(({ row }) => !run.refusedCells.has(draftId(row))),
					);
					left?.({
						rows: writes
							.filter(({ row }) => !run.changedRows.has(tickId(row)))
							.map(({ row }) => row),
						names: run.refusedNames,
					});
				},
				() => {
					stored = { count, refusedCells, refusedNames, changedRows };
				},
			);
			return { undo: stepUndo(step), settled };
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
			edit: (row, field, value) =>
				void writeCells([{ row, field, value }], { tells: "every" }),
			revert: (row, field) =>
				void write(
					(current) => revertConstraintField(current, row, field),
					false,
					(outcome, refused) => {
						if (outcome === "stored" && refused.length === 0)
							clearMarks([{ row, field }]);
					},
				),
			revertible: () => true,
			editCells: (writes) => {
				const { undo, settled } = writeCells(writes, { tells: "later" });
				return {
					undo,
					settled: settled.then(({ reasons: _, ...each }) => each),
				};
			},
			importRows: (writes, creates, stored) => {
				return writeCells(writes, {
					creates: creates.map((each) => ({
						name: each.name,
						expression: asText(each.expression),
						...(typeof each.description === "string" && {
							description: each.description,
						}),
						id: crypto.randomUUID(),
					})),
					keepEmptied: true,
					left: stored,
					whole: true,
					tells: "every",
				}).undo;
			},
			revertsNames: true,
			revertCells: (cells) =>
				void write(
					(current) => revertConstraintCells(current, cells),
					false,
					(outcome, refused) => {
						if (outcome === "stored" && refused.length === 0) clearMarks(cells);
					},
				),
			rename: (row, to) =>
				void writeCells([{ row, field: "name", value: to }], {
					tells: "every",
				}),
			namesInUse: (key) => {
				const rows = rowsNow();
				return new Set(
					namesTaken(
						rows,
						rows.find((each) => draftId(each) === key),
					),
				);
			},
			nameOf: trimName,
			nameProblem: (text, own) => {
				const problem = constraintNameProblem(text);
				if (problem !== undefined) return problem;
				const key = constraintNameKey(text);
				if (
					own !== undefined &&
					key === constraintNameKey(asText(own.body.name))
				)
					return undefined;
				const held = takenNow(own).get(key);
				return held === undefined ? undefined : t`${held} is already in use.`;
			},
			nameKey: constraintNameKey,
			fieldProblem: (field, text) => {
				if (isExpressionField(CUSTOM_CONSTRAINTS, field))
					return expressionProblem(text) ?? instant(text)?.message;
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
					(outcome, refused) => {
						if (outcome !== "stored") return;
						tell(refused);
						const deleted = rows.filter((row) => !refusedRows.has(tickId(row)));
						trackRemoved(CUSTOM_CONSTRAINTS, deleted.length);
						clearMarks(deleted.map((row) => ({ row })));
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
			// The form says why the first run added nothing; a later run of a write refused
			// here says so in a toast.
			addComponents: async (bodies) => {
				const clashes: { named: string; held: string }[] = [];
				const tellOnce = teller();
				let answered = false;
				const { outcome } = await settledWrite(
					(current, refuse) => {
						clashes.length = 0;
						const added = bodies.reduce((next, body) => {
							const held = constraintNameInUse(body.name, takenIn()(next));
							if (held !== undefined) {
								clashes.push({ named: body.name, held });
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
						return clashes.length > 0 ? current : added;
					},
					["stored", "changed", "refused"],
					(heardOutcome) => {
						tellOnce(
							heardOutcome === "changed"
								? []
								: clashes.map(({ named, held }) => {
										const why = t`${held} is already in use.`;
										return t`${named} was not added: ${why}`;
									}),
							!answered,
						);
						answered = true;
					},
				);
				return outcome !== "changed" && clashes.length > 0
					? { taken: [...new Set(clashes.map(({ held }) => held))] }
					: outcome;
			},
			// Answers once the write is stored, taken out or refused, a refused one waiting in
			// the draft for the next, whose run of it is still told and cleared.
			applyEdit: async (row, writes, to) => {
				const tellOnce = teller();
				const { outcome, refused } = await settledWrite(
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
					["stored", "changed", "refused"],
					(heardOutcome, heardRefused) => {
						if (heardOutcome === "stored" && heardRefused.length === 0)
							clearMarks([
								...writes.map(({ field }) => ({ row, field })),
								...(to === undefined ? [] : [{ row, field: "name" }]),
							]);
						tellOnce(heardRefused);
					},
				);
				if (refused.length > 0) return "told";
				return outcome === "changed" ? "dropped" : "applied";
			},
			retry: () => void write((current) => current),
		};
	}, [
		version,
		reads,
		framework,
		base,
		saved,
		project,
		name,
		fields,
		instant,
		t,
	]);
}
