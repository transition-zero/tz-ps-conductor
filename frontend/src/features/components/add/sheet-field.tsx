import { CaretDownIcon } from "@phosphor-icons/react";
import { useQueries } from "@tanstack/react-query";
import { cn } from "cn";
import { type ClipboardEvent, type ReactNode, useId, useState } from "react";
import { FieldControl } from "#/features/forms/field-message";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { getListFrameworkStandardTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { Button } from "#/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "#/ui/components/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "#/ui/components/input-group";
import { SectionLabel } from "#/ui/components/page-header";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import { useKeyboardFocusWithin } from "#/ui/hooks/use-keyboard-focus";
import { BoolToggle } from "../bool-toggle";
import {
	type FieldHelper,
	FieldHelperButton,
	type FieldHelperContext,
} from "../field-helper";
import { asBool } from "../grid/grid-fields";
import { defaultPlaceholder } from "../grid/values";
import {
	listedNames,
	type NetworkScope,
	ReferenceCommand,
	type ReferenceTarget,
} from "../reference-command";
import { componentRowsQueryOptions } from "../rows/component-rows";
import { singular } from "../type-label";
import { useDraft } from "../use-draft";

// A field's help shows while its name is hovered or the row has keyboard focus, and is
// otherwise left to screen readers, through the input's aria-describedby. It floats
// over the rows below and lets clicks through: in the flow, its collapse on blur would
// move the next row between mousedown and mouseup, and a click on a checkbox there
// would be lost.
export function SheetRow({
	label,
	htmlFor,
	hint,
	help,
	invalid,
	after,
	children,
}: {
	label: string;
	htmlFor: string;
	hint?: string;
	help?: string;
	invalid: boolean;
	after?: ReactNode;
	children: (describedBy: string | undefined) => ReactNode;
}) {
	const [hovered, setHovered] = useState(false);
	const keyboard = useKeyboardFocusWithin();
	const helpId = useId();
	const helped = help !== undefined && help !== "";
	const describedBy = helped ? helpId : undefined;
	return (
		<Field
			data-invalid={invalid}
			{...keyboard.handlers}
			className="gap-1 @sm:grid @sm:grid-cols-[9rem_minmax(0,1fr)] @sm:items-start @sm:gap-x-3"
		>
			<div className="relative flex min-w-0 flex-col @sm:min-h-7 @sm:justify-center">
				<FieldLabel
					htmlFor={htmlFor}
					className={cn(
						"break-words leading-tight",
						helped && "cursor-help decoration-dotted hover:underline",
					)}
					onMouseEnter={() => setHovered(true)}
					onMouseLeave={() => setHovered(false)}
				>
					{label}
				</FieldLabel>
				{hint !== undefined && (
					<span className="text-muted-foreground text-xs">{hint}</span>
				)}
				{helped && (
					<p
						id={helpId}
						className={
							hovered || keyboard.focused
								? "pointer-events-none absolute start-0 top-full z-10 mt-1 w-72 max-w-[80vw] rounded-md border bg-popover px-2 py-1 text-popover-foreground text-xs shadow-md"
								: "sr-only"
						}
					>
						{help}
					</p>
				)}
			</div>
			<div className="flex min-w-0 flex-col gap-1">
				{children(describedBy)}
				{after}
			</div>
		</Field>
	);
}

export function SheetSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	const heading = useId();
	return (
		<section aria-labelledby={heading} className="flex flex-col gap-2">
			<SectionLabel
				id={heading}
				render={(props) => <h3 {...props} />}
				className="font-medium"
			>
				{title}
			</SectionLabel>
			<FieldGroup className="gap-2">{children}</FieldGroup>
		</section>
	);
}

export function HeldNote({
	label,
	fields,
}: {
	label: string;
	fields: readonly FieldDescription[];
}) {
	if (fields.length === 0) {
		return null;
	}
	return (
		<p className="text-muted-foreground text-sm">
			{label}: {fields.map((field) => field.display_name).join(", ")}.
		</p>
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

export interface SheetCell {
	text: string;
	error: string | undefined;
	warning: string | undefined;
	onText: (text: string) => void;
	onWarning: (warning: string | undefined) => void;
	onListedError: (error: string | undefined) => void;
}

export interface NameCell extends SheetCell {
	id: number;
	name: string;
	onPaste: (lines: readonly string[]) => void;
}

// A comma is a thousands separator in a number, so it never splits a column.
function pastedColumn(event: ClipboardEvent<HTMLInputElement>) {
	const text = event.clipboardData.getData("text");
	if (!/[\r\n\t]/.test(text)) {
		return undefined;
	}
	event.preventDefault();
	const lines = text.split(/\r\n|\r|\n|\t/).map((line) => line.trim());
	while (lines.at(-1) === "") {
		lines.pop();
	}
	return lines;
}

function CellControl({
	id,
	label,
	scope,
	field,
	targets,
	cell,
	helpers,
	helperContext,
	onPaste,
	className,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
}: {
	id: string;
	label?: string;
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	cell: SheetCell;
	helpers: readonly FieldHelper[];
	helperContext: FieldHelperContext;
	onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
	className?: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}) {
	const { text, onText } = cell;
	if (targets.length > 0) {
		return (
			<ReferenceInput
				id={id}
				label={label}
				scope={scope}
				field={field}
				targets={targets}
				text={text}
				invalid={invalid}
				describedBy={describedBy}
				className={className}
				onText={onText}
				onWarning={cell.onWarning}
				onListedError={cell.onListedError}
			/>
		);
	}
	if (field.value_type === "bool") {
		return (
			<div className={cn("flex min-h-7 items-center", className)}>
				<BoolToggle
					id={id}
					name={label ?? field.display_name}
					value={text === "" ? null : text === "true"}
					fallback={asBool(field.default)}
					resettable={field.required !== true}
					invalid={invalid}
					describedBy={describedBy}
					onChange={(value) => onText(value === null ? "" : String(value))}
				/>
			</div>
		);
	}
	return (
		<InputGroup className={cn("h-7", className)}>
			<InputGroupInput
				id={id}
				aria-label={label}
				value={text}
				placeholder={defaultPlaceholder(field)}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				className="h-full"
				onChange={(event) => onText(event.target.value)}
				onPaste={onPaste}
			/>
			{(field.unit !== null || helpers.length > 0) && (
				<InputGroupAddon align="inline-end">
					{field.unit !== null && (
						<InputGroupText
							title={field.unit}
							className="block max-w-20 truncate text-[11px]"
						>
							{field.unit}
						</InputGroupText>
					)}
					{helpers.map((helper) => (
						<FieldHelperButton
							key={helper.label}
							helper={helper}
							context={helperContext}
							field={field}
							current={text}
							onUse={(value) => onText(String(value))}
						/>
					))}
				</InputGroupAddon>
			)}
		</InputGroup>
	);
}

// `perName` holds a cell per name once the field takes separate values; `onSeparate`
// is absent while there is only one name.
export function SheetField({
	scope,
	field,
	targets,
	shared,
	perName,
	helpers,
	helperContext,
	onSeparate,
}: {
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	shared: SheetCell;
	perName: readonly NameCell[] | undefined;
	helpers: readonly FieldHelper[];
	helperContext: FieldHelperContext;
	onSeparate: ((separate: boolean) => void) | undefined;
}) {
	const id = `add-component-${field.name}`;
	const cellId = (cell: NameCell) => `${id}-${cell.id}`;
	const separate = perName !== undefined;
	const first = perName?.[0];
	const toggle = onSeparate !== undefined && (
		<Button
			type="button"
			variant="link"
			aria-label={`${separate ? "Single value" : "Separate values"} for ${field.display_name}`}
			className="h-auto self-end p-0 text-xs"
			onClick={() => onSeparate(!separate)}
		>
			{separate ? "Single value" : "Separate values"}
		</Button>
	);
	return (
		<SheetRow
			label={field.display_name}
			htmlFor={first === undefined ? id : cellId(first)}
			hint={hintOf(field, targets)}
			help={field.description}
			// A separate field marks only the names with a problem.
			invalid={!separate && shared.error !== undefined}
			after={toggle}
		>
			{(describedBy) =>
				perName === undefined ? (
					<FieldControl error={shared.error} warning={shared.warning}>
						<CellControl
							id={id}
							scope={scope}
							field={field}
							targets={targets}
							cell={shared}
							aria-describedby={describedBy}
							helpers={helpers}
							helperContext={helperContext}
						/>
					</FieldControl>
				) : (
					<div className="flex flex-col gap-1">
						{perName.map((cell) => (
							<div
								key={cell.id}
								className="grid grid-cols-[minmax(0,5rem)_minmax(0,1fr)] items-center gap-2"
							>
								<label
									htmlFor={cellId(cell)}
									className="truncate text-muted-foreground text-xs"
								>
									{cell.name}
								</label>
								<FieldControl
									error={cell.error}
									warning={cell.warning ?? shared.warning}
								>
									<CellControl
										id={cellId(cell)}
										label={`${field.display_name} for ${cell.name}`}
										scope={scope}
										field={field}
										targets={targets}
										cell={cell}
										aria-describedby={describedBy}
										helpers={[]}
										helperContext={helperContext}
										onPaste={(event) => {
											const lines = pastedColumn(event);
											if (lines !== undefined && lines.length > 0) {
												cell.onPaste(lines);
											}
										}}
									/>
								</FieldControl>
							</div>
						))}
					</div>
				)
			}
		</SheetRow>
	);
}

function describeTargets(targets: readonly ReferenceTarget[]): string {
	return targets.map((target) => singular(target.componentType)).join(" or ");
}

function ReferenceInput({
	id,
	label,
	scope,
	field,
	targets,
	text,
	invalid,
	describedBy,
	className,
	onText,
	onWarning,
	onListedError,
}: {
	id: string;
	label: string | undefined;
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	text: string;
	invalid: boolean | undefined;
	describedBy: string | undefined;
	className: string | undefined;
	onText: (text: string) => void;
	onWarning: (warning: string | undefined) => void;
	onListedError: (error: string | undefined) => void;
}) {
	const [open, setOpen] = useState(false);
	const strength = field.references?.strength ?? null;
	const draft = useDraft(scope.project, scope.network);
	const rows = useQueries({
		queries: targets.map((target) =>
			componentRowsQueryOptions(scope.project, scope.network, target.token),
		),
	});
	const standard = useQueries({
		queries: (field.references?.also_catalogue === true ? targets : []).map(
			(target) =>
				getListFrameworkStandardTypesQueryOptions(
					scope.framework,
					target.token,
				),
		),
	});
	const listed = listedNames(
		draft,
		targets,
		rows.map((query) => query.data),
		standard.map((query) => query.data),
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
				aria-label={label}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				render={
					<Button
						type="button"
						variant="outline"
						className={cn(
							"h-7 w-full justify-between font-normal",
							text === "" && "text-muted-foreground",
							className,
						)}
					/>
				}
			>
				<span className="truncate">
					{text === ""
						? (defaultPlaceholder(field) ?? `Choose a ${names}`)
						: text}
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
					resetLabel={defaultPlaceholder(field) ?? "Leave empty"}
					free={strength !== "required"}
					listed={listed}
				/>
			</PopoverContent>
		</Popover>
	);
}
