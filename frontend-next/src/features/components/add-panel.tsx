import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { useAddWay } from "@/features/components/use-add-way";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeNoun } from "@/features/components/use-range-writes";
import {
	type ReferenceNames,
	useReferenceNames,
} from "@/features/components/use-reference-names";
import {
	nameProblem,
	nextFreeName,
	parseValue,
	resetLabel,
	senseWarning,
	shownDefault,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/ui/combobox";
import {
	Field,
	FieldError,
	FieldLabel,
	FieldDescription as FieldNote,
} from "@/ui/field";
import { AsteriskIcon, XIcon } from "@/ui/icons";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

const MOST_NAMES = 100;

export interface AddPanelSource {
	mode: "duplicate" | "edit";
	row: DraftRow;
}

export interface AddPanelProps {
	editing: EditScope;
	// False while `editing` is held from before a refresh; Add and Apply wait for it.
	writable: boolean;
	componentType: string;
	noun: TypeNoun;
	// The grid's input fields, a port family's numbered members among them.
	fields: readonly FieldDescription[];
	shownColumns: ReadonlySet<string>;
	series: TypeSeries;
	source?: AddPanelSource;
	// The row as the draft shows it now, by its tick id; undefined once it is gone.
	liveRow: (row: DraftRow) => DraftRow | undefined;
	// Room for the selection bar, which floats over the page's foot.
	reserved: boolean;
	// Runs once the add lands, `mounted` false when the panel has gone since.
	onAdded: (names: readonly string[], mounted: boolean) => void;
	onUnsavedChange: (unsaved: boolean) => void;
	// Closes after the panel's work is done; Cancel and the close button ask first.
	onDone: () => void;
	onCancel: () => void;
}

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

export function AddPanel({
	editing,
	writable,
	componentType,
	noun,
	fields,
	shownColumns,
	series,
	source,
	liveRow,
	reserved,
	onAdded,
	onUnsavedChange,
	onDone,
	onCancel,
}: AddPanelProps) {
	const { t, i18n } = useLingui();
	const heading = useId();
	const row = source?.row;
	const editRow = source?.mode === "edit" ? row : undefined;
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
	const [more, setMore] = useState(() =>
		inputs.some(
			(field) =>
				field.required !== true &&
				field.default_rank === null &&
				!shownColumns.has(field.name) &&
				defaults.values[keyOf(field.name)] !== "",
		),
	);
	// Fixed at opening, so hiding a column does not unmount a field holding text.
	const [usualNames] = useState(
		() =>
			new Set(
				inputs
					.filter(
						(field) =>
							field.default_rank !== null || shownColumns.has(field.name),
					)
					.map((field) => field.name),
			),
	);
	const [problem, setProblem] = useState<string>();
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
			onDone();
			return;
		}
		const outcome = await editing.applyEdit(live, writes, to);
		if (!mounted.current) return;
		if (outcome === "applied") onDone();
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
		const landed =
			source === undefined ? useAddWay.getState().begin("panel") : undefined;
		const outcome = await editing.addComponents(
			names.map((name) => ({ ...shared, name })),
		);
		if (outcome === "changed") {
			if (mounted.current)
				setProblem(
					t`The draft changed before this was added, so nothing was added.`,
				);
			return;
		}
		landed?.();
		onAdded(names, mounted.current);
		if (names.length > 1) {
			toast.add({
				title: plural(names.length, {
					one: `Added # ${one} to your draft.`,
					other: `Added # ${other} to your draft.`,
				}),
				type: "success",
			});
		}
		if (mounted.current) onDone();
	};

	const form = useForm({
		defaultValues: defaults,
		onSubmit: async ({ value }) => {
			setProblem(undefined);
			if (editRow !== undefined) await submitEdit(editRow, value);
			else await submitAdd(value);
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const attempted = useStore(
		form.store,
		(state) => state.submissionAttempts > 0,
	);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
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
	// The draft store guards only the draft; the panel's input is the panel's.
	useEffect(() => {
		if (!unsaved) return;
		const ask = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", ask);
		return () => window.removeEventListener("beforeunload", ask);
	}, [unsaved]);
	useEffect(() => {
		onUnsavedChange(unsaved);
	}, [unsaved, onUnsavedChange]);
	useEffect(() => () => onUnsavedChange(false), [onUnsavedChange]);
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

	const required = inputs.filter((field) => field.required === true);
	const usual = inputs.filter(
		(field) => field.required !== true && usualNames.has(field.name),
	);
	const others = inputs.filter(
		(field) => !required.includes(field) && !usual.includes(field),
	);

	const title =
		row === undefined
			? t`Add ${other}`
			: editRow !== undefined
				? t`Edit ${row.body.name}`
				: t`Duplicate ${row.body.name}`;

	const renderField = (field: FieldDescription) => (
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
				return (
					<AddPanelRow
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
						<AddPanelControl
							id={id}
							describedBy={describedBy(id, error, warning)}
							field={field}
							listed={references.get(field.name)}
							text={text}
							invalid={error !== undefined}
							onText={input.handleChange}
						/>
					</AddPanelRow>
				);
			}}
		</form.Field>
	);

	return (
		<Card
			className={cn(
				"max-h-1/2 min-h-0 w-full shrink-0 md:max-h-none md:w-95",
				reserved && "pb-20",
			)}
		>
			<form
				noValidate
				aria-labelledby={heading}
				aria-busy={submitting}
				className="flex min-h-0 flex-1 flex-col"
				onSubmit={(event) => {
					event.preventDefault();
					if (writable) void form.handleSubmit();
				}}
				// An open list's own Escape closes the list, not the panel.
				onKeyDown={(event) => {
					if (
						event.key !== "Escape" ||
						event.defaultPrevented ||
						submitting ||
						(event.target as HTMLElement).getAttribute("aria-expanded") ===
							"true"
					)
						return;
					event.preventDefault();
					onCancel();
				}}
			>
				<div className="flex min-h-12 shrink-0 items-center justify-between gap-3 border-b px-4">
					<h2 id={heading} className="truncate font-semibold text-base">
						{title}
					</h2>
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={t`Close`}
						disabled={submitting}
						onClick={onCancel}
					>
						<XIcon />
					</Button>
				</div>
				<ScrollArea className="min-h-0 flex-1">
					<fieldset disabled={submitting} className="flex flex-col gap-4 p-4">
						{heldSeries.length > 0 && (
							<p className="text-muted-foreground">
								{editRow === undefined
									? t`Series are not copied: ${listOf(heldSeries)}.`
									: t`Series are not edited here: ${listOf(heldSeries)}.`}
							</p>
						)}
						{curves.length > 0 && (
							<p className="text-muted-foreground">
								{editRow === undefined
									? t`Curves are not copied: ${listOf(curves)}.`
									: t`Curves are not edited here: ${listOf(curves)}.`}
							</p>
						)}
						<form.Field
							name="names"
							validators={{
								onChange: ({ value }) =>
									nameErrors(value).join("\n") || undefined,
								onSubmit: ({ value }) =>
									nameErrors(value).join("\n") || undefined,
							}}
						>
							{(input) => {
								const id = "add-panel-names";
								const error = attempted
									? input.state.meta.errors[0]
									: undefined;
								const errorText = typeof error === "string" ? error : undefined;
								return editRow === undefined ? (
									<AddPanelRow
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
											onChange={(event) =>
												input.handleChange(event.target.value)
											}
										/>
									</AddPanelRow>
								) : (
									<AddPanelRow
										id={id}
										label={t`Name`}
										required
										error={errorText}
									>
										<InputGroup className="h-8">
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
												onChange={(event) =>
													input.handleChange(event.target.value)
												}
											/>
										</InputGroup>
									</AddPanelRow>
								);
							}}
						</form.Field>
						{required.map(renderField)}
						{usual.map(renderField)}
						{others.length > 0 &&
							(more ? (
								others.map(renderField)
							) : (
								<Button
									type="button"
									variant="link"
									className="h-auto self-start p-0"
									onClick={() => setMore(true)}
								>
									{t`More fields…`}
								</Button>
							))}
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
		</Card>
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

export function AddPanelRow({
	id,
	label,
	attribute,
	required = false,
	error,
	warning,
	hint,
	retry,
	children,
}: {
	id: string;
	label: string;
	attribute?: string;
	required?: boolean;
	error?: string;
	warning?: string;
	hint?: string;
	retry?: () => void;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<Field data-invalid={error !== undefined} className="gap-1.5">
			<FieldLabel htmlFor={id} className="items-baseline gap-1.5">
				<span className="font-medium text-foreground">{label}</span>
				{required && (
					<AsteriskIcon aria-hidden className="-ms-1 size-3 text-destructive" />
				)}
				{attribute !== undefined && attribute !== label && (
					<span className="font-normal text-foreground-faint text-xs">
						{attribute}
					</span>
				)}
			</FieldLabel>
			{children}
			{hint !== undefined && error === undefined && (
				<FieldNote id={`${id}-hint`} className="text-xs">
					{hint}
				</FieldNote>
			)}
			{error !== undefined && (
				<FieldError id={`${id}-error`} className="text-xs">
					{error.split("\n").map((line) => (
						<p key={line}>{line}</p>
					))}
					{retry !== undefined && (
						<Button
							type="button"
							variant="link"
							size="xs"
							className="h-auto p-0"
							onClick={retry}
						>
							{t`Try again`}
						</Button>
					)}
				</FieldError>
			)}
			{warning !== undefined && (
				<FieldNote id={`${id}-warning`} className="text-warning-text text-xs">
					{warning}
				</FieldNote>
			)}
		</Field>
	);
}

interface ControlProps {
	id: string;
	describedBy: string | undefined;
	field: FieldDescription;
	text: string;
	invalid: boolean;
	onText: (text: string) => void;
}

function AddPanelControl({
	listed,
	...props
}: ControlProps & { listed: ReferenceNames | undefined }) {
	const { i18n } = useLingui();
	const { id, describedBy, field, text, invalid, onText } = props;
	if (listed !== undefined)
		return <AddPanelReference {...props} listed={listed} />;
	if (field.value_type === "bool") return <AddPanelBool {...props} />;
	return (
		<InputGroup className="h-8">
			<InputGroupInput
				id={id}
				value={text}
				placeholder={shownDefault(i18n, field)}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
				onChange={(event) => onText(event.target.value)}
			/>
			{field.unit !== null && (
				<InputGroupAddon align="inline-end">
					<InputGroupText className="text-xs">{field.unit}</InputGroupText>
				</InputGroupAddon>
			)}
		</InputGroup>
	);
}

const DEFAULT = "default";

function AddPanelBool({
	id,
	describedBy,
	field,
	text,
	invalid,
	onText,
}: ControlProps) {
	const { t, i18n } = useLingui();
	const items = [
		...(field.required === true
			? []
			: [{ value: DEFAULT, label: resetLabel(i18n, field) }]),
		{ value: "true", label: t`True` },
		{ value: "false", label: t`False` },
	];
	return (
		<Select
			value={text === "" ? DEFAULT : text}
			items={items}
			onValueChange={(value) =>
				onText(value === null || value === DEFAULT ? "" : value)
			}
		>
			<SelectTrigger
				id={id}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
				className="h-8 w-full"
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

const TYPED = new Set<string>([
	"input-change",
	"input-paste",
	"item-press",
	"clear-press",
]);

function AddPanelReference({
	id,
	describedBy,
	field,
	text,
	invalid,
	onText,
	listed,
}: ControlProps & { listed: ReferenceNames }) {
	const { t } = useLingui();
	const { kinds, sorted } = listed;
	return (
		<Combobox<string>
			items={sorted}
			value={sorted.includes(text) ? text : null}
			inputValue={text}
			// The text is the value: a name the list lacks stays when the list closes.
			onInputValueChange={(typed, { reason }) => {
				if (TYPED.has(reason)) onText(typed);
			}}
			onValueChange={(picked) => {
				if (picked !== null) onText(picked);
			}}
		>
			<ComboboxInput
				id={id}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
				placeholder={t`Choose a ${kinds}`}
				className="h-8 w-full"
			/>
			<ComboboxContent>
				<ComboboxEmpty>{t`No name matches.`}</ComboboxEmpty>
				<ComboboxList>
					{(each: string) => (
						<ComboboxItem key={each} value={each}>
							{each}
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}
