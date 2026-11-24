import { CaretDownIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { useQueries } from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { cn } from "cn";
import {
	type ClipboardEvent,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { FieldControl } from "#/features/forms/field-message";
import { HelpPopover } from "#/features/forms/help";
import { plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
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

export function SheetRow({
	label,
	htmlFor,
	attribute,
	required = false,
	hint,
	invalid,
	help,
	after,
	children,
}: {
	label: string;
	htmlFor: string;
	attribute?: string;
	required?: boolean;
	hint?: string;
	invalid: boolean;
	help?: ReactNode;
	after?: ReactNode;
	children: ReactNode;
}) {
	return (
		<Field data-invalid={invalid} className="gap-1.5">
			<div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
				<FieldLabel htmlFor={htmlFor} className="gap-0 leading-tight">
					{label}
					{required && (
						<span aria-hidden className="ms-0.5 text-destructive">
							*
						</span>
					)}
				</FieldLabel>
				{/* The 24px button would otherwise make this line taller than its label. */}
				{help && <span className="-my-1 flex">{help}</span>}
				{(attribute !== undefined || hint !== undefined) && (
					<span className="text-muted-foreground/70 text-xs">
						{[attribute, hint].filter(Boolean).join(" · ")}
					</span>
				)}
			</div>
			<div className="flex min-w-0 flex-col gap-1">
				{children}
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
			<FieldGroup className="gap-3">{children}</FieldGroup>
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

function hintOf(targets: readonly ReferenceTarget[]): string | undefined {
	return targets.length === 0
		? undefined
		: `→ ${targets.map((target) => target.componentType).join(" or ")}`;
}

export interface SheetCell {
	text: string;
	error: string | undefined;
	warning: string | undefined;
	onText: (text: string) => void;
	onWarning: (warning: string | undefined) => void;
	onListedError: (error: string | undefined) => void;
	// Called once, when the names have loaded, if the field is empty and exactly one
	// name may fill it.
	onOnlyName?: (name: string) => void;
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
	const required = field.required === true;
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
				required={required}
				describedBy={describedBy}
				className={className}
				onText={onText}
				onWarning={cell.onWarning}
				onListedError={cell.onListedError}
				onOnlyName={cell.onOnlyName}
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
					resettable={!required}
					required={required}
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
				aria-required={required || undefined}
				aria-describedby={describedBy}
				className="h-full"
				onChange={(event) => onText(event.target.value)}
				onPaste={onPaste}
			/>
			{(field.unit !== null || helpers.length > 0) && (
				<InputGroupAddon align="inline-end">
					{field.unit !== null && (
						<InputGroupText className="whitespace-nowrap text-[11px] tabular-nums">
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

// `count` is the length of the series the sheet holds, undefined while it holds none.
export interface SheetSeries {
	count: number | undefined;
	onLoad: () => void;
	onCopy: () => void;
	onRemove: () => void;
}

function AddSeriesMenu({
	id,
	field,
	series,
}: {
	id: string | undefined;
	field: FieldDescription;
	series: SheetSeries;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						id={id}
						type="button"
						variant="outline"
						size="icon-xs"
						aria-label={`Add series for ${field.display_name}`}
						title="Add series"
						className="mt-0.5 shrink-0"
					/>
				}
			>
				<PlusIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="min-w-48">
				<DropdownMenuItem onClick={series.onLoad}>
					Load from CSV…
				</DropdownMenuItem>
				<DropdownMenuItem onClick={series.onCopy}>
					Copy from another series…
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function HeldSeries({
	id,
	field,
	count,
	onRemove,
}: {
	id: string;
	field: FieldDescription;
	count: number;
	onRemove: () => void;
}) {
	return (
		<div className="flex h-7 items-center justify-between gap-2 rounded-md border bg-muted/40 ps-2.5">
			<span className="truncate">Series of {plural(count, "value")}</span>
			<Button
				id={id}
				type="button"
				variant="ghost"
				size="icon-xs"
				aria-label={`Remove series for ${field.display_name}`}
				onClick={onRemove}
			>
				<XIcon />
			</Button>
		</div>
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
	series,
}: {
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	shared: SheetCell;
	perName: readonly NameCell[] | undefined;
	helpers: readonly FieldHelper[];
	helperContext: FieldHelperContext;
	onSeparate: ((separate: boolean) => void) | undefined;
	series?: SheetSeries;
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
			className="ms-auto h-auto p-0 text-xs"
			onClick={() => onSeparate(!separate)}
		>
			{separate ? "Single value" : "Separate values"}
		</Button>
	);
	const held = series?.count;
	const seriesOnly = field.series_support === "required";
	const menu = series !== undefined && held === undefined && (
		<AddSeriesMenu
			id={seriesOnly ? id : undefined}
			field={field}
			series={series}
		/>
	);
	const after = held === undefined && !seriesOnly ? toggle : undefined;
	const control =
		perName === undefined ? (
			<FieldControl error={shared.error} warning={shared.warning}>
				<CellControl
					id={id}
					scope={scope}
					field={field}
					targets={targets}
					cell={shared}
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
		);
	return (
		<SheetRow
			label={field.display_name}
			htmlFor={first === undefined ? id : cellId(first)}
			attribute={field.name}
			required={field.required === true}
			hint={hintOf(targets)}
			// A separate field marks only the names with a problem.
			invalid={!separate && shared.error !== undefined}
			help={
				field.description ? (
					<HelpPopover
						label={field.display_name}
						name={field.name}
						description={field.description}
					/>
				) : undefined
			}
			after={after}
		>
			{series !== undefined && held !== undefined ? (
				<HeldSeries
					id={id}
					field={field}
					count={held}
					onRemove={series.onRemove}
				/>
			) : menu ? (
				<div className="flex items-start gap-2">
					{!seriesOnly && <div className="min-w-0 flex-1">{control}</div>}
					{menu}
				</div>
			) : seriesOnly ? null : (
				control
			)}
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
	required,
	describedBy,
	className,
	onText,
	onWarning,
	onListedError,
	onOnlyName,
}: {
	id: string;
	label: string | undefined;
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	text: string;
	invalid: boolean | undefined;
	required: boolean;
	describedBy: string | undefined;
	className: string | undefined;
	onText: (text: string) => void;
	onWarning: (warning: string | undefined) => void;
	onListedError: (error: string | undefined) => void;
	onOnlyName: ((name: string) => void) | undefined;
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

	const loaded = useRef(false);
	useEffect(() => {
		if (listed === undefined || loaded.current) {
			return;
		}
		loaded.current = true;
		const [only, ...more] = listed;
		if (text === "" && only !== undefined && more.length === 0) {
			onOnlyName?.(only);
		}
	}, [listed, text, onOnlyName]);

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
				aria-required={required || undefined}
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
