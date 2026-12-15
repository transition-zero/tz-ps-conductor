import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import type {
	ComponentTypeDescription,
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	ComponentPanelProps,
	PanelMode,
} from "@/features/component-panel/component-panel";
import { BOXED, MOST_NAMES } from "@/features/component-panel/constants";
import { ExpressionField } from "@/features/component-panel/expression-field";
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
	panelFieldId,
	panelFields,
} from "@/features/component-panel/panel-fields";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { PanelNotes } from "@/features/component-panel/panel-notes";
import { PanelRow } from "@/features/component-panel/panel-row";
import { SeriesField } from "@/features/component-panel/series-field";
import {
	type ReferenceNames,
	useReferenceNames,
} from "@/features/component-panel/use-reference-names";
import { colourFor } from "@/features/components/colour-sequence";
import { DraftMark } from "@/features/components/draft-mark";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeNoun } from "@/features/components/use-range-writes";
import type { TypeSeries } from "@/features/components/utils";
import {
	canStartSeries,
	hasNoValue,
	loneReferenceTarget,
	nameAfter,
	nextFreeName,
	parseTyped,
	senseWarning,
	stepsOf,
	unboundedAsGlyph,
} from "@/features/components/utils";
import {
	isExpressionField,
	isMultilineField,
} from "@/features/constraints/constraint-fields";
import { useConstraintCheckContext } from "@/features/constraints/use-constraint-check-context";
import type { DraftRow } from "@/features/drafts/draft";
import { componentPart, seriesPart } from "@/features/drafts/record";
import {
	type AxisFingerprint,
	axisFingerprint,
	changedSeries,
	seriesAt,
	seriesPartAt,
} from "@/features/drafts/series-draft";
import { readDraftRecord } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { CopySeriesDialog } from "@/features/series/copy-series-dialog";
import { LoadSeriesDialog } from "@/features/series/load-series-dialog";
import { SeriesPanelFailed } from "@/features/series/series-panel";
import { useSourceSeries } from "@/features/series/use-source-series";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { FieldError, FieldDescription as FieldNote } from "@/ui/field";
import { CopyIcon, FileUpIcon, PlusIcon } from "@/ui/icons";
import { InputGroup, InputGroupInput } from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { toast } from "@/ui/toast";

const COLOUR = "color";
const isColour = (field: FieldDescription) => field.name === COLOUR;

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

// A series the panel holds for a component it has not added yet, by the field's name.
type Pending = Readonly<
	Record<
		string,
		{ values: readonly ExtendedFloat[]; hint: string; axis: AxisFingerprint }
	>
>;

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

// A series-only field takes no single value, so Edit leaves it to the series panel.
const offered = (field: FieldDescription, adding: boolean) =>
	!field.is_output && (adding || field.series_support !== "required");

const NO_AXIS: readonly string[] = [];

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
	standing = false,
	seriesAxis,
	axisReading = false,
	axisError,
	onAxisRetry,
	onOpenSeries,
	onAddSeries,
	addingSeries = false,
	allGroups,
	onAllGroupsChange,
	typeName,
}: ComponentPanelProps & {
	mode: Extract<PanelMode, { kind: "add" | "edit" }>;
	description: ComponentTypeDescription;
	shownColumns: ReadonlySet<string>;
	editing: EditScope;
	noun: TypeNoun;
}) {
	const { t, i18n } = useLingui();
	const row = mode.kind === "add" ? mode.source : mode.row;
	const editRow = mode.kind === "edit" ? mode.row : undefined;
	const drafted = mode.kind === "edit" ? mode.drafted : undefined;
	const componentType = description.component_type;
	// The fields and series as the panel opened, so a port member or series that comes
	// or goes meanwhile neither shows a field nor takes a typed change with it.
	const [opened] = useState(fields);
	const [openedSeries] = useState(series);
	const axisNow = useMemo(
		() => (seriesAxis === undefined ? undefined : axisFingerprint(seriesAxis)),
		[seriesAxis],
	);
	const removedSeries = seriesPartAt(
		seriesPart(useDraftRecord(editing.project, editing.name)),
		editing.base,
		axisNow,
	)?.removed;
	// The index holds a series the draft removes until it is saved.
	const holdsSeries = useCallback(
		(index: TypeSeries, field: FieldDescription, component: string) =>
			stepsOf(index, field.name, component) !== undefined &&
			seriesAt(removedSeries, {
				type: editing.type,
				attribute: field.name,
				component,
			}) === undefined,
		[removedSeries, editing.type],
	);
	// Fixed at opening with the fields: a series the draft removes or restores meanwhile
	// neither moves a field in or out of the form nor changes its defaults.
	const [{ heldSeries, curves, inputs }] = useState(() => {
		const held = (field: FieldDescription) =>
			row !== undefined && holdsSeries(openedSeries, field, row.key);
		const curves =
			row === undefined
				? []
				: opened.filter((field) => isCurve(row.body[field.name]));
		return {
			heldSeries: opened.filter(held),
			curves,
			inputs: opened.filter(
				(field) =>
					offered(field, editRow === undefined) &&
					!(editRow !== undefined && held(field)) &&
					!(editRow !== undefined && curves.includes(field)),
			),
		};
	});
	const references = useReferenceNames(editing, inputs);
	const inUse = editing.namesInUse(editRow?.key ?? "");
	const { one, other } = noun;
	const base = t`New ${one}`;
	// Past one refusal per name held, `next` gives only names refused for themselves, such
	// as one holding NUL, so the names go on from the type's noun.
	const freeName = (
		next: (taken: ReadonlySet<string>) => string,
		taken: ReadonlySet<string>,
	) => {
		const held = new Set(taken);
		const keys = new Set([...taken].map(editing.nameKey));
		const tries = held.size + 1;
		let name = "";
		for (const each of [
			next,
			(all: ReadonlySet<string>) => nextFreeName(base, all),
		])
			for (let tried = 0; tried < tries; tried++) {
				name = each(held);
				if (
					editing.nameProblem(name) === undefined &&
					!keys.has(editing.nameKey(name))
				)
					return name;
				held.add(name);
			}
		return name;
	};
	const checkSource = useConstraintCheckContext();
	const expressive = (field: FieldDescription) =>
		checkSource !== undefined && isExpressionField(editing.type, field.name);
	const expressionFirst = row !== undefined && inputs.some(expressive);
	const focusFrom =
		mode.kind === "edit" &&
		mode.from !== undefined &&
		isMultilineField(editing.type, mode.from) &&
		!standing
			? mode.from
			: undefined;
	// Once per opening: the field is drawn again when separate values merge, and focus
	// then stays where the names put it.
	const [focusExpression, setFocusExpression] = useState(
		expressionFirst && !standing && focusFrom === undefined,
	);
	const expressionFocused = useCallback(() => setFocusExpression(false), []);
	const [blocked, setBlockedKeys] = useState<ReadonlySet<string>>(new Set());
	const setBlocked = useCallback(
		(key: string, is: boolean) =>
			setBlockedKeys((current) => {
				if (current.has(key) === is) return current;
				const next = new Set(current);
				if (is) next.add(key);
				else next.delete(key);
				return next;
			}),
		[],
	);
	const [defaults] = useState<FormValues>(() => ({
		names: [
			{
				id: 0,
				text:
					editRow !== undefined
						? editRow.body.name
						: freeName(
								(taken) => nextFreeName(row?.body.name ?? base, taken),
								inUse,
							),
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
			editRow === undefined
				? inputs
				: opened.filter(
						(field) => inputs.includes(field) || heldSeries.includes(field),
					),
			row?.body,
			new Set(heldSeries.map((field) => field.name)),
			shownColumns,
		),
	);
	// Edit leaves a curve to its own editor, but its group still counts it.
	const [heldFields] = useState(() =>
		editRow === undefined
			? []
			: panelFields(
					description,
					opened.filter((field) => curves.includes(field)),
					row?.body,
					new Set(),
					shownColumns,
				),
	);
	const [pending, setPending] = useState<Pending>({});
	// A duplicate starts with its source's series, once they are read, and then leaves them
	// to the user.
	const duplicate = mode.kind === "add" ? mode.source : undefined;
	const sourceHeld = useMemo(
		() =>
			duplicate === undefined
				? []
				: heldSeries.map((field) => ({
						field,
						steps: stepsOf(openedSeries, field.name, duplicate.key) ?? 0,
					})),
		[duplicate, heldSeries, openedSeries],
	);
	const source = useSourceSeries({
		project: editing.project,
		network: editing.name,
		version: editing.base,
		type: editing.type,
		row: seriesAxis === undefined ? undefined : duplicate,
		held: sourceHeld,
		axis: seriesAxis ?? NO_AXIS,
	});
	const [seeded, setSeeded] = useState<Pending>();
	// Fields whose series was removed by hand, which seeding leaves alone.
	const [removedByHand, setRemovedByHand] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const seeding =
		duplicate !== undefined &&
		sourceHeld.length > 0 &&
		seriesAxis !== undefined &&
		seeded === undefined;
	const waitingOnAxis =
		duplicate !== undefined &&
		sourceHeld.length > 0 &&
		seriesAxis === undefined;
	const unread = listOf(source.failed);
	const [loading, setLoading] = useState<FieldDescription>();
	const [copying, setCopying] = useState<FieldDescription>();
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
		const keys = names.map((entry) => editing.nameKey(entry.text));
		return names.map((entry, index) => {
			const name = editing.nameOf(entry.text);
			return (
				editing.nameProblem(entry.text, editRow) ??
				(keys.indexOf(keys[index] ?? "") < index
					? t`${name} is listed twice.`
					: undefined)
			);
		});
	};
	// A blank name is numbered, and so is a name another cell's label shares, until
	// every label is distinct: a name takes its number once, which no other label ends
	// with.
	const cellNames = (names: readonly NameEntry[]) => {
		const numberAt = (at: number) => {
			const number = i18n.number(at + 1);
			return t`Name ${number}`;
		};
		const trimmed = names.map((entry) => editing.nameOf(entry.text));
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
		const refused = expressive(field)
			? undefined
			: editing.fieldProblem?.(field.name, text);
		if (refused !== undefined) return refused;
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
		form.state.values.separate[keyOf(field.name)] === undefined &&
		pending[field.name] === undefined &&
		field.series_support !== "required"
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
				holdsSeries(series, field, live.key),
		);
		if (seriesNow.length > 0) {
			const names = listOf(seriesNow);
			setProblem(
				t`These now hold a series, which the panel does not edit: ${names}. Put back their values to apply the rest.`,
			);
			return;
		}
		const name = editing.nameOf(value.names[0]?.text ?? "");
		const to = name === defaults.names[0]?.text ? undefined : name;
		if (writes.length === 0 && to === undefined) {
			onDone?.();
			return;
		}
		const outcome = await editing.applyEdit(live, writes, to);
		if (!mounted.current) return;
		if (outcome === "applied") onDone?.();
		else if (outcome === "dropped") {
			const record = readDraftRecord(editing.project, editing.name);
			const nowHeld = inputs.filter(
				(field) =>
					writes.some((each) => each.field === field.name) &&
					changedSeries(seriesPart(record)).some(
						(each) =>
							each.type === editing.type &&
							each.attribute === field.name &&
							each.component === live.key &&
							!each.removed,
					),
			);
			const names = listOf(nowHeld);
			setProblem(
				nowHeld.length > 0
					? t`These now hold a series, which the panel does not edit: ${names}. Put back their values to apply the rest.`
					: t`The change to ${shown} was not applied.`,
			);
		}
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
					if (
						pending[field.name] !== undefined ||
						field.series_support === "required"
					)
						return [];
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
		const names = value.names.map((entry) => editing.nameOf(entry.text));
		if (add === undefined) return;
		const held = Object.entries(pending).map(([attribute, each]) => ({
			attribute,
			values: each.values,
			axis: each.axis,
		}));
		const colourKey = keyOf(COLOUR);
		const ownColours =
			colourKey in filled &&
			value.values[colourKey] === filled[colourKey] &&
			value.separate[colourKey] === undefined;
		const inUse = new Set(editing.coloursInUse());
		const outcome = await add(
			value.names.map((entry, index) => {
				const name = names[index] ?? "";
				const body = {
					...shared,
					...bodyOf((field) => value.separate[keyOf(field.name)]?.[entry.id]),
					name,
				};
				if (!ownColours) return body;
				const color =
					index === 0 ? (filled[colourKey] ?? "") : colourFor(name, inUse);
				inUse.add(color);
				return { ...body, color };
			}),
			held.length === 0
				? undefined
				: {
						held,
						axis:
							seriesAxis === undefined
								? undefined
								: axisFingerprint(seriesAxis),
					},
		);
		if (outcome === "refused" && held.length > 0) {
			if (mounted.current)
				setProblem(
					t`The add was not saved to your draft, so nothing was added. Try again.`,
				);
			return;
		}
		if (outcome === "changed") {
			const record = readDraftRecord(editing.project, editing.name);
			const resting = [
				componentPart(record)?.baseVersion,
				seriesPart(record)?.baseVersion,
			].some((each) => each !== undefined && each !== editing.base);
			if (mounted.current)
				setProblem(
					held.length === 0
						? t`The draft changed before this was added, so nothing was added.`
						: resting
							? t`Your changes are on an earlier version. Move them to the latest version before adding.`
							: t`The series do not fit the time axis the draft's series rest on, so nothing was added.`,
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
	if (seeding && !source.reading) {
		const from = duplicate.body.name;
		// A value typed while the series were read is the user's, so it stays.
		const copied = Object.fromEntries(
			Object.entries(source.series)
				.filter(
					([attribute]) =>
						!removedByHand.has(attribute) &&
						(values.values[keyOf(attribute)] ?? "") ===
							(defaults.values[keyOf(attribute)] ?? ""),
				)
				.map(([attribute, copy]) => [
					attribute,
					{ ...copy, hint: t`Copied from ${from}` },
				]),
		);
		setSeeded(copied);
		setPending((current) => ({ ...copied, ...current }));
	}
	const attempted = useStore(
		form.store,
		(state) => state.submissionAttempts > 0,
	);
	const storing = useStore(form.store, (state) => state.isSubmitting);
	const submitting = storing || addingSeries;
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
	// Merging split colours back to one: the colour the name left holds goes on
	// following it where it was the form's own, and stays the user's where they typed it.
	const keepColourOf = (
		cells: Readonly<Record<number, string>>,
		id: number,
	) => {
		const key = keyOf(COLOUR);
		const kept = cells[id];
		const auto = kept !== undefined && kept === autoColours[id];
		setColourMine(!auto);
		if (auto) setFilled((held) => ({ ...held, [key]: kept }));
		else setFilled(({ [key]: _, ...held }) => held);
	};
	const toggleSeparate = (field: FieldDescription) => {
		const key = keyOf(field.name);
		const { separate, names } = form.state.values;
		const cells = separate[key];
		if (field.name === COLOUR) {
			const first = names[0]?.id ?? -1;
			if (cells !== undefined) keepColourOf(cells, first);
			setAutoColours({});
			setSplitAuto(
				cells === undefined &&
					key in filled &&
					form.getFieldValue(`values.${key}`) === filled[key],
			);
		}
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
		const colourCells = separate[keyOf(COLOUR)];
		if (colourCells !== undefined) keepColourOf(colourCells, entry.id);
		setAutoColours({});
		setSplitAuto(false);
		form.setFieldValue("separate", {});
		for (const [key, cells] of Object.entries(separate))
			form.setFieldValue(`values.${key}`, cells[entry.id] ?? "");
		recheck(Object.keys(separate));
	};
	// An Add fills a required reference whose one target holds just one name, once, so a
	// field the user then clears stays clear. The fill counts as the field's starting
	// value, and passes by a field split into separate values.
	const [filled, setFilled] = useState<Readonly<Record<string, string>>>({});
	// Set once a merge leaves the user's own colour, typed or cleared, which the form
	// then never fills.
	const [colourMine, setColourMine] = useState(false);
	useEffect(() => {
		if (editRow !== undefined) return;
		for (const field of inputs) {
			const key = keyOf(field.name);
			const names = references.get(field.name)?.names;
			if (
				loneReferenceTarget(field, editing.tokens) === undefined ||
				names?.size !== 1 ||
				key in filled ||
				form.state.values.separate[key] !== undefined ||
				(form.getFieldValue(`values.${key}`) ?? "") !== ""
			)
				continue;
			const [only = ""] = names;
			form.setFieldValue(`values.${key}`, only);
			setFilled((current) => ({ ...current, [key]: only }));
		}
	}, [editRow, inputs, references, filled, form, editing]);
	// An Add's `color` takes the first name's colour, and follows the name until the user
	// changes or clears it.
	const firstName = values.names[0]?.text ?? "";
	useEffect(() => {
		if (editRow !== undefined || colourMine || !inputs.some(isColour)) return;
		const key = keyOf(COLOUR);
		const current = form.getFieldValue(`values.${key}`) ?? "";
		if (key in filled ? current !== filled[key] : current !== "") return;
		const colour = colourFor(firstName, editing.coloursInUse());
		if (colour === current) return;
		form.setFieldValue(`values.${key}`, colour);
		setFilled((held) => ({ ...held, [key]: colour }));
	}, [editRow, colourMine, inputs, firstName, filled, form, editing]);
	// A colour split while the form's own gives each name its own, in name order after
	// the colours the user typed, and follows each name as the shared one does.
	const [splitAuto, setSplitAuto] = useState(false);
	const [autoColours, setAutoColours] = useState<
		Readonly<Record<number, string>>
	>({});
	const colourCells = values.separate[keyOf(COLOUR)];
	useEffect(() => {
		const key = keyOf(COLOUR);
		if (editRow !== undefined || colourCells === undefined || !splitAuto)
			return;
		// A cell with no colour of the form's yet is new since the split, a name added or
		// pasted, whatever it copied.
		const ours = (id: number) => {
			const auto = autoColours[id];
			return auto === undefined || colourCells[id] === auto;
		};
		const inUse = new Set(editing.coloursInUse());
		for (const entry of values.names)
			if (!ours(entry.id))
				inUse.add((colourCells[entry.id] ?? "").trim().toLowerCase());
		const assigned: Record<number, string> = {};
		for (const entry of values.names) {
			if (!ours(entry.id)) continue;
			const colour = colourFor(entry.text, inUse);
			inUse.add(colour);
			assigned[entry.id] = colour;
		}
		const entries = Object.entries(assigned);
		// Recorded though a cell already shows its colour, so a later edit reads as the user's.
		if (entries.some(([id, colour]) => autoColours[Number(id)] !== colour))
			setAutoColours((held) => ({ ...held, ...assigned }));
		if (entries.some(([id, colour]) => colourCells[Number(id)] !== colour))
			form.setFieldValue("separate", (current) => ({
				...current,
				[key]: { ...current[key], ...assigned },
			}));
	}, [
		editRow,
		colourCells,
		splitAuto,
		values.names,
		autoColours,
		form,
		editing,
	]);
	// A reference's check waits on its names, so it runs again once they are read.
	useEffect(() => {
		for (const [field] of references) {
			const key = keyOf(field);
			if ((form.getFieldValue(`values.${key}`) ?? "") !== "")
				void form.validateField(`values.${key}`, "change");
		}
	}, [references, form]);
	const unsaved =
		Object.keys(pending).length !== Object.keys(seeded ?? {}).length ||
		Object.entries(pending).some(([name, held]) => held !== seeded?.[name]) ||
		values.names.length !== 1 ||
		Object.keys(values.separate).length > 0 ||
		values.names[0]?.text !== defaults.names[0]?.text ||
		inputs.some(
			(field) =>
				values.values[keyOf(field.name)] !==
				(filled[keyOf(field.name)] ?? defaults.values[keyOf(field.name)]),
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
		name: editing.nameOf(entry.text),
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
	const splittable = (field: FieldDescription) =>
		editRow === undefined &&
		count > 1 &&
		pending[field.name] === undefined &&
		field.series_support !== "required" &&
		!heldSeries.some((held) => held.name === field.name);

	const title =
		row === undefined
			? t`Add ${other}`
			: editRow !== undefined
				? row.body.name
				: t`Duplicate ${row.body.name}`;

	const takesSeries = (field: FieldDescription) =>
		editRow === undefined &&
		seriesAxis !== undefined &&
		field.series_support !== "none";
	const renderField = ({ field }: PanelField) =>
		editRow !== undefined && heldSeries.includes(field) ? (
			<PanelRow
				key={field.name}
				id={panelFieldId(field.name)}
				label={field.display_name}
				attribute={field.name}
				description={field.description}
				unit={field.unit}
				plain
			>
				<div className="relative">
					{drafted?.has(field.name) && (
						<DraftMark label={t`Edited in your draft`} />
					)}
					<SeriesField
						steps={stepsOf(openedSeries, field.name, editRow.key) ?? 0}
						label={field.display_name}
						onOpen={
							onOpenSeries === undefined
								? undefined
								: () => onOpenSeries(editRow, field)
						}
					/>
				</div>
			</PanelRow>
		) : (
			<form.Field
				key={field.name}
				name={`values.${keyOf(field.name)}`}
				validators={{
					onChange: ({ value }) => sharedError(field, value ?? ""),
					onSubmit: ({ value }) => sharedError(field, value ?? ""),
				}}
			>
				{(input) => {
					const id = panelFieldId(field.name);
					const display = field.display_name;
					const cells = values.separate[keyOf(field.name)];
					const held = pending[field.name];
					const separate = splittable(field) ? (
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
					const offer =
						takesSeries(field) && held === undefined && cells === undefined ? (
							<>
								<Button
									type="button"
									variant="link"
									size="xs"
									className="h-auto p-0"
									aria-label={t`Load CSV for ${display}`}
									onClick={() => setLoading(field)}
								>
									<FileUpIcon />
									{t`Load CSV`}
								</Button>
								<Button
									type="button"
									variant="link"
									size="xs"
									className="h-auto p-0"
									aria-label={t`Copy from… for ${display}`}
									onClick={() => setCopying(field)}
								>
									<CopyIcon />
									{t`Copy from…`}
								</Button>
							</>
						) : undefined;
					const action =
						separate === undefined && offer === undefined ? undefined : (
							<span className="flex gap-3.5">
								{offer}
								{separate}
							</span>
						);
					if (expressive(field) && checkSource !== undefined) {
						const key = keyOf(field.name);
						const required = field.required === true;
						if (cells !== undefined) {
							const labels = cellNames(values.names);
							return (
								<PanelRow
									id={id}
									label={display}
									attribute={field.name}
									description={field.description}
									required={required}
									action={action}
									group
								>
									{values.names.map((entry, index) => {
										const text = cells[entry.id] ?? "";
										const name = labels[index] ?? "";
										return (
											<ExpressionField
												key={entry.id}
												id={`${id}-${entry.id}`}
												source={checkSource}
												label={t`${display} for ${name}`}
												required={required}
												value={text}
												row={undefined}
												error={attempted ? valueError(field, text) : undefined}
												onChange={(next) =>
													form.setFieldValue("separate", (current) => ({
														...current,
														[key]: { ...current[key], [entry.id]: next },
													}))
												}
												blockKey={`${key}:${entry.id}`}
												onBlocked={setBlocked}
											/>
										);
									})}
								</PanelRow>
							);
						}
						const error = attempted ? input.state.meta.errors[0] : undefined;
						return (
							<div className="flex flex-col gap-1">
								<ExpressionField
									id={id}
									source={checkSource}
									label={field.name}
									required={required}
									value={input.state.value ?? ""}
									row={editRow}
									error={typeof error === "string" ? error : undefined}
									autoFocus={focusExpression}
									onAutoFocused={expressionFocused}
									onChange={input.handleChange}
									onBlur={input.handleBlur}
									blockKey={key}
									onBlocked={setBlocked}
								/>
								{action}
							</div>
						);
					}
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
										multiline={isMultilineField(editing.type, field.name)}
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
					if (held !== undefined)
						return (
							<PanelRow
								id={id}
								label={display}
								attribute={field.name}
								description={field.description}
								unit={field.unit}
								required={field.required === true}
								plain
								hint={held.hint}
							>
								<SeriesField
									steps={held.values.length}
									label={display}
									loaded
									onRemove={() => {
										setPending(({ [field.name]: _, ...rest }) => rest);
										setRemovedByHand((current) =>
											new Set(current).add(field.name),
										);
									}}
								/>
							</PanelRow>
						);
					if (field.series_support === "required")
						return (
							<PanelRow
								id={id}
								label={display}
								attribute={field.name}
								description={field.description}
								unit={field.unit}
								required={field.required === true}
								plain
								action={action}
							>
								<div
									className={cn(
										"flex items-center rounded-lg border px-3 text-muted-foreground text-sm",
										BOXED,
									)}
								>
									{t`No series yet`}
								</div>
							</PanelRow>
						);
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
							<div className="relative">
								{drafted?.has(field.name) && (
									<DraftMark
										id={`${id}-drafted`}
										label={t`Edited in your draft`}
									/>
								)}
								<PanelControl
									id={id}
									describedBy={describedBy(
										id,
										error,
										warning,
										drafted?.has(field.name) === true,
									)}
									field={field}
									listed={listed}
									text={text}
									readOnly={false}
									disabled={submitting}
									invalid={error !== undefined}
									onText={input.handleChange}
									multiline={isMultilineField(editing.type, field.name)}
									autoFocus={focusFrom === field.name}
									colour={
										namesCarrier(field) && colours?.has(typed)
											? (colours.get(typed) ?? null)
											: undefined
									}
									end={
										editRow !== undefined &&
										onAddSeries !== undefined &&
										canStartSeries(field, editRow) ? (
											<button
												type="button"
												aria-label={t`Add series for ${field.name} of ${editRow.body.name}`}
												aria-busy={addingSeries}
												onClick={() => onAddSeries(editRow, field)}
												className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border-strong bg-card px-2 text-foreground text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
											>
												<PlusIcon className="size-3" />
												{t`Add series`}
											</button>
										) : undefined
									}
								/>
							</div>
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
									autoFocus={!standing && !expressionFirst}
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
						nameOf={editing.nameOf}
						errors={entries.map((entry, index) =>
							attempted ||
							touched.has(entry.id) ||
							entries.some(
								(other, earlier) =>
									earlier < index &&
									editing.nameKey(other.text) === editing.nameKey(entry.text) &&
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
							const trimmed = entries.map((entry) =>
								editing.nameOf(entry.text),
							);
							const taken = new Set([...inUse, ...trimmed]);
							const added = fresh([
								freeName(
									(held) => nameAfter(trimmed[after] ?? "", held, base),
									taken,
								),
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
			.map((entry) => editing.nameOf(entry.text))
			.filter((name) => name !== ""),
	);

	const dialogAddress = (field: FieldDescription) => ({
		type: editing.type,
		attribute: field.name,
		component: editing.nameOf(values.names[0]?.text ?? "") || base,
	});
	const submitDisabled =
		submitting || !writable || seeding || waitingOnAxis || blocked.size > 0;
	return (
		<>
			<form
				ref={formElement}
				noValidate
				aria-labelledby={headingId}
				aria-busy={submitting}
				className="flex min-h-0 flex-1 flex-col"
				onSubmit={(event) => {
					event.preventDefault();
					if (writable && blocked.size === 0) void form.handleSubmit();
				}}
				// Taken on the way down, before a control that takes Enter for its own use.
				onKeyDownCapture={(event) => {
					if (
						event.key !== "Enter" ||
						!(event.metaKey || event.ctrlKey) ||
						event.nativeEvent.isComposing ||
						// WebKit's Enter that confirms a composition.
						event.nativeEvent.keyCode === 229
					)
						return;
					event.preventDefault();
					event.stopPropagation();
					if (!submitDisabled && !event.repeat)
						formElement.current?.requestSubmit();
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
					savedAs={mode.kind === "edit" ? mode.savedAs : undefined}
					actions={
						typeName !== undefined && (
							<Badge variant="secondary">{typeName}</Badge>
						)
					}
					headingId={headingId}
					onClose={onCancel}
					closeContainer={closeContainer}
					closeDisabled={submitting}
				/>
				<ScrollArea className="min-h-0 flex-1">
					<fieldset disabled={submitting} className="flex flex-col">
						{mode.kind === "edit" && <PanelNotes notes={mode.notes} />}
						{waitingOnAxis &&
							(axisError !== undefined ? (
								<div className="px-4 pt-3">
									<SeriesPanelFailed
										title={t`The network's time axis is needed to copy the series, and is not available.`}
										error={axisError}
										onRetry={() => onAxisRetry?.()}
									/>
								</div>
							) : (
								<p role="status" className="px-4 pt-3 text-muted-foreground">
									{axisReading
										? t`Reading the time axis…`
										: t`The network's time axis is needed to copy the series, and is not available.`}
								</p>
							))}
						{source.failed.length > 0 && (
							<p className="px-4 pt-3 text-muted-foreground">
								{t`Series that could not be read are not copied: ${unread}.`}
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
							leadSet={values.names.some(
								(entry) => editing.nameOf(entry.text) !== "",
							)}
							unlisted={heldFields}
							isSet={({ field }) => {
								if (
									pending[field.name] !== undefined ||
									(editRow !== undefined && heldSeries.includes(field))
								)
									return true;
								const cells = values.separate[keyOf(field.name)];
								const set = (text: string | undefined) =>
									!hasNoValue(field, text?.trim() || null);
								return cells === undefined
									? set(values.values[keyOf(field.name)])
									: Object.values(cells).some(set);
							}}
							reveal={reveal}
							searchable
							allGroups={allGroups}
							onAllGroupsChange={onAllGroupsChange}
						/>
					</fieldset>
				</ScrollArea>
				{problem !== undefined && (
					<p
						role="alert"
						className="border-t px-4 py-2 text-destructive text-sm"
					>
						{problem}
					</p>
				)}
				<div className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-5 py-3">
					{count > 1 && list !== undefined && (
						<p className="basis-full text-muted-foreground text-sm">
							{t`Adds ${list}.`}
						</p>
					)}
					{!standing && (
						<Button
							type="button"
							variant="outline"
							size="lg"
							disabled={submitting}
							onClick={onCancel}
						>
							{t`Cancel`}
						</Button>
					)}
					<Button
						type="submit"
						size="lg"
						disabled={submitDisabled}
						aria-keyshortcuts="Control+Enter Meta+Enter"
					>
						{storing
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
			{seriesAxis !== undefined && loading !== undefined && (
				<LoadSeriesDialog
					open
					onOpenChange={(open) => {
						if (!open) setLoading(undefined);
					}}
					project={editing.project}
					network={editing.name}
					version={editing.base}
					address={dialogAddress(loading)}
					unit={loading.unit}
					timesteps={seriesAxis}
					held={undefined}
					fallback={undefined}
					onTake={(taken, from) => {
						const attribute = loading.name;
						setPending((current) => ({
							...current,
							[attribute]: {
								values: taken,
								hint: t`Loaded from ${from}`,
								axis: axisFingerprint(seriesAxis),
							},
						}));
					}}
				/>
			)}
			{seriesAxis !== undefined && copying !== undefined && (
				<CopySeriesDialog
					open
					onOpenChange={(open) => {
						if (!open) setCopying(undefined);
					}}
					project={editing.project}
					network={editing.name}
					version={editing.base}
					address={dialogAddress(copying)}
					componentName={dialogAddress(copying).component}
					unit={copying.unit}
					timesteps={seriesAxis}
					onTake={(taken, from) => {
						const attribute = copying.name;
						setPending((current) => ({
							...current,
							[attribute]: {
								values: taken,
								hint: t`Copied from ${from}`,
								axis: axisFingerprint(seriesAxis),
							},
						}));
					}}
				/>
			)}
		</>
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
	multiline,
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
	multiline: boolean;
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
						multiline={multiline}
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

function describedBy(
	id: string,
	error: unknown,
	warning: string | undefined,
	drafted = false,
) {
	const ids = [
		...(drafted ? [`${id}-drafted`] : []),
		...(error === undefined ? [] : [`${id}-error`]),
		...(warning === undefined ? [] : [`${id}-warning`]),
	];
	return ids.length === 0 ? undefined : ids.join(" ");
}
