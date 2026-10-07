import { CaretDownIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { type FormEvent, type ReactNode, useState } from "react";
import { FieldMessage } from "#/features/projects/field-message";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { Button } from "#/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "#/ui/components/input-group";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import { createComponent, type DraftRow } from "../draft/draft";
import { updateDraft } from "../draft/store";
import {
	type NetworkScope,
	ReferenceCommand,
	type ReferenceTarget,
	useListedNames,
} from "../grid/editors";
import {
	nameProblem,
	namesInUse,
	nextFreeName,
	parseValue,
} from "../grid/values";
import { singular } from "../type-label";

export interface AddComponentProps {
	scope: NetworkScope;
	baseVersion: string;
	type: string;
	componentType: string;
	fields: readonly FieldDescription[];
	gridDefaults: ReadonlySet<string>;
	rows: readonly DraftRow[];
	targetsOf: (field: FieldDescription) => ReferenceTarget[];
	source?: DuplicateSource;
}

// `values` is the row as the draft shows it; `series` names the fields it holds a
// series for, which a component body cannot carry.
export interface DuplicateSource {
	name: string;
	values: Readonly<Record<string, unknown>>;
	series: readonly string[];
}

type Texts = Readonly<Record<string, string>>;
type Messages = Readonly<Record<string, string>>;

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

function sourceTexts(
	fields: readonly FieldDescription[],
	source: DuplicateSource | undefined,
): Texts {
	if (source === undefined) {
		return {};
	}
	return Object.fromEntries(
		fields.flatMap((field) => {
			const value = source.values[field.name];
			return value === null || value === undefined || typeof value === "object"
				? []
				: [[field.name, String(value)]];
		}),
	);
}

function placeholderOf(field: FieldDescription): string | undefined {
	return field.default === null || field.default === ""
		? undefined
		: `default ${String(field.default)}`;
}

export function AddComponentSheet({
	open,
	onOpenChange,
	...props
}: AddComponentProps & {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const title =
		props.source === undefined
			? `Add ${singular(props.componentType)}`
			: `Duplicate ${props.source.name}`;
	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent className="gap-0 data-[side=right]:sm:max-w-md">
				<SheetHeader className="border-b">
					<SheetTitle>{title}</SheetTitle>
					<SheetDescription>
						Added to your draft. Fields left empty take the framework default.
					</SheetDescription>
				</SheetHeader>
				{open && (
					<AddComponentForm {...props} onDone={() => onOpenChange(false)} />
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
	gridDefaults,
	rows,
	targetsOf,
	source,
	onDone,
}: AddComponentProps & { onDone: () => void }) {
	const inUse = namesInUse(rows);
	const [name, setName] = useState(() =>
		nextFreeName(source?.name ?? `New ${singular(componentType)}`, inUse),
	);
	const [texts, setTexts] = useState<Texts>(() =>
		sourceTexts(fields.filter(offered), source),
	);
	const [showAll, setShowAll] = useState(() =>
		fields.some(
			(field) =>
				field.required !== true &&
				!gridDefaults.has(field.name) &&
				field.name in texts,
		),
	);
	const [attempted, setAttempted] = useState(false);
	const [nameTouched, setNameTouched] = useState(false);
	const [warnings, setWarnings] = useState<Messages>({});
	const [listedErrors, setListedErrors] = useState<Messages>({});

	const inputs = fields.filter(offered);
	const required = inputs.filter((field) => field.required === true);
	const usual = inputs.filter(
		(field) => field.required !== true && gridDefaults.has(field.name),
	);
	const others = inputs.filter(
		(field) => field.required !== true && !gridDefaults.has(field.name),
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

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setAttempted(true);
		if (
			nameError !== undefined ||
			inputs.some((field) => errorOf(field) !== undefined)
		) {
			return;
		}
		const body: Record<string, unknown> = {};
		for (const field of inputs) {
			const result = parsed.get(field.name);
			if (result !== undefined && "value" in result && result.value !== null) {
				body[field.name] = result.value;
			}
		}
		updateDraft(scope.project, scope.network, baseVersion, (draft) =>
			createComponent(draft, type, { ...body, name: trimmed }),
		);
		onDone();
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
			warning={warnings[field.name]}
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
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{source !== undefined && source.series.length > 0 && (
					<p className="text-muted-foreground text-sm">
						Series are not copied: {source.series.join(", ")}.
					</p>
				)}
				<FieldGroup className="gap-1">
					<Field
						data-invalid={(attempted || nameTouched) && nameError !== undefined}
						className="gap-1.5"
					>
						<FieldRow
							label="Name"
							htmlFor="add-component-name"
							hint="required"
						/>
						<Input
							id="add-component-name"
							value={name}
							onChange={(event) => {
								setName(event.target.value);
								setNameTouched(true);
							}}
							aria-invalid={
								(attempted || nameTouched) && nameError !== undefined
							}
						/>
						<FieldMessage
							error={attempted || nameTouched ? nameError : undefined}
							value={name}
						/>
					</Field>
					{required.map(renderField)}
				</FieldGroup>
				{usual.length > 0 && (
					<Section title="Common fields">{usual.map(renderField)}</Section>
				)}
				{showAll
					? others.length > 0 && (
							<Section title="Other fields">{others.map(renderField)}</Section>
						)
					: others.length > 0 && (
							<Button
								type="button"
								variant="link"
								className="h-auto self-start p-0"
								onClick={() => setShowAll(true)}
							>
								Show all {inputs.length} fields
							</Button>
						)}
			</div>
			<SheetFooter className="flex-row justify-end border-t">
				<Button type="button" variant="outline" onClick={onDone}>
					Cancel
				</Button>
				<Button type="submit">Add to draft</Button>
			</SheetFooter>
		</form>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section aria-label={title} className="flex flex-col gap-3">
			<h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
				{title}
			</h3>
			<FieldGroup className="gap-1">{children}</FieldGroup>
		</section>
	);
}

function FieldRow({
	label,
	htmlFor,
	hint,
}: {
	label: string;
	htmlFor: string;
	hint?: string;
}) {
	return (
		<div className="flex items-baseline justify-between gap-2">
			<FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
			{hint !== undefined && (
				<span className="text-muted-foreground text-xs">{hint}</span>
			)}
		</div>
	);
}

function hintOf(
	field: FieldDescription,
	targets: readonly ReferenceTarget[],
): string | undefined {
	const parts = [
		...(field.required === true ? ["required"] : []),
		...(targets.length > 0
			? [`→ ${targets.map((target) => target.componentType).join(" or ")}`]
			: []),
	];
	return parts.length === 0 ? undefined : parts.join(" · ");
}

function SheetField({
	scope,
	field,
	targets,
	text,
	error,
	warning,
	onText,
	onWarning,
	onListedError,
}: {
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	text: string;
	error: string | undefined;
	warning: string | undefined;
	onText: (text: string) => void;
	onWarning: (warning: string | undefined) => void;
	onListedError: (error: string | undefined) => void;
}) {
	const id = `add-component-${field.name}`;
	const invalid = error !== undefined;
	return (
		<Field data-invalid={invalid} className="gap-1.5">
			<FieldRow
				label={field.display_name}
				htmlFor={id}
				hint={hintOf(field, targets)}
			/>
			{targets.length > 0 ? (
				<ReferenceInput
					id={id}
					scope={scope}
					field={field}
					targets={targets}
					text={text}
					invalid={invalid}
					onText={onText}
					onWarning={onWarning}
					onListedError={onListedError}
				/>
			) : field.value_type === "bool" ? (
				<BoolInput id={id} field={field} text={text} onText={onText} />
			) : (
				<InputGroup>
					<InputGroupInput
						id={id}
						value={text}
						placeholder={placeholderOf(field)}
						aria-invalid={invalid}
						onChange={(event) => onText(event.target.value)}
					/>
					{field.unit !== null && (
						<InputGroupAddon align="inline-end">
							<InputGroupText>{field.unit}</InputGroupText>
						</InputGroupAddon>
					)}
				</InputGroup>
			)}
			<FieldMessage error={error} warning={warning} />
		</Field>
	);
}

const DEFAULT_CHOICE = "default";

function BoolInput({
	id,
	field,
	text,
	onText,
}: {
	id: string;
	field: FieldDescription;
	text: string;
	onText: (text: string) => void;
}) {
	return (
		<Select
			value={text === "" ? null : text}
			onValueChange={(next) =>
				onText(next === null || next === DEFAULT_CHOICE ? "" : String(next))
			}
		>
			<SelectTrigger id={id} className="w-full">
				<SelectValue placeholder={placeholderOf(field) ?? "default"} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="true">true</SelectItem>
				<SelectItem value="false">false</SelectItem>
				<SelectItem value={DEFAULT_CHOICE}>
					{placeholderOf(field) ?? "default"}
				</SelectItem>
			</SelectContent>
		</Select>
	);
}

function describeTargets(targets: readonly ReferenceTarget[]): string {
	return targets.map((target) => singular(target.componentType)).join(" or ");
}

function ReferenceInput({
	id,
	scope,
	field,
	targets,
	text,
	invalid,
	onText,
	onWarning,
	onListedError,
}: {
	id: string;
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	text: string;
	invalid: boolean;
	onText: (text: string) => void;
	onWarning: (warning: string | undefined) => void;
	onListedError: (error: string | undefined) => void;
}) {
	const [open, setOpen] = useState(false);
	const strength = field.references?.strength ?? null;
	const listed = useListedNames(
		scope,
		targets,
		field.references?.also_catalogue === true,
	);
	const names = describeTargets(targets);

	const pick = (value: string | null) => {
		const chosen = value ?? "";
		onText(chosen);
		setOpen(false);
		const dangling =
			chosen !== "" && listed !== undefined && !listed.has(chosen);
		onWarning(
			dangling && strength === "advisory"
				? `No ${names} named ${chosen} — saving will warn, not refuse.`
				: undefined,
		);
		onListedError(
			dangling && strength === "required"
				? `No ${names} named ${chosen}.`
				: undefined,
		);
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				id={id}
				role="combobox"
				aria-invalid={invalid}
				render={
					<Button
						type="button"
						variant="outline"
						className={cn(
							"w-full justify-between font-normal",
							text === "" && "text-muted-foreground",
						)}
					/>
				}
			>
				<span className="truncate">
					{text === "" ? (placeholderOf(field) ?? `Choose a ${names}`) : text}
				</span>
				<CaretDownIcon className="size-4 text-muted-foreground" />
			</PopoverTrigger>
			<PopoverContent align="start" className="w-(--anchor-width) p-1">
				<ReferenceCommand
					scope={scope}
					field={field}
					targets={targets}
					current={text}
					onPick={pick}
					resetLabel={placeholderOf(field) ?? "Leave empty"}
					free={strength !== "required"}
					listed={listed}
				/>
			</PopoverContent>
		</Popover>
	);
}
