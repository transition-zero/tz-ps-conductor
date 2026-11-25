import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
	ComponentPanelProps,
	PanelMode,
} from "@/features/component-panel/component-panel";
import { BOXED, MOST_NAMES } from "@/features/component-panel/constants";
import {
	GroupedFields,
	type Reveal,
} from "@/features/component-panel/grouped-fields";
import {
	type NameEntry,
	NamesField,
} from "@/features/component-panel/names-field";
import { PanelControl } from "@/features/component-panel/panel-control";
import {
	namesCarrier,
	type PanelField,
	panelFields,
} from "@/features/component-panel/panel-fields";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { PanelRow } from "@/features/component-panel/panel-row";
import {
	type ReferenceNames,
	useReferenceNames,
} from "@/features/component-panel/use-reference-names";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeNoun } from "@/features/components/use-range-writes";
import {
	hasNoValue,
	nameAfter,
	nameProblem,
	nextFreeName,
	parseTyped,
	senseWarning,
	stepsOf,
	unboundedAsGlyph,
} from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { Button } from "@/ui/button";
import { FieldError, FieldDescription as FieldNote } from "@/ui/field";
import { InputGroup, InputGroupInput } from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { toast } from "@/ui/toast";

type Texts = Record<string, string>;
// A separate field's texts, by `keyOf` its name and then by `NameEntry.id`.
type Separate = Record<string, Record<number, string>>;

const MOST_LISTED = 5;

const spliced = <T,>(
	items: readonly T[],
	start: number,
	removed: number,
	added: readonly T[] = [],
): T[] => [...items.slice(0, start), ...added, ...items.slice(start + removed)];

interface FormValues {
	names: NameEntry[];
	values: Texts;
	separate: Separate;
}

// TanStack Form reads `.` and `[` in a field's name as a path, as a Calliope
// dimensioned attribute such as `cost_flow_cap[costs=monetary]` holds.
const keyOf = (name: string) =>
	name.replace(
		/[^A-Za-z0-9_]/g,
		(char) => `$${char.charCodeAt(0).toString(16)}$`,
	);

// A series-only field takes no single value, so the panel cannot set it.
const offered = (field: FieldDescription) =>
	!field.is_output && field.series_support !== "required";

const isCurve = (value: unknown) => typeof value === "object" && value !== null;

function textsOf(
	fields: readonly FieldDescription[],
	row: DraftRow | undefined,
): Texts {
	return Object.fromEntries(
		fields.map((field) => {
			const value = row?.body[field.name];
			return [
				keyOf(field.name),
				value === null || value === undefined || isCurve(value)
					? ""
					: unboundedAsGlyph(field, String(value)),
			];
		}),
	);
}

export function FormPanel({
	mode,
	description,
	fields,
	series,
	shownColumns,
	colours,
	headingId,
	closeContainer,
	editing,
	writable = true,
	noun,
	add,
	liveRow = (row) => row,
	onAdded,
	onUnsavedChange,
	onDone,
	onCancel,
	typeName,
}: ComponentPanelProps & {
	mode: Extract<PanelMode, { kind: "add" | "edit" }>;
	description: ComponentTypeDescription;
	shownColumns: ReadonlySet<string>;
	editing: EditScope;
	noun: TypeNoun;
	typeName: string;
}) {
	const { t, i18n } = useLingui();
	const row = mode.kind === "add" ? mode.source : mode.row;
	const editRow = mode.kind === "edit" ? mode.row : undefined;
	const componentType = description.component_type;
	// The fields and series as the panel opened, so a port member or series that comes
	// or goes meanwhile neither shows a field nor takes a typed change with it.
	const [opened] = useState(fields);
	const [openedSeries] = useState(series);
	const { heldSeries, curves, inputs } = useMemo(() => {
		const held = (field: FieldDescription) =>
			row !== undefined &&
			stepsOf(openedSeries, field.name, row.key) !== undefined;
		const curves =
			row === undefined
				? []
				: opened.filter((field) => isCurve(row.body[field.name]));
		return {
			heldSeries: opened.filter(held),
			curves,
			inputs: opened.filter(
				(field) =>
					offered(field) &&
					!(editRow !== undefined && held(field)) &&
					!(editRow !== undefined && curves.includes(field)),
			),
		};
	}, [opened, openedSeries, row, editRow]);
	const references = useReferenceNames(editing, inputs);
	const inUse = editing.namesInUse(editRow?.key ?? "");
	const { one, other } = noun;
	const base = t`New ${one}`;
	const [defaults] = useState<FormValues>(() => ({
		names: [
			{
				id: 0,
				text:
					editRow !== undefined
						? editRow.body.name
						: nextFreeName(row?.body.name ?? base, inUse),
			},
		],
		values: textsOf(inputs, row),
		separate: {},
	}));
	const nextId = useRef(1);
	const [touched, setTouched] = useState<ReadonlySet<number>>(new Set());
	const [focusName, setFocusName] = useState<number>();
	// Fixed at opening, so hiding a column does not unmount a field holding text.
	const [listed] = useState(() =>
		panelFields(
			description,
			inputs,
			row?.body,
			new Set(heldSeries.map((field) => field.name)),
			shownColumns,
		),
	);
	// Edit leaves a series or curve to its own editor, but its group still counts it.
	const [heldFields] = useState(() =>
		editRow === undefined
			? []
			: panelFields(
					description,
					opened.filter(
						(field) => heldSeries.includes(field) || curves.includes(field),
					),
					row?.body,
					new Set(),
					shownColumns,
				),
	);
	const [all, setAll] = useState(false);
	const [problem, setProblem] = useState<string>();
	const [reveal, setReveal] = useState<Reveal>({
		round: 0,
		fields: new Set(),
		lead: false,
	});
	const formElement = useRef<HTMLFormElement>(null);
	const focusedRound = useRef(0);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const nameErrors = (names: readonly NameEntry[]) => {
		const trimmed = names.map((entry) => entry.text.trim());
		return trimmed.map(
			(name, index) =>
				nameProblem(name, editRow?.body.name ?? "", inUse) ??
				(trimmed.indexOf(name) < index
					? t`${name} is listed twice.`
					: undefined),
		);
	};
	// A blank name is numbered, and so is a name another cell's label shares, until
	// every label is distinct: a name takes its number once, which no other label ends
	// with.
	const cellNames = (names: readonly NameEntry[]) => {
		const numberAt = (at: number) => {
			const number = i18n.number(at + 1);
			return t`Name ${number}`;
		};
		const trimmed = names.map((entry) => entry.text.trim());
		let labels = trimmed.map((name, at) => name || numberAt(at));
		for (;;) {
			const next = labels.map((label, at) => {
				if (
					label !== trimmed[at] ||
					labels.every((other, each) => each === at || other !== label)
				)
					return label;
				const numbered = numberAt(at);
				return t`${label} (${numbered})`;
			});
			if (next.every((label, at) => label === labels[at])) return labels;
			labels = next;
		}
	};
	const firstNameError = (names: readonly NameEntry[]) =>
		nameErrors(names).find((error) => error !== undefined);
	// A name the targets lack refuses a required reference, which waits for the names,
	// and warns of an advisory one.
	const unlisted = (field: FieldDescription, text: string) => {
		const listed = references.get(field.name);
		const trimmed = text.trim();
		return listed?.names !== undefined &&
			trimmed !== "" &&
			!listed.names.has(trimmed)
			? { kinds: listed.kinds, name: trimmed }
			: undefined;
	};
	const valueError = (field: FieldDescription, text: string) => {
		const parsed = parseTyped(field, text);
		if ("error" in parsed) return parsed.error;
		const listed = references.get(field.name);
		// An untouched reference in an Edit may name a saved component the draft
		// renames, which the save's cascade moves.
		const untouched =
			editRow !== undefined && text === defaults.values[keyOf(field.name)];
		if (
			listed === undefined ||
			field.references?.strength !== "required" ||
			text.trim() === "" ||
			untouched
		)
			return undefined;
		const { kinds } = listed;
		if (listed.failed) return t`The ${kinds} names could not be read.`;
		if (listed.names === undefined) return t`Reading the ${kinds} names…`;
		const missing = unlisted(field, text);
		if (missing === undefined) return undefined;
		const { name } = missing;
		return t`No ${kinds} named ${name}.`;
	};
	const referenceWarning = (field: FieldDescription, text: string) => {
		const missing = unlisted(field, text);
		if (missing === undefined || field.references?.strength !== "advisory")
			return undefined;
		const { kinds, name } = missing;
		return t`No ${kinds} named ${name}; saving will warn, not refuse.`;
	};
	// A separate field is checked cell by cell instead.
	const sharedError = (field: FieldDescription, text: string) =>
		form.state.values.separate[keyOf(field.name)] === undefined
			? valueError(field, text)
			: undefined;
	const parsedValue = (field: FieldDescription, text: string) => {
		const parsed = parseTyped(field, text);
		return "value" in parsed ? parsed.value : null;
	};

	const submitEdit = async (edited: DraftRow, value: FormValues) => {
		const shown = edited.body.name;
		const live = liveRow(edited);
		if (
			live === undefined ||
			live.status === "deleted" ||
			(edited.status === "created") !== (live.status === "created")
		) {
			setProblem(
				t`${shown} is no longer in the draft, so nothing was applied.`,
			);
			return;
		}
		const writes = inputs.flatMap((field) => {
			const text = value.values[keyOf(field.name)] ?? "";
			return text === defaults.values[keyOf(field.name)]
				? []
				: [{ field: field.name, value: parsedValue(field, text) }];
		});
		const seriesNow = inputs.filter(
			(field) =>
				writes.some((each) => each.field === field.name) &&
				stepsOf(series, field.name, edited.key) !== undefined,
		);
		if (seriesNow.length > 0) {
			const names = listOf(seriesNow);
			setProblem(
				t`These now hold a series, which the panel does not edit: ${names}. Put back their values to apply the rest.`,
			);
			return;
		}
		const name = value.names[0]?.text.trim() ?? "";
		const to = name === defaults.names[0]?.text ? undefined : name;
		if (writes.length === 0 && to === undefined) {
			onDone?.();
			return;
		}
		const outcome = await editing.applyEdit(live, writes, to);
		if (!mounted.current) return;
		if (outcome === "applied") onDone?.();
		else if (outcome === "dropped")
			setProblem(t`The change to ${shown} was not applied.`);
	};

	const refusedCells = (value: FormValues) =>
		inputs.flatMap((field) => {
			const cells = value.separate[keyOf(field.name)];
			if (cells === undefined) return [];
			const labels = cellNames(value.names);
			return value.names.flatMap((entry, index) => {
				const refused = valueError(field, cells[entry.id] ?? "");
				return refused === undefined
					? []
					: [{ field, name: labels[index] ?? "", refused }];
			});
		});

	const submitAdd = async (value: FormValues) => {
		const [first, ...rest] = refusedCells(value);
		if (first !== undefined) {
			const display = first.field.display_name;
			const { name, refused } = first;
			setProblem(t`${display} for ${name}: ${refused}`);
			setReveal((last) => ({
				round: last.round + 1,
				lead: false,
				fields: new Set([first, ...rest].map((cell) => cell.field.name)),
			}));
			return;
		}
		const bodyOf = (texts: (field: FieldDescription) => string | undefined) =>
			Object.fromEntries(
				inputs.flatMap((field) => {
					const text = texts(field);
					const parsed = text === undefined ? null : parsedValue(field, text);
					return parsed === null ? [] : [[field.name, parsed] as const];
				}),
			);
		const shared = bodyOf((field) =>
			value.separate[keyOf(field.name)] === undefined
				? (value.values[keyOf(field.name)] ?? "")
				: undefined,
		);
		const names = value.names.map((entry) => entry.text.trim());
		if (add === undefined) return;
		const outcome = await add(
			value.names.map((entry, index) => ({
				...shared,
				...bodyOf((field) => value.separate[keyOf(field.name)]?.[entry.id]),
				name: names[index] ?? "",
			})),
		);
		if (outcome === "changed") {
			if (mounted.current)
				setProblem(
					t`The draft changed before this was added, so nothing was added.`,
				);
			return;
		}
		if (typeof outcome === "object") {
			if (mounted.current) {
				const inUse = listNames(outcome.taken);
				setProblem(
					plural(outcome.taken.length, {
						one: `${inUse} is already in use, so nothing was added.`,
						other: `${inUse} are already in use, so nothing was added.`,
					}),
				);
			}
			return;
		}
		onAdded?.(names, mounted.current);
		if (names.length > 1) {
			toast.add({
				title: plural(names.length, {
					one: `Added # ${one} to your draft.`,
					other: `Added # ${other} to your draft.`,
				}),
				type: "success",
			});
		}
		if (mounted.current) onDone?.();
	};

	const form = useForm({
		defaultValues: defaults,
		canSubmitWhenInvalid: true,
		onSubmit: async ({ value }) => {
			setProblem(undefined);
			if (editRow !== undefined) await submitEdit(editRow, value);
			else await submitAdd(value);
		},
		onSubmitInvalid: ({ value, formApi }) => {
			setProblem(undefined);
			const metas = formApi.state.fieldMeta;
			setReveal((last) => ({
				round: last.round + 1,
				lead: firstNameError(value.names) !== undefined,
				fields: new Set([
					...listed
						.filter(
							(each) =>
								(metas[`values.${keyOf(each.field.name)}`]?.errors.length ??
									0) > 0,
						)
						.map((each) => each.field.name),
					...refusedCells(value).map((cell) => cell.field.name),
				]),
			}));
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const attempted = useStore(
		form.store,
		(state) => state.submissionAttempts > 0,
	);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	useEffect(() => {
		if (reveal.round === focusedRound.current || submitting) return;
		focusedRound.current = reveal.round;
		formElement.current
			?.querySelector<HTMLElement>('[aria-invalid="true"]')
			?.focus();
	}, [reveal.round, submitting]);
	// A separate field's shared input is not checked, so its error clears on a switch.
	const recheck = (keys: readonly string[]) => {
		for (const key of keys) void form.validateField(`values.${key}`, "change");
	};
	const toggleSeparate = (field: FieldDescription) => {
		const key = keyOf(field.name);
		const { separate, names } = form.state.values;
		const cells = separate[key];
		if (cells === undefined) {
			const text = form.getFieldValue(`values.${key}`) ?? "";
			form.setFieldValue("separate", {
				...separate,
				[key]: Object.fromEntries(names.map((entry) => [entry.id, text])),
			});
		} else {
			const { [key]: _, ...rest } = separate;
			form.setFieldValue("separate", rest);
			form.setFieldValue(`values.${key}`, cells[names[0]?.id ?? -1] ?? "");
		}
		recheck([key]);
	};
	const reshapeSeparate = (
		update: (cells: Record<number, string>) => Record<number, string>,
	) =>
		form.setFieldValue("separate", (current) =>
			Object.fromEntries(
				Object.entries(current).map(([key, cells]) => [key, update(cells)]),
			),
		);
	// Down to one name, each separate field takes that name's text as its single value.
	const singleFrom = (entry: NameEntry) => {
		const { separate } = form.state.values;
		form.setFieldValue("separate", {});
		for (const [key, cells] of Object.entries(separate))
			form.setFieldValue(`values.${key}`, cells[entry.id] ?? "");
		recheck(Object.keys(separate));
	};
	// A reference's check waits on its names, so it runs again once they are read.
	useEffect(() => {
		for (const [field] of references) {
			const key = keyOf(field);
			if ((form.getFieldValue(`values.${key}`) ?? "") !== "")
				void form.validateField(`values.${key}`, "change");
		}
	}, [references, form]);
	const unsaved =
		values.names.length !== 1 ||
		Object.keys(values.separate).length > 0 ||
		values.names[0]?.text !== defaults.names[0]?.text ||
		inputs.some(
			(field) =>
				values.values[keyOf(field.name)] !== defaults.values[keyOf(field.name)],
		);
	useEffect(() => {
		onUnsavedChange?.(unsaved);
	}, [unsaved, onUnsavedChange]);
	useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);
	function listNames(named: readonly string[]) {
		const more = i18n.number(named.length - MOST_LISTED + 1);
		const shown =
			named.length <= MOST_LISTED
				? named
				: [...named.slice(0, MOST_LISTED - 1), t`${more} more`];
		const head = shown.slice(0, -1).join(", ");
		const last = shown.at(-1);
		return shown.length > 1 ? t`${head} and ${last}` : last;
	}

	const count = values.names.length;
	// What each name will submit: its own value for a separate field, else the shared one.
	const senseWarnings = values.names.map((entry) => ({
		name: entry.text.trim(),
		warning: senseWarning(
			componentType,
			inputs,
			Object.fromEntries(
				inputs.map((field) => {
					const key = keyOf(field.name);
					const cells = values.separate[key];
					return [
						field.name,
						(cells === undefined ? values.values[key] : cells[entry.id]) ?? "",
					];
				}),
			),
		),
	}));
	const warned = senseWarnings.filter((each) => each.warning !== undefined);
	const warnedNames = listNames(warned.map((each) => each.name));
	const sense =
		warned.length === count
			? warned[0]?.warning
			: warned.length > 0
				? t`With == the total is held at the constant for ${warnedNames}; a cap needs <=.`
				: undefined;
	// A field the source holds as a series is not copied, so it takes no values per name.
	const splittable = (field: FieldDescription) =>
		editRow === undefined &&
		count > 1 &&
		!heldSeries.some((held) => held.name === field.name);

	const title =
		row === undefined
			? t`Add ${other}`
			: editRow !== undefined
				? t`Edit ${row.body.name}`
				: t`Duplicate ${row.body.name}`;

	const renderField = ({ field }: PanelField) => (
		<form.Field
			key={field.name}
			name={`values.${keyOf(field.name)}`}
			validators={{
				onChange: ({ value }) => sharedError(field, value ?? ""),
				onSubmit: ({ value }) => sharedError(field, value ?? ""),
			}}
		>
			{(input) => {
				const id = `add-panel-${field.name}`;
				const display = field.display_name;
				const cells = values.separate[keyOf(field.name)];
				const action = splittable(field) ? (
					<Button
						type="button"
						variant="link"
						size="xs"
						className="h-auto p-0"
						aria-label={
							cells === undefined
								? t`Separate values for ${display}`
								: t`Single value for ${display}`
						}
						onClick={() => toggleSeparate(field)}
					>
						{cells === undefined ? t`Separate values` : t`Single value`}
					</Button>
				) : undefined;
				if (cells !== undefined) {
					const labels = cellNames(values.names);
					return (
						<PanelRow
							id={id}
							label={display}
							attribute={field.name}
							description={field.description}
							unit={field.unit}
							required={field.required === true}
							action={action}
							warning={field.name === "sense" ? sense : undefined}
							group
						>
							{values.names.map((entry, index) => (
								<SeparateCell
									key={entry.id}
									id={`${id}-${entry.id}`}
									field={field}
									name={labels[index] ?? ""}
									text={cells[entry.id] ?? ""}
									error={
										attempted
											? valueError(field, cells[entry.id] ?? "")
											: undefined
									}
									warning={referenceWarning(field, cells[entry.id] ?? "")}
									listed={references.get(field.name)}
									disabled={submitting}
									colours={namesCarrier(field) ? colours : undefined}
									onText={(text) =>
										form.setFieldValue("separate", (current) => ({
											...current,
											[keyOf(field.name)]: {
												...current[keyOf(field.name)],
												[entry.id]: text,
											},
										}))
									}
								/>
							))}
						</PanelRow>
					);
				}
				const error = attempted ? input.state.meta.errors[0] : undefined;
				const text = input.state.value ?? "";
				const warning =
					(field.name === "sense" ? sense : undefined) ??
					referenceWarning(field, text);
				const listed = references.get(field.name);
				const typed = text.trim();
				return (
					<PanelRow
						id={id}
						label={display}
						attribute={field.name}
						description={field.description}
						unit={field.unit}
						required={field.required === true}
						action={action}
						error={typeof error === "string" ? error : undefined}
						warning={warning}
						retry={
							error !== undefined && listed?.failed === true
								? listed.retry
								: undefined
						}
					>
						<PanelControl
							id={id}
							describedBy={describedBy(id, error, warning)}
							field={field}
							listed={listed}
							text={text}
							readOnly={false}
							disabled={submitting}
							invalid={error !== undefined}
							onText={input.handleChange}
							colour={
								namesCarrier(field) && colours?.has(typed)
									? (colours.get(typed) ?? null)
									: undefined
							}
						/>
					</PanelRow>
				);
			}}
		</form.Field>
	);

	const names = (
		<form.Field
			name="names"
			validators={{
				onChange: ({ value }) => firstNameError(value),
				onSubmit: ({ value }) => firstNameError(value),
			}}
		>
			{(input) => {
				const entries = input.state.value;
				const errors = nameErrors(entries);
				if (editRow !== undefined) {
					const id = "add-panel-name";
					const error = attempted ? errors[0] : undefined;
					return (
						<PanelRow id={id} label={t`Name`} required error={error}>
							<InputGroup className={BOXED}>
								<InputGroupInput
									id={id}
									className="px-3"
									autoFocus
									value={entries[0]?.text ?? ""}
									aria-required
									aria-invalid={error !== undefined}
									aria-describedby={
										error === undefined ? undefined : `${id}-error`
									}
									disabled={editing.rename === undefined}
									onChange={(event) =>
										input.handleChange([{ id: 0, text: event.target.value }])
									}
								/>
							</InputGroup>
						</PanelRow>
					);
				}
				const fresh = (texts: readonly string[]) =>
					texts.map((text) => ({ id: nextId.current++, text }));
				const forget = (id: number) =>
					setTouched((current) => {
						const rest = new Set(current);
						rest.delete(id);
						return rest;
					});
				const touch = (touchedNow: readonly NameEntry[]) =>
					setTouched(
						(current) =>
							new Set([...current, ...touchedNow.map((entry) => entry.id)]),
					);
				return (
					<NamesField
						names={entries}
						errors={entries.map((entry, index) =>
							attempted ||
							touched.has(entry.id) ||
							entries.some(
								(other, earlier) =>
									earlier < index &&
									other.text.trim() === entry.text.trim() &&
									touched.has(other.id),
							)
								? errors[index]
								: undefined,
						)}
						focus={focusName}
						onFocused={() => setFocusName(undefined)}
						onChange={(index, text) => {
							const entry = entries[index];
							if (entry === undefined) return;
							input.handleChange(
								spliced(entries, index, 1, [{ ...entry, text }]),
							);
							touch([entry]);
						}}
						onAdd={(after) => {
							const trimmed = entries.map((entry) => entry.text.trim());
							const taken = new Set([...inUse, ...trimmed]);
							const added = fresh([
								nameAfter(trimmed[after] ?? "", taken, base),
							]);
							const above = entries[after]?.id ?? -1;
							reshapeSeparate((cells) => ({
								...cells,
								...Object.fromEntries(
									added.map((entry) => [entry.id, cells[above] ?? ""]),
								),
							}));
							input.handleChange(spliced(entries, after + 1, 0, added));
							setFocusName(added[0]?.id);
						}}
						onRemove={(index) => {
							const kept = spliced(entries, index, 1);
							const [only] = kept;
							const removed = entries[index]?.id ?? -1;
							if (kept.length === 1 && only !== undefined) singleFrom(only);
							else reshapeSeparate(({ [removed]: _, ...cells }) => cells);
							forget(removed);
							input.handleChange(kept);
							setFocusName(kept[Math.max(0, index - 1)]?.id);
						}}
						onPaste={(index, lines) => {
							const added = fresh(
								lines.slice(0, MOST_NAMES - entries.length + 1),
							);
							const pasted = entries[index]?.id ?? -1;
							reshapeSeparate(({ [pasted]: inherited, ...cells }) => ({
								...cells,
								...Object.fromEntries(
									added.map((entry) => [entry.id, inherited ?? ""]),
								),
							}));
							forget(pasted);
							input.handleChange(spliced(entries, index, 1, added));
							touch(added);
							setFocusName(added.at(-1)?.id);
						}}
					/>
				);
			}}
		</form.Field>
	);

	const list = listNames(
		values.names
			.map((entry) => entry.text.trim())
			.filter((name) => name !== ""),
	);

	return (
		<form
			ref={formElement}
			noValidate
			aria-labelledby={headingId}
			aria-busy={submitting}
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				if (writable) void form.handleSubmit();
			}}
			// An open list's own Escape closes the list, not the panel.
			onKeyDown={(event) => {
				const target = event.target as HTMLElement;
				if (
					event.key !== "Escape" ||
					event.defaultPrevented ||
					submitting ||
					(target.getAttribute("role") === "combobox" &&
						target.getAttribute("aria-expanded") === "true")
				)
					return;
				event.preventDefault();
				onCancel?.();
			}}
		>
			<PanelHeader
				glyph={description.display.glyph}
				title={title}
				typeName={typeName}
				headingId={headingId}
				onClose={onCancel}
				closeContainer={closeContainer}
				closeDisabled={submitting}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<fieldset disabled={submitting} className="flex flex-col">
					{heldSeries.length > 0 && (
						<p className="px-4 pt-3 text-muted-foreground">
							{editRow === undefined
								? t`Series are not copied: ${listOf(heldSeries)}.`
								: t`Series are not edited here: ${listOf(heldSeries)}.`}
						</p>
					)}
					{curves.length > 0 && (
						<p className="px-4 pt-3 text-muted-foreground">
							{editRow === undefined
								? t`Curves are not copied: ${listOf(curves)}.`
								: t`Curves are not edited here: ${listOf(curves)}.`}
						</p>
					)}
					<GroupedFields
						listed={listed}
						renderField={renderField}
						lead={names}
						leadSet={values.names.some((entry) => entry.text.trim() !== "")}
						unlisted={heldFields}
						isSet={({ field }) => {
							const cells = values.separate[keyOf(field.name)];
							const set = (text: string | undefined) =>
								!hasNoValue(field, text?.trim() || null);
							return cells === undefined
								? set(values.values[keyOf(field.name)])
								: Object.values(cells).some(set);
						}}
						reveal={reveal}
						all={all}
						onShowAll={() => setAll(true)}
						searchable
					/>
				</fieldset>
			</ScrollArea>
			{problem !== undefined && (
				<p role="alert" className="border-t px-4 py-2 text-destructive text-sm">
					{problem}
				</p>
			)}
			<div className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-5 py-3">
				{count > 1 && list !== undefined && (
					<p className="basis-full text-muted-foreground text-sm">
						{t`Adds ${list}.`}
					</p>
				)}
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={submitting}
					onClick={onCancel}
				>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg" disabled={submitting || !writable}>
					{submitting
						? editRow !== undefined
							? t`Applying to draft…`
							: t`Adding to draft…`
						: editRow !== undefined
							? t`Apply to draft`
							: count > 1
								? plural(count, {
										one: `Add # ${one} to draft`,
										other: `Add # ${other} to draft`,
									})
								: t`Add to draft`}
				</Button>
			</div>
		</form>
	);
}

function SeparateCell({
	id,
	field,
	name,
	text,
	error,
	warning,
	listed,
	disabled,
	colours,
	onText,
}: {
	id: string;
	field: FieldDescription;
	name: string;
	text: string;
	error: string | undefined;
	warning: string | undefined;
	listed: ReferenceNames | undefined;
	disabled: boolean;
	colours: ComponentPanelProps["colours"];
	onText: (text: string) => void;
}) {
	const { t } = useLingui();
	const display = field.display_name;
	const typed = text.trim();
	const kinds = listed?.kinds;
	const unread =
		error === undefined && listed?.failed === true
			? t`The ${kinds} names could not be read.`
			: undefined;
	const note = warning ?? unread;
	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center gap-2">
				<span className="w-24 shrink-0 truncate text-muted-foreground text-xs">
					{name}
				</span>
				<div className="min-w-0 flex-1">
					<PanelControl
						id={id}
						label={t`${display} for ${name}`}
						describedBy={describedBy(id, error, note)}
						field={field}
						listed={listed}
						text={text}
						readOnly={false}
						disabled={disabled}
						invalid={error !== undefined}
						onText={onText}
						compact
						colour={
							colours?.has(typed) ? (colours.get(typed) ?? null) : undefined
						}
					/>
				</div>
			</div>
			{error !== undefined && (
				<FieldError id={`${id}-error`} className="text-xs">
					{error}
					{listed?.failed === true && (
						<Button
							type="button"
							variant="link"
							size="xs"
							className="h-auto p-0"
							onClick={listed.retry}
						>
							{t`Try again`}
						</Button>
					)}
				</FieldError>
			)}
			{note !== undefined && (
				<FieldNote id={`${id}-warning`} className="text-warning-text text-xs">
					{note}
					{unread !== undefined && (
						<Button
							type="button"
							variant="link"
							size="xs"
							className="h-auto p-0"
							onClick={listed?.retry}
						>
							{t`Try again`}
						</Button>
					)}
				</FieldNote>
			)}
		</div>
	);
}

function listOf(fields: readonly FieldDescription[]) {
	return fields.map((field) => field.display_name).join(", ");
}

function describedBy(id: string, error: unknown, warning: string | undefined) {
	const ids = [
		...(error === undefined ? [] : [`${id}-error`]),
		...(warning === undefined ? [] : [`${id}-warning`]),
	];
	return ids.length === 0 ? undefined : ids.join(" ");
}
