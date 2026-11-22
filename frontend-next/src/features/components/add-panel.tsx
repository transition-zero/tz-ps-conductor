import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQueries } from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useId, useState } from "react";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeNoun } from "@/features/components/use-range-writes";
import {
	nameProblem,
	nextFreeName,
	parseValue,
	referenceRowsQueryOptions,
	referenceTargets,
	resetLabel,
	senseWarning,
	shownDefault,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import { type DraftRow, overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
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
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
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
	componentType: string;
	noun: TypeNoun;
	// The type's input fields, in their declared order.
	fields: readonly FieldDescription[];
	shownColumns: ReadonlySet<string>;
	series: TypeSeries;
	source?: AddPanelSource;
	// After the panel, opened without a source, added to the draft.
	onAdded: () => void;
	onClose: () => void;
}

type Texts = Record<string, string>;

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
				field.name,
				value === null || value === undefined || isCurve(value)
					? ""
					: String(value),
			];
		}),
	);
}

export function AddPanel({
	editing,
	componentType,
	noun,
	fields,
	shownColumns,
	series,
	source,
	onAdded,
	onClose,
}: AddPanelProps) {
	const { t, i18n } = useLingui();
	const heading = useId();
	const row = source?.row;
	const editRow = source?.mode === "edit" ? row : undefined;
	const held = (field: FieldDescription) =>
		row !== undefined && stepsOf(series, field.name, row.key) !== undefined;
	const heldSeries = fields.filter(held);
	const heldCurves =
		editRow === undefined
			? []
			: fields.filter((field) => isCurve(editRow.body[field.name]));
	const inputs = fields.filter(
		(field) =>
			offered(field) &&
			!(editRow !== undefined && held(field)) &&
			!heldCurves.includes(field),
	);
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
				defaults.values[field.name] !== "",
		),
	);
	const [asking, setAsking] = useState(false);

	const nameErrors = (text: string) => {
		const names = editRow === undefined ? linesOf(text) : [text];
		if (names.length === 0) return [t`A name is required.`];
		const errors = names.flatMap((name, index) => {
			const problem = nameProblem(name, editRow?.body.name ?? "", inUse);
			if (problem !== undefined) return [problem];
			return names.indexOf(name) < index ? [t`${name} is listed twice.`] : [];
		});
		if (names.length > MOST_NAMES) {
			const most = i18n.number(MOST_NAMES);
			errors.push(
				t`The panel adds up to ${most} names. Import a file for more.`,
			);
		}
		return [...new Set(errors)];
	};
	const valueError = (field: FieldDescription, text: string) => {
		const parsed = parseValue(field, text);
		return "error" in parsed ? parsed.error : undefined;
	};
	const parsedValue = (field: FieldDescription, text: string) => {
		const parsed = parseValue(field, text);
		return "value" in parsed ? parsed.value : null;
	};

	const form = useForm({
		defaultValues: defaults,
		onSubmit: async ({ value }) => {
			if (editRow !== undefined) {
				const writes = inputs.flatMap((field) => {
					const text = value.values[field.name] ?? "";
					return text === defaults.values[field.name]
						? []
						: [
								{
									row: editRow,
									field: field.name,
									value: parsedValue(field, text),
								},
							];
				});
				if (writes.length > 0) editing.editCells(writes);
				const name = value.names.trim();
				if (name !== editRow.body.name) editing.rename?.(editRow, name);
				onClose();
				return;
			}
			const shared = Object.fromEntries(
				inputs.flatMap((field) => {
					const parsed = parsedValue(field, value.values[field.name] ?? "");
					return parsed === null ? [] : [[field.name, parsed] as const];
				}),
			);
			const names = linesOf(value.names);
			const stored = await editing.addComponents(
				names.map((name) => ({ ...shared, name })),
			);
			if (!stored) return;
			if (row === undefined) onAdded();
			if (names.length > 1) {
				toast.add({
					title: plural(names.length, {
						one: `Added # ${one} to your draft.`,
						other: `Added # ${other} to your draft.`,
					}),
					type: "success",
				});
			}
			onClose();
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const attempted = useStore(
		form.store,
		(state) => state.submissionAttempts > 0,
	);
	const unsaved =
		values.names !== defaults.names ||
		inputs.some(
			(field) => values.values[field.name] !== defaults.values[field.name],
		);
	const close = () => (unsaved ? setAsking(true) : onClose());
	const warning = senseWarning(componentType, inputs, values.values);
	const count =
		editRow === undefined ? Math.max(linesOf(values.names).length, 1) : 1;

	const required = inputs.filter((field) => field.required === true);
	const usual = inputs.filter(
		(field) =>
			field.required !== true &&
			(field.default_rank !== null || shownColumns.has(field.name)),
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
			name={`values.${field.name}`}
			validators={{
				onChange: ({ value }) => valueError(field, value ?? ""),
				onSubmit: ({ value }) => valueError(field, value ?? ""),
			}}
		>
			{(input) => {
				const error = attempted ? input.state.meta.errors[0] : undefined;
				const shownWarning = field.name === "sense" ? warning : undefined;
				return (
					<AddPanelRow
						id={`add-panel-${field.name}`}
						label={field.display_name}
						attribute={field.name}
						required={field.required === true}
						error={typeof error === "string" ? error : undefined}
						warning={shownWarning}
					>
						<AddPanelControl
							id={`add-panel-${field.name}`}
							editing={editing}
							field={field}
							text={input.state.value ?? ""}
							invalid={error !== undefined}
							onText={input.handleChange}
						/>
					</AddPanelRow>
				);
			}}
		</form.Field>
	);

	return (
		<Card className="min-h-0 w-full shrink-0 lg:w-95">
			<form
				noValidate
				aria-labelledby={heading}
				className="flex min-h-0 flex-1 flex-col"
				onSubmit={(event) => {
					event.preventDefault();
					void form.handleSubmit();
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
						onClick={close}
					>
						<XIcon />
					</Button>
				</div>
				<ScrollArea className="min-h-0 flex-1">
					<div className="flex flex-col gap-4 p-4">
						{heldSeries.length > 0 && (
							<p className="text-muted-foreground">
								{editRow === undefined
									? t`Series are not copied: ${listOf(heldSeries)}.`
									: t`Series are not edited here: ${listOf(heldSeries)}.`}
							</p>
						)}
						{heldCurves.length > 0 && (
							<p className="text-muted-foreground">
								{t`Curves are not edited here: ${listOf(heldCurves)}.`}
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
								const error = attempted
									? input.state.meta.errors[0]
									: undefined;
								const errorText = typeof error === "string" ? error : undefined;
								return editRow === undefined ? (
									<AddPanelRow
										id="add-panel-names"
										label={t`Names`}
										required
										error={errorText}
										hint={t`One per line, up to ${i18n.number(MOST_NAMES)}.`}
									>
										<Textarea
											id="add-panel-names"
											autoFocus
											rows={3}
											value={input.state.value}
											aria-required
											aria-invalid={errorText !== undefined}
											onFocus={(event) => event.currentTarget.select()}
											onChange={(event) =>
												input.handleChange(event.target.value)
											}
										/>
									</AddPanelRow>
								) : (
									<AddPanelRow
										id="add-panel-names"
										label={t`Name`}
										required
										error={errorText}
									>
										<InputGroup className="h-8">
											<InputGroupInput
												id="add-panel-names"
												autoFocus
												value={input.state.value}
												aria-required
												aria-invalid={errorText !== undefined}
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
					</div>
				</ScrollArea>
				<div className="flex shrink-0 justify-end gap-2 border-t p-3">
					<Button type="button" variant="ghost" onClick={onClose}>
						{t`Cancel`}
					</Button>
					<Button type="submit">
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
			<Dialog open={asking} onOpenChange={setAsking}>
				<DialogContent showCloseButton={false} className="sm:max-w-100">
					<DialogHeader>
						<DialogTitle>{t`Discard your input?`}</DialogTitle>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setAsking(false)}>
							{t`Keep editing`}
						</Button>
						<Button
							variant="destructive"
							onClick={() => {
								setAsking(false);
								onClose();
							}}
						>
							{t`Discard`}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</Card>
	);
}

function listOf(fields: readonly FieldDescription[]) {
	return fields.map((field) => field.display_name).join(", ");
}

export function AddPanelRow({
	id,
	label,
	attribute,
	required = false,
	error,
	warning,
	hint,
	children,
}: {
	id: string;
	label: string;
	attribute?: string;
	required?: boolean;
	error?: string;
	warning?: string;
	hint?: string;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={id} className="flex items-baseline gap-1.5">
				<span className="font-medium text-foreground">{label}</span>
				{required && (
					<AsteriskIcon aria-hidden className="-ms-1 size-3 text-destructive" />
				)}
				{attribute !== undefined && attribute !== label && (
					<span className="text-foreground-faint text-xs">{attribute}</span>
				)}
			</label>
			{children}
			{hint !== undefined && error === undefined && (
				<p className="text-muted-foreground text-xs">{hint}</p>
			)}
			{error?.split("\n").map((line) => (
				<p key={line} className="text-destructive text-xs">
					{line}
				</p>
			))}
			{warning !== undefined && (
				<p className="text-warning-foreground text-xs">{warning}</p>
			)}
		</div>
	);
}

function AddPanelControl({
	id,
	editing,
	field,
	text,
	invalid,
	onText,
}: {
	id: string;
	editing: EditScope;
	field: FieldDescription;
	text: string;
	invalid: boolean;
	onText: (text: string) => void;
}) {
	const { i18n } = useLingui();
	const targets = referenceTargets(field.references, editing.tokens);
	if (targets.length > 0) {
		return (
			<AddPanelReference
				id={id}
				editing={editing}
				field={field}
				targets={targets}
				text={text}
				invalid={invalid}
				onText={onText}
			/>
		);
	}
	if (field.value_type === "bool") {
		return (
			<AddPanelBool
				id={id}
				field={field}
				text={text}
				invalid={invalid}
				onText={onText}
			/>
		);
	}
	return (
		<InputGroup className="h-8">
			<InputGroupInput
				id={id}
				value={text}
				placeholder={shownDefault(i18n, field)}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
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
	field,
	text,
	invalid,
	onText,
}: {
	id: string;
	field: FieldDescription;
	text: string;
	invalid: boolean;
	onText: (text: string) => void;
}) {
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
			<SelectTrigger id={id} aria-invalid={invalid} className="h-8 w-full">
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

// Free text, with the names the draft and the saved targets hold to pick from: a name
// the network lacks is the server's to refuse or warn about.
function AddPanelReference({
	id,
	editing,
	field,
	targets,
	text,
	invalid,
	onText,
}: {
	id: string;
	editing: EditScope;
	field: FieldDescription;
	targets: readonly { componentType: string; token: string }[];
	text: string;
	invalid: boolean;
	onText: (text: string) => void;
}) {
	const { t } = useLingui();
	const { project, name, framework } = editing;
	const draft = useDraft(project, name);
	const rows = useQueries({
		queries: targets.map((target) =>
			referenceRowsQueryOptions(project, name, target.token),
		),
	});
	const standard = useQueries({
		queries:
			field.references?.also_catalogue === true
				? targets.map((target) =>
						getListFrameworkStandardTypesQueryOptions(framework, target.token),
					)
				: [],
	});
	const names = [
		...new Set([
			...targets.flatMap((target, index) =>
				overlayRows(
					draft,
					target.token,
					target.componentType,
					rows[index]?.data?.items ?? [],
				)
					.filter((each) => each.status !== "deleted")
					.map((each) => each.body.name),
			),
			...standard.flatMap((read) =>
				(read.data?.items ?? []).map((each) => each.name),
			),
		]),
	].sort((a, b) => a.localeCompare(b));
	const kinds = targets.map((target) => target.componentType).join(" / ");
	return (
		<Combobox<string>
			items={names}
			value={names.includes(text) ? text : null}
			inputValue={text}
			onInputValueChange={onText}
			onValueChange={(picked) => {
				if (picked !== null) onText(picked);
			}}
		>
			<ComboboxInput
				id={id}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				placeholder={t`Choose a ${kinds}`}
				className={cn("h-8 w-full")}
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
