import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo, useRef } from "react";
import {
	autoColourEntry,
	forgetAutoColour,
	isAutoColour,
	recordAutoColour,
} from "@/features/components/auto-colour";
import { colourFor } from "@/features/components/colour-sequence";
import type {
	EditScope,
	ImportLeft,
	WriteUndo,
} from "@/features/components/use-edit-scope";
import { useTypeReferences } from "@/features/components/use-type-references";
import {
	type CellWrite,
	componentTypeQueryOptions,
	type LoadedRenameScope,
	loadRenameScope,
	nameProblem,
	nextFreeName,
	typedFields,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	type Attributes,
	createComponent,
	createComponents,
	currentName,
	type Draft,
	type DraftRow,
	deletedBy,
	editField,
	editFields,
	findCreate,
	holdTypedFields,
	holdTypedFieldsOf,
	isHeldAsSaved,
	nameIn,
	overlayRows,
	type RenameScope,
	renameComponent,
	revertField,
	revertFields,
	revertName,
	rowCreate,
	sameValue,
} from "@/features/drafts/draft";
import {
	draftKey,
	draftLife,
	draftRevision,
	holdUnload,
	readDraft,
	readDraftRecord,
	subscribeDrafts,
	undoEdit,
	updateDraft,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import {
	stepIsCurrent,
	useDraftUndo,
	watchStep,
} from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { addWithSeries } from "@/features/series/add-with-series";
import { toast } from "@/ui/toast";

const NO_ROWS: readonly ComponentBody[] = [];

// A replay over another tab's draft drops what it cannot apply without saying which.
const NOTHING_LEFT: ImportLeft = { rows: [], names: [] };

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * The draft scope for one component type of a network. Undefined for an earlier
 * version, in a reader, for custom constraints, before `rows` are read, or while they
 * are of a version the network has moved past. `fields` are those the host shows;
 * `rows`, the saved rows it shows and their version.
 */
export function useTypeEditScope({
	project,
	name,
	version,
	framework,
	type,
	fields: shownFields,
	rows,
}: {
	project: string;
	name: string;
	version: string | undefined;
	framework: string;
	type: string;
	fields: readonly FieldDescription[];
	rows: { items: readonly ComponentBody[]; version: string } | undefined;
}): EditScope | undefined {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const reads = useDraftAccessOf({ project, name }) === "reader";
	const networkVersion = network.data?.version_id;
	const { typeItems, componentType, description, tokens, incoming } =
		useTypeReferences(framework, type);
	const base = rows?.version;
	const items = rows?.items ?? NO_ROWS;
	// How often this scope has renamed each created row with no id, and to what last, so
	// a second rename begun before the first landed can tell that from another tab taking
	// the create away.
	const createRenames = useRef(
		new Map<string, { count: number; to: string }>(),
	);
	// Held here so a rename finds them in the cache and writes at once. An earlier
	// version renames nothing.
	useQueries({
		queries: [...new Set(incoming.map((each) => each.type))].map((holder) => ({
			...componentTypeQueryOptions(framework, holder),
			enabled: framework !== "" && version === undefined,
		})),
	});
	return useMemo((): EditScope | undefined => {
		if (
			version !== undefined ||
			reads ||
			base === undefined ||
			type === CUSTOM_CONSTRAINTS
		)
			return undefined;
		// The rows are those of a version the network has moved past, such as one a save
		// just wrote, until they are read again.
		if (networkVersion !== undefined && networkVersion !== base)
			return undefined;
		const clear = (row: DraftRow, field: string) =>
			useSaveVersion
				.getState()
				.clearRefusal(draftKey(project, name), type, row.key, field);
		// Resolves once the edit is stored or taken out of the log. A refused write keeps
		// it there for the next write, which replays it, and calls `refused`. A panel's
		// Apply passes `keepEmptied`, so one that empties the draft keeps its Undo step.
		const write = (
			change: Parameters<typeof updateDraft>[3],
			refused?: () => void,
			keepEmptied = false,
			whole = false,
		) =>
			new Promise<WriteOutcome>((settled) => {
				useDraftUndo.getState().undoable(
					project,
					name,
					() =>
						updateDraft(
							project,
							name,
							base,
							change,
							(outcome) => {
								if (outcome === "refused") refused?.();
								else settled(outcome);
							},
							{ whole },
						),
					keepEmptied,
				);
			});
		// As `write`, but settles a refused write too, for a caller that must answer.
		// `stored` runs once the edit is stored, by a later write's replay if this one is
		// refused.
		const settledWrite = (
			change: Parameters<typeof updateDraft>[3],
			keepEmptied = false,
			stored?: () => void,
			whole = false,
		) =>
			new Promise<WriteOutcome>((done) => {
				void write(change, () => done("refused"), keepEmptied, whole).then(
					(outcome) => {
						if (outcome === "stored") stored?.();
						done(outcome);
					},
				);
			});
		const typed =
			description.data === undefined ? [] : typedFields(description.data, type);
		const holding = (record: Draft, next: Draft, row: DraftRow) => {
			const held = holdTypedFields(
				next,
				record,
				{ type, name: row.key },
				row.saved,
				typed,
				tokens,
			);
			return sameValue(held, record) ? record : held;
		};
		// An entry for a component the version shown lacks, as a stale draft holds, keeps
		// its name too.
		const taken = (draft: Draft | undefined, key: string) =>
			new Set([
				...overlayRows(draft, type, componentType, items)
					.filter((each) => each.key !== key)
					.flatMap((each) => [each.body.name, each.saved?.name ?? each.key]),
				...(draft?.entries ?? [])
					.filter((each) => each.type === type && each.name !== key)
					.flatMap((each) => [each.name, currentName(each)]),
			]);
		// Kept for the draft it was read from: a form checks each of its names on every
		// render.
		let lastTaken:
			| { draft: Draft | undefined; key: string; names: ReadonlySet<string> }
			| undefined;
		const takenNow = (key: string) => {
			const draft = readDraft(project, name);
			if (
				lastTaken === undefined ||
				lastTaken.draft !== draft ||
				lastTaken.key !== key
			)
				lastTaken = { draft, key, names: taken(draft, key) };
			return lastTaken.names;
		};
		const coloursOf = (draft: Draft | undefined, except?: string) =>
			new Set(
				overlayRows(draft, type, componentType, items)
					.filter((each) => each.status !== "deleted" && each.key !== except)
					.flatMap((each) =>
						typeof each.body.color === "string"
							? [each.body.color.trim().toLowerCase()]
							: [],
					),
			);
		const followColour = (draft: Draft, from: string, to: string) => {
			const colour = findCreate(draft, { type, name: to }, undefined)?.body
				.color;
			if (
				typeof colour !== "string" ||
				!isAutoColour(project, name, type, from, colour)
			)
				return draft;
			const next = colourFor(to, coloursOf(draft, to));
			recordAutoColour(project, name, type, to, next);
			return editField(draft, { type, name: to }, "color", next, undefined);
		};
		// A rename and a name's Revert may wait on a read, and apply only to the draft
		// they began on, in this tab or a replay of another tab's, while the row keeps the
		// name it showed.
		// `to` is the name the row ends with; a draft that already holds it needs nothing.
		const renaming = (
			row: DraftRow,
			to: string,
			failed: string,
			change: (
				current: Draft,
				scope: RenameScope,
				refuse: (title: string, description?: string) => Draft,
			) => Draft,
			// Answers a refused write at once rather than waiting for its replay. A replay
			// after that answer cannot read the referrers again, so one that finds they
			// moved refuses the rename, with its toast once the replay is stored.
			answerRefused = false,
			// What still applies once the component already holds `to`, as when another
			// rename of it landed first.
			renamedAlready: (current: Draft) => Draft = (current) => current,
			keepEmptied = false,
			// Runs once the rename is stored, by a later write's replay if this one is
			// refused.
			stored?: () => void,
		) => {
			const key = { type, name: row.key };
			const shown = row.body.name;
			const startBase = readDraftRecord(project, name)?.baseVersion ?? base;
			const life = draftLife(project, name);
			// Another tab can rename the create away and give its name to another, which
			// only the id tells apart; a create the old app wrote has none.
			const createId = row.status === "created" ? row.id : undefined;
			const renamedBefore = createRenames.current.get(row.key)?.count ?? 0;
			// Leaving asks while a read or write is under way, but not once a write is
			// refused; the store's warning says the rest.
			let release = () => {};
			const hold = () => {
				release();
				void holdUnload(
					new Promise<void>((resolve) => {
						release = resolve;
					}),
				);
			};
			const attempt = async (
				retried: boolean,
			): Promise<"applied" | "told" | "dropped"> => {
				let loaded: LoadedRenameScope;
				try {
					loaded = await loadRenameScope(
						queryClient,
						{ project, name, framework },
						componentType,
						incoming,
						readDraft(project, name),
						key,
					);
				} catch {
					toast.add({
						title: failed,
						description: t`The components that name it could not be read.`,
						type: "error",
					});
					return "told";
				}
				// The edit can run more than once; the last run is the one stored.
				let refusal: { title: string; description?: string } | undefined;
				let stale = false;
				let answered = false;
				let refusedWrite = () => {};
				const refusedOnce = new Promise<"refused">((resolve) => {
					refusedWrite = () => resolve("refused");
				});
				const landed = write(
					(current, currentLife) => {
						refusal = undefined;
						stale = false;
						const refuse = (title: string, description?: string) => {
							refusal = { title, description };
							return current;
						};
						if (life !== undefined && currentLife !== life)
							return refuse(
								failed,
								t`The draft was saved, discarded or replaced while the components that name it were read.`,
							);
						const created =
							row.status === "created"
								? findCreate(current, key, createId)
								: undefined;
						if (createId === undefined && created?.id !== undefined)
							return refuse(
								failed,
								t`It was removed while the components that name it were read.`,
							);
						const ours = createRenames.current.get(row.key);
						const moved = () =>
							refuse(
								failed,
								t`The draft moved to another version while the components that name it were read.`,
							);
						if (row.status === "created" && created === undefined) {
							if (
								createId !== undefined ||
								(ours?.count ?? 0) === renamedBefore
							)
								return current;
							if (
								ours?.to !== to ||
								findCreate(current, { type, name: to }, undefined) === undefined
							)
								return refuse(
									failed,
									t`It was renamed again while the components that name it were read.`,
								);
							const rest = renamedAlready(current);
							return rest === current || current.baseVersion === startBase
								? rest
								: moved();
						}
						if (current.baseVersion !== startBase) return moved();
						if (created === undefined && deletedBy(current, key) !== undefined)
							return refuse(
								failed,
								t`It was deleted while the components that name it were read.`,
							);
						const now = created?.name ?? nameIn(current, key);
						if (now === to) return renamedAlready(current);
						if (now !== shown)
							return refuse(
								failed,
								t`It was renamed again while the components that name it were read.`,
							);
						if (!loaded.covers(current, key)) {
							if (retried || answered)
								return refuse(
									failed,
									t`The draft kept changing while the components that name it were read.`,
								);
							stale = true;
							return current;
						}
						const changed = change(current, loaded.scope, refuse);
						const next =
							changed === current || refusal !== undefined
								? changed
								: holding(current, changed, row);
						if (row.status === "created" && next !== current)
							createRenames.current.set(row.key, {
								count: renamedBefore + 1,
								to,
							});
						return next;
					},
					() => {
						release();
						if (answerRefused) refusedWrite();
					},
					keepEmptied,
				);
				void landed.then((later) => {
					if (later !== "stored" || stale || refusal !== undefined) return;
					clear(row, "name");
					stored?.();
				});
				const outcome = await Promise.race([landed, refusedOnce]);
				if (outcome === "refused" && refusal === undefined) {
					answered = true;
					void landed.then((later) => {
						if (later === "stored" && refusal !== undefined)
							toast.add({ ...refusal, type: "error" });
					});
				}
				// "changed" is an Undo taking the rename out of the log, which a retry would
				// put back.
				if (stale && outcome === "stored") {
					hold();
					return attempt(true);
				}
				if (refusal !== undefined) {
					toast.add({ ...refusal, type: "error" });
					return "told";
				}
				return outcome === "changed" ? "dropped" : "applied";
			};
			hold();
			return attempt(false).finally(() => release());
		};
		// Every write, then every create, as one draft change.
		const writeCells = (
			writes: readonly CellWrite[],
			creates: readonly (Attributes & { name: string })[],
		) => {
			let edit: number | undefined;
			let applied: readonly CellWrite[] = [];
			const step = useDraftUndo.getState().undoable(project, name, () => {
				edit = updateDraft(
					project,
					name,
					base,
					(record) => {
						const kept = writes.filter(
							({ row }) =>
								row.status !== "created" ||
								rowCreate(record, type, row) !== undefined,
						);
						applied = kept;
						const edited =
							kept.length === 0
								? record
								: holdTypedFieldsOf(
										editFields(
											record,
											type,
											kept.map(({ row, field, value }) => ({
												name: row.key,
												field,
												value,
												saved: row.saved,
											})),
										),
										record,
										type,
										[
											...new Map(
												kept.map(({ row }) => [row.key, row]),
											).values(),
										].map((row) => ({ name: row.key, saved: row.saved })),
										typed,
										tokens,
									);
						// A replay over another tab's draft can meet a name its rename took.
						const inUse = creates.length === 0 ? undefined : taken(edited, "");
						const next =
							inUse === undefined
								? edited
								: createComponents(
										edited,
										type,
										creates.filter((each) => !inUse.has(each.name)),
									);
						return sameValue(next, record) ? record : next;
					},
					(outcome) => {
						if (outcome === "stored")
							useSaveVersion.getState().clearRefusals(
								draftKey(project, name),
								type,
								applied.map(({ row, field }) => ({ name: row.key, field })),
							);
					},
				);
				return edit;
			});
			return { step, edit };
		};
		const stepUndo = (step: number | undefined): WriteUndo | undefined =>
			step === undefined
				? undefined
				: {
						undo: () => useDraftUndo.getState().undoStep(project, name, step),
						onStale: (listener) => watchStep(project, name, step, listener),
						current: () => stepIsCurrent(project, name, step),
					};
		return {
			key: JSON.stringify([project, name, type, base]),
			project,
			name,
			framework,
			base,
			type,
			tokens,
			fields: shownFields,
			// Checked against the draft the change applies to, which the store can replay it
			// over: a row the draft added takes no edit once another tab drops the create.
			edit: (row, field, value) =>
				write((record) => {
					const key = { type, name: row.key };
					if (
						row.status === "created" &&
						rowCreate(record, type, row) === undefined
					) {
						return record;
					}
					return holding(
						record,
						editField(record, key, field, value, row.saved),
						row,
					);
				}).then((outcome) => {
					if (outcome === "stored") clear(row, field);
					return outcome;
				}),
			revert: (row, field) => {
				const key = { type, name: row.key };
				if (field !== "name") {
					void write((record) =>
						holding(record, revertField(record, key, field), row),
					).then((outcome) => {
						if (outcome === "stored") clear(row, field);
					});
					return;
				}
				if (typeItems === undefined) return;
				const component = row.body.name;
				void renaming(
					row,
					row.key,
					t`Couldn't put back the name of ${component}.`,
					(current, scope) => revertName(current, key, scope),
				);
			},
			revertCells: (cells) => {
				const reverts = cells.map(({ row, field }) => ({
					name: row.key,
					field,
				}));
				const rows = new Map(cells.map(({ row }) => [row.key, row]));
				void write((current) => {
					const held = holdTypedFieldsOf(
						revertFields(current, type, reverts),
						current,
						type,
						[...rows.values()].map((row) => ({
							name: row.key,
							saved: row.saved,
						})),
						typed,
						tokens,
					);
					return sameValue(held, current) ? current : held;
				}).then((outcome) => {
					if (outcome === "stored")
						useSaveVersion
							.getState()
							.clearRefusals(draftKey(project, name), type, reverts);
				});
			},
			editCells: (writes) => ({ undo: stepUndo(writeCells(writes, []).step) }),
			importRows: (writes, creates, stored) => {
				const before = readDraftRecord(project, name);
				const { step, edit } = writeCells(writes, creates);
				stored?.(NOTHING_LEFT);
				if (step !== undefined) return stepUndo(step);
				const after = readDraftRecord(project, name);
				if (after !== undefined || before === undefined) return undefined;
				// The shared history keeps nothing once the draft is empty, so the import
				// takes itself back while nothing else has written.
				const revision = draftRevision(project, name);
				return {
					undo: () => {
						if (draftRevision(project, name) === revision)
							undoEdit(project, name, edit, before);
					},
					onStale: (listener) => {
						const stop = subscribeDrafts(() => {
							if (draftRevision(project, name) === revision) return;
							stop();
							listener();
						});
						return stop;
					},
					current: () => draftRevision(project, name) === revision,
				};
			},
			...(typeItems !== undefined && {
				rename: (row: DraftRow, to: string) => {
					const from = row.body.name;
					const remembered = autoColourEntry(project, name, type, from);
					void renaming(
						row,
						to,
						t`Couldn't rename ${from}.`,
						(current, scope, refuse) =>
							taken(current, row.key).has(to)
								? refuse(
										t`${to} is already in use, so the rename of ${from} was not kept.`,
									)
								: followColour(
										renameComponent(
											current,
											{ type, name: row.key },
											to,
											row.saved,
											scope,
										),
										from,
										to,
									),
						false,
						undefined,
						false,
						() => forgetAutoColour(project, name, type, from, remembered),
					);
				},
			}),
			revertible: (row, field) =>
				!row.followed?.includes(field) &&
				!isHeldAsSaved(
					readDraft(project, name),
					{ type, name: row.key },
					field,
					typed,
				),
			namesInUse: (key) => taken(readDraft(project, name), key),
			nameOf: (text) => text.trim(),
			nameProblem: (text, own) => {
				const held = own?.body.name ?? "";
				return nameProblem(
					text,
					held,
					text.trim() === held ? NO_NAMES : takenNow(own?.key ?? ""),
				);
			},
			nameKey: (text) => text.trim(),
			editable: () => true,
			coloursInUse: (draft = readDraft(project, name)) => coloursOf(draft),
			// The store applies an edit to the draft it shows before writing it, so the
			// name is known, and the row drawn, at once.
			addRow: (base, start) => {
				let added: string | undefined;
				void write((record) => {
					const name = nextFreeName(base, taken(record, ""));
					const next = createComponent(record, type, {
						...start?.(name, record),
						name,
					});
					added = next === record ? undefined : name;
					return next;
				});
				return added;
			},
			addComponents: async (bodies, series) => {
				// The edit runs again on each draft it replays over; the last run is stored.
				let clashes: string[] = [];
				const create = (record: Draft) => {
					const inUse = taken(record, "");
					clashes = bodies
						.map((body) => body.name)
						.filter(
							(each, index, names) =>
								inUse.has(each) || names.indexOf(each) < index,
						);
					return clashes.length > 0
						? record
						: bodies.reduce(
								(draft, body) => createComponent(draft, type, body),
								record,
							);
				};
				const outcome =
					series === undefined || series.held.length === 0
						? await settledWrite(create)
						: await addWithSeries(
								project,
								name,
								base,
								type,
								create,
								bodies.map((body) => body.name),
								series.held,
								series.axis,
							);
				return outcome !== "changed" && clashes.length > 0
					? { taken: [...new Set(clashes)] }
					: outcome;
			},
			applyEdit: async (row, writes, to) => {
				const fields = (draft: Draft, key: string) =>
					editFields(
						draft,
						type,
						writes.map(({ field, value }) => ({
							name: key,
							field,
							value,
							saved: row.saved,
						})),
					);
				const clearWritten = () =>
					useSaveVersion.getState().clearRefusals(
						draftKey(project, name),
						type,
						[
							...writes.map(({ field }) => field),
							...(to === undefined ? [] : ["name"]),
						].map((field) => ({ name: row.key, field })),
					);
				// A rename the grid already made leaves only the fields to write.
				if (to === undefined || to === row.body.name) {
					const outcome = await settledWrite(
						(record) =>
							row.status === "created" &&
							rowCreate(record, type, row) === undefined
								? record
								: holding(record, fields(record, row.key), row),
						true,
						clearWritten,
						true,
					);
					return outcome === "changed" ? "dropped" : "applied";
				}
				const from = row.body.name;
				const remembered = autoColourEntry(project, name, type, from);
				const outcome = await renaming(
					row,
					to,
					t`Couldn't rename ${from}.`,
					(current, scope, refuse) => {
						if (taken(current, row.key).has(to))
							return refuse(
								t`${to} is already in use, so the rename of ${from} was not kept.`,
							);
						const renamed = followColour(
							renameComponent(
								current,
								{ type, name: row.key },
								to,
								row.saved,
								scope,
							),
							from,
							to,
						);
						return fields(renamed, row.status === "created" ? to : row.key);
					},
					true,
					(current) =>
						holding(
							current,
							fields(current, row.status === "created" ? to : row.key),
							row,
						),
					true,
					() => {
						clearWritten();
						forgetAutoColour(project, name, type, from, remembered);
					},
				);
				return outcome;
			},
			retry: () => void write((record) => record),
		};
	}, [
		version,
		reads,
		base,
		networkVersion,
		project,
		name,
		framework,
		typeItems,
		tokens,
		incoming,
		description.data,
		shownFields,
		type,
		componentType,
		items,
		queryClient,
		t,
	]);
}
