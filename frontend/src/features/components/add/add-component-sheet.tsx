import { type FormEvent, useEffect, useState } from "react";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Button } from "#/ui/components/button";
import { FieldGroup } from "#/ui/components/field";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import {
	createComponent,
	type DraftRow,
	editField,
	type IncomingField,
	renameComponent,
	sameValue,
} from "../draft/draft";
import { updateDraft } from "../draft/store";
import { useComponentsEditor } from "../editor-context";
import { type FieldHelper, helpersFor } from "../field-helper";
import {
	nameProblem,
	namesInUse,
	nextFreeName,
	parseValue,
} from "../grid/values";
import type { NetworkScope, ReferenceTarget } from "../reference-command";
import { singular } from "../type-label";
import { constraintAdvisories, type Messages } from "./sense-warning";
import { HeldNote, NameField, SheetField, SheetSection } from "./sheet-field";

export interface AddComponentProps {
	scope: NetworkScope;
	baseVersion: string;
	type: string;
	componentType: string;
	fields: readonly FieldDescription[];
	shownColumns: ReadonlySet<string>;
	rows: readonly DraftRow[];
	targetsOf: (field: FieldDescription) => ReferenceTarget[];
	incoming: readonly IncomingField[];
	helpers: readonly FieldHelper[];
	source?: SheetSource;
}

// `row` is as the draft shows it; `series` names the fields it holds a series for,
// which a component body cannot carry.
export interface SheetSource {
	mode: "duplicate" | "edit";
	row: DraftRow;
	series: readonly string[];
}

type Texts = Readonly<Record<string, string>>;

function withMessage(
	messages: Messages,
	field: string,
	message: string | undefined,
): Messages {
	const { [field]: _, ...rest } = messages;
	return message === undefined ? rest : { ...rest, [field]: message };
}

// A series-only field takes no single value, so a form cannot set it.
const offered = (field: FieldDescription) =>
	field.series_support !== "required";

const isCurve = (value: unknown) => typeof value === "object" && value !== null;

function sourceTexts(
	fields: readonly FieldDescription[],
	source: SheetSource | undefined,
): Texts {
	if (source === undefined) {
		return {};
	}
	return Object.fromEntries(
		fields.flatMap((field) => {
			const value = source.row.body[field.name];
			return value === null || value === undefined || typeof value === "object"
				? []
				: [[field.name, String(value)]];
		}),
	);
}

export function AddComponentSheet({
	open,
	onOpenChange,
	...props
}: AddComponentProps & {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { source } = props;
	const [unsaved, setUnsaved] = useState(false);
	const [asking, setAsking] = useState(false);
	const title =
		source === undefined
			? `Add ${singular(props.componentType)}`
			: `${source.mode === "edit" ? "Edit" : "Duplicate"} ${source.row.body.name}`;
	return (
		<Sheet
			open={open}
			onOpenChange={(next) => {
				if (!next && unsaved) {
					setAsking(true);
				} else {
					onOpenChange(next);
				}
			}}
		>
			<AlertDialog open={asking} onOpenChange={setAsking}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Discard your input?</AlertDialogTitle>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep editing</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								setAsking(false);
								onOpenChange(false);
							}}
						>
							Discard
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<SheetContent className="gap-0 data-[side=right]:sm:max-w-md">
				<SheetHeader className="border-b">
					<SheetTitle>{title}</SheetTitle>
					<SheetDescription>
						{source?.mode === "edit" ? "Changes go to" : "Added to"} your draft.
						Fields left empty take the framework default.
					</SheetDescription>
				</SheetHeader>
				{open && (
					<AddComponentForm
						{...props}
						onDone={() => onOpenChange(false)}
						onUnsaved={setUnsaved}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
}

function AddComponentForm({
	scope,
	baseVersion,
	type,
	componentType,
	fields,
	shownColumns,
	rows,
	targetsOf,
	incoming,
	helpers,
	source,
	onDone,
	onUnsaved,
}: AddComponentProps & {
	onDone: () => void;
	onUnsaved: (unsaved: boolean) => void;
}) {
	const editing = source?.mode === "edit" ? source.row : undefined;
	const { clearRefusal } = useComponentsEditor();
	const inUse = namesInUse(
		editing === undefined
			? rows
			: rows.filter((row) => row.key !== editing.key),
	);
	const [initialName] = useState(() =>
		editing !== undefined
			? editing.body.name
			: nextFreeName(
					source?.row.body.name ?? `New ${singular(componentType)}`,
					inUse,
				),
	);
	const [name, setName] = useState(initialName);
	const series = new Set(source?.series);
	const heldSeries = fields.filter(
		(field) => editing !== undefined && series.has(field.name),
	);
	const heldCurves = fields.filter(
		(field) =>
			editing !== undefined &&
			!series.has(field.name) &&
			isCurve(editing.body[field.name]),
	);
	const inputs = fields
		.filter(offered)
		.filter(
			(field) => !heldSeries.includes(field) && !heldCurves.includes(field),
		);
	const isUsual = (field: FieldDescription) =>
		field.default_rank !== null || shownColumns.has(field.name);
	const [initial] = useState<Texts>(() => sourceTexts(inputs, source));
	const [texts, setTexts] = useState<Texts>(initial);
	const [showAll, setShowAll] = useState(() =>
		fields.some(
			(field) =>
				field.required !== true && !isUsual(field) && field.name in texts,
		),
	);
	const [attempted, setAttempted] = useState(false);
	const [nameTouched, setNameTouched] = useState(false);
	const [warnings, setWarnings] = useState<Messages>({});
	const [listedErrors, setListedErrors] = useState<Messages>({});

	const unsaved =
		name !== initialName ||
		Object.keys({ ...initial, ...texts }).some(
			(field) => (texts[field] ?? "") !== (initial[field] ?? ""),
		);
	useEffect(() => {
		onUnsaved(unsaved);
		return () => onUnsaved(false);
	}, [unsaved, onUnsaved]);

	const required = inputs.filter((field) => field.required === true);
	const usual = inputs.filter(
		(field) => field.required !== true && isUsual(field),
	);
	const others = inputs.filter(
		(field) => field.required !== true && !isUsual(field),
	);

	const trimmed = name.trim();
	const nameError = nameProblem(trimmed, "", inUse);
	const parsed = new Map(
		inputs.map((field) => [
			field.name,
			parseValue(field, texts[field.name] ?? ""),
		]),
	);
	const errorOf = (field: FieldDescription): string | undefined => {
		const result = parsed.get(field.name);
		return (
			listedErrors[field.name] ??
			(result !== undefined && "error" in result ? result.error : undefined)
		);
	};

	// A field is written only when its text changed, so a value the form cannot show
	// exactly (an explicit empty string) is left as the draft holds it.
	const applyEdit = (
		row: DraftRow,
		values: readonly (readonly [string, unknown])[],
	) => {
		const key = { type, name: row.key };
		const changed = values.filter(
			([field, value]) =>
				(texts[field] ?? "") !== (initial[field] ?? "") &&
				!sameValue(value, row.body[field] ?? null),
		);
		const renamed = trimmed !== row.body.name;
		for (const [field] of changed) {
			clearRefusal(type, row.key, field);
		}
		if (renamed) {
			clearRefusal(type, row.key, "name");
		}
		if (changed.length > 0 || renamed) {
			updateDraft(scope.project, scope.network, baseVersion, (draft) => {
				const edited = changed.reduce(
					(next, [field, value]) =>
						editField(next, key, field, value, row.saved),
					draft,
				);
				return renamed
					? renameComponent(edited, key, trimmed, row.saved, incoming)
					: edited;
			});
		}
		onDone();
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setAttempted(true);
		if (
			nameError !== undefined ||
			inputs.some((field) => errorOf(field) !== undefined)
		) {
			return;
		}
		const values = inputs.flatMap((field) => {
			const result = parsed.get(field.name);
			return result !== undefined && "value" in result
				? [[field.name, result.value] as const]
				: [];
		});
		if (editing !== undefined) {
			applyEdit(editing, values);
			return;
		}
		const body = Object.fromEntries(
			values.filter(([, value]) => value !== null),
		);
		updateDraft(scope.project, scope.network, baseVersion, (draft) =>
			createComponent(draft, type, { ...body, name: trimmed }),
		);
		onDone();
	};

	const advisories = constraintAdvisories(componentType, fields, texts);

	const helperContext = {
		...scope,
		type,
		fields: inputs,
		values: Object.fromEntries(
			[...parsed].flatMap(([field, result]) =>
				"value" in result && result.value !== null
					? [[field, result.value]]
					: [],
			),
		),
	};

	const setText = (field: string, text: string) =>
		setTexts((current) => ({ ...current, [field]: text }));

	const renderField = (field: FieldDescription) => (
		<SheetField
			key={field.name}
			scope={scope}
			field={field}
			targets={targetsOf(field)}
			text={texts[field.name] ?? ""}
			error={attempted ? errorOf(field) : undefined}
			warning={warnings[field.name] ?? advisories[field.name]}
			helpers={helpersFor(helpers, field, type)}
			helperContext={helperContext}
			onText={(text) => setText(field.name, text)}
			onWarning={(warning) =>
				setWarnings((current) => withMessage(current, field.name, warning))
			}
			onListedError={(error) =>
				setListedErrors((current) => withMessage(current, field.name, error))
			}
		/>
	);

	return (
		<form noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
			<div className="@container flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{source?.mode === "duplicate" && (
					<HeldNote
						label="Series are not copied"
						fields={fields.filter((field) => series.has(field.name))}
					/>
				)}
				<HeldNote label="Series are not edited here" fields={heldSeries} />
				<HeldNote label="Curves are not edited here" fields={heldCurves} />
				<FieldGroup className="gap-2">
					<NameField
						value={name}
						error={attempted || nameTouched ? nameError : undefined}
						onChange={(value) => {
							setName(value);
							setNameTouched(true);
						}}
					/>
					{required.map(renderField)}
				</FieldGroup>
				{usual.length > 0 && (
					<SheetSection title="Common fields">
						{usual.map(renderField)}
					</SheetSection>
				)}
				{others.length > 0 &&
					(showAll ? (
						<SheetSection title="Other fields">
							{others.map(renderField)}
						</SheetSection>
					) : (
						<Button
							type="button"
							variant="link"
							className="h-auto self-start p-0"
							onClick={() => setShowAll(true)}
						>
							Show all {inputs.length} fields
						</Button>
					))}
			</div>
			<SheetFooter className="flex-row justify-end border-t">
				<Button type="button" variant="outline" onClick={onDone}>
					Cancel
				</Button>
				<Button type="submit">
					{editing === undefined ? "Add to draft" : "Apply to draft"}
				</Button>
			</SheetFooter>
		</form>
	);
}
