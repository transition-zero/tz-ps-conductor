import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { GROUPS } from "@/features/component-panel/constants";
import { PanelControl } from "@/features/component-panel/panel-control";
import {
	namesCarrier,
	type PanelField,
	panelFields,
} from "@/features/component-panel/panel-fields";
import { PanelRow } from "@/features/component-panel/panel-row";
import { useGroupNames } from "@/features/component-panel/use-group-names";
import { useReferenceNames } from "@/features/component-panel/use-reference-names";
import { useShownValue } from "@/features/component-panel/use-shown-value";
import { useTypeName } from "@/features/component-panel/use-type-name";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeNoun } from "@/features/components/use-range-writes";
import {
	isSet,
	nameProblem,
	nextFreeName,
	parseValue,
	senseWarning,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import type { Attributes, DraftRow } from "@/features/drafts/draft";
import type { WriteOutcome } from "@/features/drafts/store";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { ChevronUpIcon, XIcon } from "@/ui/icons";
import { InputGroup, InputGroupInput } from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

export type PanelMode =
	| { kind: "view"; row: DraftRow }
	| { kind: "add"; source?: DraftRow }
	| { kind: "edit"; row: DraftRow }
	// A host's own loading, failed or missing state for the component `name` of the
	// type `type`, shown in the body.
	| { kind: "status"; type: string; name: string; body: ReactNode };

export interface ComponentPanelProps {
	mode: PanelMode;
	// Undefined only while a host in a status mode reads it.
	description: ComponentTypeDescription | undefined;
	// The type's fields as `gridFields` gives them.
	fields: readonly FieldDescription[];
	series: TypeSeries;
	shownColumns?: ReadonlySet<string>;
	// Carrier name to its colour, for a carrier field's dot.
	colours?: ReadonlyMap<string, string | null>;
	headingId: string;
	// Close in view and status modes; add and edit close through `onCancel`.
	onClose?: () => void;
	closeContainer?: HTMLElement;
	// Remounts the body when it changes, with `bodyRef` called on the new one.
	bodyKey?: string;
	bodyRef?: (node: HTMLElement | null) => void;
	footer?: ReactNode;
	// The rest are add and edit's.
	editing?: EditScope;
	// False while `editing` is held from before a refresh; Add and Apply wait for it.
	writable?: boolean;
	noun?: TypeNoun;
	// The host's write of an add's bodies, so the host can record how it was added.
	add?: (
		bodies: readonly (Attributes & { name: string })[],
	) => Promise<WriteOutcome>;
	// The row as the draft shows it now, by its tick id; undefined once it is gone.
	liveRow?: (row: DraftRow) => DraftRow | undefined;
	// Runs once the add lands, `mounted` false when the panel has gone since.
	onAdded?: (names: readonly string[], mounted: boolean) => void;
	onUnsavedChange?: (unsaved: boolean) => void;
	// Closes after the panel's work is done.
	onDone?: () => void;
	// Cancel, Close and Escape; the host asks first when the panel holds input.
	onCancel?: () => void;
}

const NO_COLUMNS: ReadonlySet<string> = new Set();

export function ComponentPanel(props: ComponentPanelProps) {
	const {
		mode,
		description,
		fields,
		series,
		shownColumns = NO_COLUMNS,
		colours,
		headingId,
		onClose,
		closeContainer,
		bodyKey,
		bodyRef,
		footer,
	} = props;
	const [all, setAll] = useState(false);
	const typeName = useTypeName(
		mode.kind === "status" ? mode.type : (description?.url_token ?? ""),
		description?.component_type,
	);
	if (mode.kind === "add" || mode.kind === "edit") {
		const { editing, noun, add } = props;
		if (
			description === undefined ||
			editing === undefined ||
			noun === undefined ||
			(mode.kind === "add" && add === undefined)
		)
			return null;
		return (
			<FormPanel
				{...props}
				mode={mode}
				description={description}
				editing={editing}
				noun={noun}
				add={add}
				shownColumns={shownColumns}
				typeName={typeName}
			/>
		);
	}
	const body =
		mode.kind === "status" ? (
			mode.body
		) : description === undefined ? null : (
			<ViewBody
				row={mode.row}
				description={description}
				fields={fields}
				series={series}
				shownColumns={shownColumns}
				colours={colours}
				all={all}
				onShowAll={() => setAll(true)}
			/>
		);
	return (
		<>
			<PanelHeader
				glyph={description?.display.glyph ?? "generic"}
				title={mode.kind === "status" ? mode.name : mode.row.body.name}
				typeName={typeName}
				headingId={headingId}
				onClose={onClose}
				closeContainer={closeContainer}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<div key={bodyKey} ref={bodyRef} className="contents">
					{body}
				</div>
			</ScrollArea>
			{footer !== undefined && (
				<div className="shrink-0 border-t p-3">{footer}</div>
			)}
		</>
	);
}

function PanelHeader({
	glyph,
	title,
	typeName,
	headingId,
	onClose,
	closeContainer,
	closeDisabled,
}: {
	glyph: string;
	title: string;
	typeName: string;
	headingId: string;
	onClose: (() => void) | undefined;
	closeContainer?: HTMLElement;
	closeDisabled?: boolean;
}) {
	const { t } = useLingui();
	return (
		<div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4">
			<div className="flex min-w-0 items-center gap-2">
				<ComponentGlyph glyph={glyph} className="size-4" />
				<h2 id={headingId} className="truncate text-base font-semibold">
					{title}
				</h2>
				<Badge variant="secondary">{typeName}</Badge>
			</div>
			<TooltipButton
				type="button"
				variant="ghost"
				size="icon-sm"
				label={t`Close`}
				side="left"
				container={closeContainer}
				disabled={closeDisabled}
				onClick={onClose}
			>
				<XIcon />
			</TooltipButton>
		</div>
	);
}

// The fields a failed submit found invalid; each round opens the sections holding them.
interface Reveal {
	round: number;
	fields: ReadonlySet<string>;
	lead: boolean;
}

// Required first, then each group's usual fields, then Show all for the rest.
function GroupedFields({
	listed,
	renderField,
	lead,
	reveal,
	all,
	onShowAll,
}: {
	listed: readonly PanelField[];
	renderField: (each: PanelField) => ReactNode;
	// Rows at the head of Required, ahead of the required fields.
	lead?: ReactNode;
	reveal?: Reveal;
	all: boolean;
	onShowAll: () => void;
}) {
	const { t } = useLingui();
	const groupName = useGroupNames();
	const required = listed.filter((each) => each.required);
	const holdsInvalid = (fields: readonly PanelField[]) =>
		reveal !== undefined &&
		fields.some((each) => reveal.fields.has(each.field.name));
	return (
		<>
			{(lead !== undefined || required.length > 0) && (
				<PanelSection
					title={t`Required`}
					round={reveal?.round ?? 0}
					opens={
						(reveal?.lead === true && lead !== undefined) ||
						holdsInvalid(required)
					}
				>
					{lead}
					{required.map(renderField)}
				</PanelSection>
			)}
			{GROUPS.map((group) => {
				const shownHere = listed.filter(
					(each) =>
						each.group === group && !each.required && (all || each.usual),
				);
				if (shownHere.length === 0) return null;
				return (
					<PanelSection
						key={group ?? ""}
						title={group === null ? t`Other` : groupName[group]}
						round={reveal?.round ?? 0}
						opens={holdsInvalid(shownHere)}
					>
						{shownHere.map(renderField)}
					</PanelSection>
				);
			})}
			{!all && listed.some((each) => !each.required && !each.usual) && (
				<Button
					type="button"
					variant="link"
					size="xs"
					className="ms-2 mt-2"
					onClick={onShowAll}
				>
					{t`${plural(listed.length, {
						one: "Show all # field",
						other: "Show all # fields",
					})}`}
				</Button>
			)}
		</>
	);
}

function ViewBody({
	row,
	description,
	fields,
	series,
	shownColumns,
	colours,
	all,
	onShowAll,
}: {
	row: DraftRow;
	description: ComponentTypeDescription;
	fields: readonly FieldDescription[];
	series: TypeSeries;
	shownColumns: ReadonlySet<string>;
	colours: ReadonlyMap<string, string | null> | undefined;
	all: boolean;
	onShowAll: () => void;
}) {
	const shown = useShownValue();
	const ids = useId();
	const held = new Set(
		fields
			.map((field) => field.name)
			.filter((name) => stepsOf(series, name, row.key) !== undefined),
	);
	const listed = panelFields(description, fields, row.body, held, shownColumns);
	const renderField = ({ field }: PanelField) => {
		const id = `${ids}-${field.name}`;
		const value = row.body[field.name];
		const curve = typeof value === "object" && value !== null;
		return (
			<PanelRow
				key={field.name}
				id={id}
				label={field.display_name}
				attribute={field.name}
				plain={held.has(field.name)}
				required={field.required === true}
			>
				<PanelControl
					id={id}
					field={field}
					text={
						field.value_type === "bool"
							? isSet(row.body, field.name)
								? String(Boolean(value))
								: ""
							: shown(value, {
									numeric:
										field.value_type === "float" || field.value_type === "int",
									unit: field.unit,
								})
					}
					readOnly
					series={held.has(field.name)}
					curve={curve ? value : undefined}
					colour={
						colours !== undefined &&
						namesCarrier(field) &&
						isSet(row.body, field.name)
							? (colours.get(String(value)) ?? null)
							: undefined
					}
				/>
			</PanelRow>
		);
	};
	return (
		<div className="pb-20">
			<GroupedFields
				listed={listed}
				renderField={renderField}
				all={all}
				onShowAll={onShowAll}
			/>
		</div>
	);
}

function PanelSection({
	title,
	round = 0,
	opens = false,
	children,
}: {
	title: string;
	round?: number;
	opens?: boolean;
	children: ReactNode;
}) {
	const trigger = useId();
	const [open, setOpen] = useState(true);
	const [seen, setSeen] = useState(round);
	if (round !== seen) {
		setSeen(round);
		if (opens) setOpen(true);
	}
	return (
		<Collapsible
			open={open}
			onOpenChange={setOpen}
			render={<section aria-labelledby={trigger} className="border-b px-4" />}
		>
			<CollapsibleTrigger
				id={trigger}
				className="group/fold flex h-11 w-full items-center text-start text-sm font-medium"
			>
				<span className="flex-1">{title}</span>
				<ChevronUpIcon className="size-3.5 rotate-180 text-muted-foreground transition-transform group-data-panel-open/fold:rotate-0" />
			</CollapsibleTrigger>
			{/* Kept mounted, so a folded field in a form keeps its input and its check. */}
			<CollapsibleContent keepMounted className="flex flex-col gap-3 pb-3">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}

const MOST_NAMES = 100;

type Texts = Record<string, string>;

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

const linesOf = (text: string) =>
	text
		.split(/\r\n|\r|\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");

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
					: String(value),
			];
		}),
	);
}

function FormPanel({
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
	const [defaults] = useState(() => ({
		names:
			editRow !== undefined
				? editRow.body.name
				: nextFreeName(row?.body.name ?? t`New ${one}`, inUse),
		values: textsOf(inputs, row),
	}));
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
	const selected = useRef(false);

	const nameErrors = (text: string) => {
		const names = editRow === undefined ? linesOf(text) : [text];
		if (names.length === 0) return [t`A name is required.`];
		if (names.length > MOST_NAMES) {
			const most = i18n.number(MOST_NAMES);
			return [
				t`The panel adds up to ${most} names at a time. Split them into lists of ${most} or fewer.`,
			];
		}
		const errors = names.flatMap((name, index) => {
			const problem = nameProblem(name, editRow?.body.name ?? "", inUse);
			if (problem !== undefined) return [problem];
			return names.indexOf(name) < index ? [t`${name} is listed twice.`] : [];
		});
		return [...new Set(errors)];
	};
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
		const parsed = parseValue(field, text);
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
	const parsedValue = (field: FieldDescription, text: string) => {
		const parsed = parseValue(field, text);
		return "value" in parsed ? parsed.value : null;
	};

	const submitEdit = async (
		edited: DraftRow,
		value: { names: string; values: Texts },
	) => {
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
		const name = value.names.trim();
		const to = name === defaults.names ? undefined : name;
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

	const submitAdd = async (value: { names: string; values: Texts }) => {
		const shared = Object.fromEntries(
			inputs.flatMap((field) => {
				const parsed = parsedValue(
					field,
					value.values[keyOf(field.name)] ?? "",
				);
				return parsed === null ? [] : [[field.name, parsed] as const];
			}),
		);
		const names = linesOf(value.names);
		if (add === undefined) return;
		const outcome = await add(names.map((name) => ({ ...shared, name })));
		if (outcome === "changed") {
			if (mounted.current)
				setProblem(
					t`The draft changed before this was added, so nothing was added.`,
				);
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
			const metas = formApi.state.fieldMeta;
			setReveal((last) => ({
				round: last.round + 1,
				lead: nameErrors(value.names).length > 0,
				fields: new Set(
					listed
						.filter(
							(each) =>
								(metas[`values.${keyOf(each.field.name)}`]?.errors.length ??
									0) > 0,
						)
						.map((each) => each.field.name),
				),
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
	// A reference's check waits on its names, so it runs again once they are read.
	useEffect(() => {
		for (const [field] of references) {
			const key = keyOf(field);
			if ((form.getFieldValue(`values.${key}`) ?? "") !== "")
				void form.validateField(`values.${key}`, "change");
		}
	}, [references, form]);
	const unsaved =
		values.names !== defaults.names ||
		inputs.some(
			(field) =>
				values.values[keyOf(field.name)] !== defaults.values[keyOf(field.name)],
		);
	useEffect(() => {
		onUnsavedChange?.(unsaved);
	}, [unsaved, onUnsavedChange]);
	useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);
	const sense = senseWarning(
		componentType,
		inputs,
		Object.fromEntries(
			inputs.map((field) => [
				field.name,
				values.values[keyOf(field.name)] ?? "",
			]),
		),
	);
	const count =
		editRow === undefined ? Math.max(linesOf(values.names).length, 1) : 1;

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
				onChange: ({ value }) => valueError(field, value ?? ""),
				onSubmit: ({ value }) => valueError(field, value ?? ""),
			}}
		>
			{(input) => {
				const id = `add-panel-${field.name}`;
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
						label={field.display_name}
						attribute={field.name}
						required={field.required === true}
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
				onChange: ({ value }) => nameErrors(value).join("\n") || undefined,
				onSubmit: ({ value }) => nameErrors(value).join("\n") || undefined,
			}}
		>
			{(input) => {
				const id = "add-panel-names";
				const error = attempted ? input.state.meta.errors[0] : undefined;
				const errorText = typeof error === "string" ? error : undefined;
				return editRow === undefined ? (
					<PanelRow
						id={id}
						label={t`Names`}
						required
						error={errorText}
						hint={t`One per line, up to ${i18n.number(MOST_NAMES)}.`}
					>
						<Textarea
							id={id}
							autoFocus
							rows={3}
							value={input.state.value}
							aria-required
							aria-invalid={errorText !== undefined}
							aria-describedby={
								errorText === undefined ? `${id}-hint` : `${id}-error`
							}
							onFocus={(event) => {
								if (selected.current) return;
								selected.current = true;
								event.currentTarget.select();
							}}
							onChange={(event) => input.handleChange(event.target.value)}
						/>
					</PanelRow>
				) : (
					<PanelRow id={id} label={t`Name`} required error={errorText}>
						<InputGroup>
							<InputGroupInput
								id={id}
								autoFocus
								value={input.state.value}
								aria-required
								aria-invalid={errorText !== undefined}
								aria-describedby={
									errorText === undefined ? undefined : `${id}-error`
								}
								disabled={editing.rename === undefined}
								onChange={(event) => input.handleChange(event.target.value)}
							/>
						</InputGroup>
					</PanelRow>
				);
			}}
		</form.Field>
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
						reveal={reveal}
						all={all}
						onShowAll={() => setAll(true)}
					/>
				</fieldset>
			</ScrollArea>
			{problem !== undefined && (
				<p role="alert" className="border-t px-4 py-2 text-destructive text-sm">
					{problem}
				</p>
			)}
			<div className="flex shrink-0 justify-end gap-2 border-t p-3">
				<Button
					type="button"
					variant="ghost"
					disabled={submitting}
					onClick={onCancel}
				>
					{t`Cancel`}
				</Button>
				<Button type="submit" disabled={submitting || !writable}>
					{editRow !== undefined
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
