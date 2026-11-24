import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useRef } from "react";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	componentTypeQueryOptions,
	incomingFields,
	type LoadedRenameScope,
	loadRenameScope,
	nextFreeName,
	typedFields,
} from "@/features/components/utils";
import {
	createComponent,
	currentName,
	type Draft,
	type DraftRow,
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
	holdUnload,
	readDraft,
	readDraftRecord,
	updateDraft,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftUndo, watchStep } from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { toast } from "@/ui/toast";

const NO_ROWS: readonly ComponentBody[] = [];

// The draft scope for one component type of a network. None for an earlier version,
// before `rows` are read, or while they are of a version the network has moved past.
// `fields` are those the host shows; `rows`, the saved rows it shows and their version.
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
	const networkVersion = network.data?.version_id;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const description = useQuery({
		...componentTypeQueryOptions(framework, type),
		enabled: framework !== "",
	});
	const typeItems = types.data?.items;
	const componentType =
		typeItems?.find((each) => each.url_token === type)?.component_type ?? "";
	const base = rows?.version;
	const items = rows?.items ?? NO_ROWS;
	const referencedBy = description.data?.referenced_by;
	const incoming = useMemo(
		() =>
			typeItems === undefined
				? []
				: incomingFields(
						referencedBy ?? [],
						new Map(
							typeItems.map((each) => [each.component_type, each.url_token]),
						),
					),
		[typeItems, referencedBy],
	);
	const tokens = useMemo(
		() =>
			new Map(
				(typeItems ?? []).map((each) => [each.component_type, each.url_token]),
			),
		[typeItems],
	);

	// How often this tab has renamed each created row with no id, and to what last, so a
	// second rename begun before the first landed can tell that from another tab taking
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
		if (version !== undefined || base === undefined) return undefined;
		// The rows are those of a version the network has moved past, such as one a save
		// just wrote, until they are read again.
		if (networkVersion !== undefined && networkVersion !== base)
			return undefined;
		const clear = (row: DraftRow, field: string) =>
			useSaveVersion
				.getState()
				.clearRefusal(draftKey(project, name), type, row.key, field);
		// Resolves once the edit is stored or taken out of the log. A refused write keeps
		// it there for the next write, which replays it, and calls `refused`.
		const write = (
			change: Parameters<typeof updateDraft>[3],
			refused?: () => void,
		) =>
			new Promise<WriteOutcome>((settled) => {
				useDraftUndo.getState().undoable(project, name, () =>
					updateDraft(project, name, base, change, (outcome) => {
						if (outcome === "refused") refused?.();
						else settled(outcome);
					}),
				);
			});
		// As `write`, but settles a refused write too, for a caller that must answer.
		const settledWrite = (
			change: Parameters<typeof updateDraft>[3],
			refused?: () => void,
		) =>
			new Promise<WriteOutcome>((done) => {
				void write(change, () => {
					refused?.();
					done("refused");
				}).then((outcome) => done(outcome as WriteOutcome));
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
			// Answers a refused write at once rather than waiting for its replay, which
			// would read the referrers again if they moved meanwhile.
			answerRefused = false,
			// What still applies once the component already holds `to`, as when another
			// rename of it landed first.
			renamedAlready: (current: Draft) => Draft = (current) => current,
		) => {
			const key = { type, name: row.key };
			const shown = row.body.name;
			const startBase = readDraftRecord(project, name)?.baseVersion ?? base;
			const life = draftLife(project, name);
			// Another tab can rename the create away and give its name to another, which
			// only the id tells apart; a create `frontend/` wrote has none.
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
				const outcome = await (answerRefused ? settledWrite : write)(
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
						const ours = createRenames.current.get(row.key);
						if (row.status === "created" && created === undefined)
							return createId !== undefined ||
								(ours?.count ?? 0) === renamedBefore ||
								(ours?.to === to &&
									findCreate(current, { type, name: to }, undefined) !==
										undefined)
								? current
								: refuse(
										failed,
										t`It was renamed again while the components that name it were read.`,
									);
						if (current.baseVersion !== startBase)
							return refuse(
								failed,
								t`The draft moved to another version while the components that name it were read.`,
							);
						const now = created?.name ?? nameIn(current, key);
						if (now === to) return renamedAlready(current);
						if (now !== shown)
							return refuse(
								failed,
								t`It was renamed again while the components that name it were read.`,
							);
						if (!loaded.covers(current, key)) {
							if (retried)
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
					() => release(),
				);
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
				if (outcome === "stored") clear(row, "name");
				return outcome === "changed" ? "dropped" : "applied";
			};
			hold();
			return attempt(false).finally(() => release());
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
			editCells: (writes) => {
				const step = useDraftUndo.getState().undoable(project, name, () =>
					updateDraft(
						project,
						name,
						base,
						(record) => {
							const kept = writes.filter(
								({ row }) =>
									row.status !== "created" ||
									rowCreate(record, type, row) !== undefined,
							);
							if (kept.length === 0) return record;
							const edited = editFields(
								record,
								type,
								kept.map(({ row, field, value }) => ({
									name: row.key,
									field,
									value,
									saved: row.saved,
								})),
							);
							const held =
								typed.length === 0
									? edited
									: holdTypedFieldsOf(
											edited,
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
							return sameValue(held, record) ? record : held;
						},
						(outcome) => {
							if (outcome === "stored")
								useSaveVersion.getState().clearRefusals(
									draftKey(project, name),
									type,
									writes.map(({ row, field }) => ({ name: row.key, field })),
								);
						},
					),
				);
				return step === undefined
					? undefined
					: {
							undo: () => useDraftUndo.getState().undoStep(project, name, step),
							onStale: (listener) => watchStep(project, name, step, listener),
						};
			},
			...(typeItems !== undefined && {
				rename: (row: DraftRow, to: string) => {
					const from = row.body.name;
					void renaming(
						row,
						to,
						t`Couldn't rename ${from}.`,
						(current, scope, refuse) =>
							taken(current, row.key).has(to)
								? refuse(
										t`${to} is already in use, so the rename of ${from} was not kept.`,
									)
								: renameComponent(
										current,
										{ type, name: row.key },
										to,
										row.saved,
										scope,
									),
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
			// The store applies an edit to the draft it shows before writing it, so the
			// name is known, and the row drawn, at once.
			addRow: (base) => {
				let added: string | undefined;
				void write((record) => {
					const name = nextFreeName(base, taken(record, ""));
					const next = createComponent(record, type, { name });
					added = next === record ? undefined : name;
					return next;
				});
				return added;
			},
			addComponents: (bodies) =>
				settledWrite((record) =>
					bodies.reduce(
						(draft, body) => createComponent(draft, type, body),
						record,
					),
				),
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
					const outcome = await settledWrite((record) =>
						row.status === "created" &&
						rowCreate(record, type, row) === undefined
							? record
							: holding(record, fields(record, row.key), row),
					);
					if (outcome === "changed") return "dropped";
					clearWritten();
					return "applied";
				}
				const from = row.body.name;
				const outcome = await renaming(
					row,
					to,
					t`Couldn't rename ${from}.`,
					(current, scope, refuse) => {
						if (taken(current, row.key).has(to))
							return refuse(
								t`${to} is already in use, so the rename of ${from} was not kept.`,
							);
						const renamed = renameComponent(
							current,
							{ type, name: row.key },
							to,
							row.saved,
							scope,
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
				);
				if (outcome === "applied") clearWritten();
				return outcome;
			},
			retry: () => void write((record) => record),
		};
	}, [
		version,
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
