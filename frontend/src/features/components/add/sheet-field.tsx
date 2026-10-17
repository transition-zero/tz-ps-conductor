import { CaretDownIcon } from "@phosphor-icons/react";
import { useQueries } from "@tanstack/react-query";
import { cn } from "cn";
import { type ReactNode, useId, useState } from "react";
import {
	FieldMessage,
	type FieldMessages,
	messageOf,
} from "#/features/forms/field-message";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { getListFrameworkStandardTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { Button } from "#/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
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

// A field's help shows while focus is inside the row and is otherwise left to screen
// readers, through the input's aria-describedby. It floats over the rows below and
// lets clicks through: in the flow, its collapse on blur would move the next row
// between mousedown and mouseup, and a click on a checkbox there would be lost.
function SheetRow({
	label,
	htmlFor,
	hint,
	help,
	invalid,
	message,
	children,
}: {
	label: string;
	htmlFor: string;
	hint?: string;
	help?: string;
	invalid: boolean;
	message: FieldMessages;
	children: (describedBy: string | undefined) => ReactNode;
}) {
	const [focused, setFocused] = useState(false);
	const helpId = useId();
	const messageId = useId();
	const helped = help !== undefined && help !== "";
	const shown = messageOf(message) !== null;
	const describedBy =
		[...(shown ? [messageId] : []), ...(helped ? [helpId] : [])].join(" ") ||
		undefined;
	return (
		<Field
			data-invalid={invalid}
			className="gap-1 @sm:grid @sm:grid-cols-[9rem_minmax(0,1fr)] @sm:items-start @sm:gap-x-3"
			onFocus={() => setFocused(true)}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) {
					setFocused(false);
				}
			}}
		>
			<div className="flex min-w-0 flex-col @sm:min-h-7 @sm:justify-center">
				<FieldLabel htmlFor={htmlFor} className="break-words leading-tight">
					{label}
				</FieldLabel>
				{hint !== undefined && (
					<span className="text-muted-foreground text-xs">{hint}</span>
				)}
			</div>
			<div className="relative flex min-w-0 flex-col gap-1">
				{children(describedBy)}
				<div id={messageId} className="empty:hidden">
					<FieldMessage {...message} compact />
				</div>
				{helped && (
					<p
						id={helpId}
						className={
							focused
								? "pointer-events-none absolute inset-x-0 top-full z-10 mt-1 rounded-md border bg-popover px-2 py-1 text-popover-foreground text-xs shadow-md"
								: "sr-only"
						}
					>
						{help}
					</p>
				)}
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

export function NameField({
	value,
	error,
	onChange,
}: {
	value: string;
	error: string | undefined;
	onChange: (value: string) => void;
}) {
	return (
		<SheetRow
			label="Name"
			htmlFor="add-component-name"
			hint="required"
			invalid={error !== undefined}
			message={{ error, value }}
		>
			{(describedBy) => (
				<Input
					id="add-component-name"
					value={value}
					onChange={(event) => onChange(event.target.value)}
					aria-invalid={error !== undefined}
					aria-describedby={describedBy}
					className="h-7"
				/>
			)}
		</SheetRow>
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

export function SheetField({
	scope,
	field,
	targets,
	text,
	error,
	warning,
	helpers,
	helperContext,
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
	helpers: readonly FieldHelper[];
	helperContext: FieldHelperContext;
	onText: (text: string) => void;
	onWarning: (warning: string | undefined) => void;
	onListedError: (error: string | undefined) => void;
}) {
	const id = `add-component-${field.name}`;
	const invalid = error !== undefined;
	return (
		<SheetRow
			label={field.display_name}
			htmlFor={id}
			hint={hintOf(field, targets)}
			help={field.description}
			invalid={invalid}
			message={{ error, warning }}
		>
			{(describedBy) =>
				targets.length > 0 ? (
					<ReferenceInput
						id={id}
						scope={scope}
						field={field}
						targets={targets}
						text={text}
						invalid={invalid}
						describedBy={describedBy}
						onText={onText}
						onWarning={onWarning}
						onListedError={onListedError}
					/>
				) : field.value_type === "bool" ? (
					<div className="flex min-h-7 items-center">
						<BoolToggle
							id={id}
							name={field.display_name}
							value={text === "" ? null : text === "true"}
							fallback={asBool(field.default)}
							resettable={field.required !== true}
							describedBy={describedBy}
							onChange={(value) => onText(value === null ? "" : String(value))}
						/>
					</div>
				) : (
					<InputGroup className="h-7">
						<InputGroupInput
							id={id}
							value={text}
							placeholder={defaultPlaceholder(field)}
							aria-invalid={invalid}
							aria-describedby={describedBy}
							className="h-full"
							onChange={(event) => onText(event.target.value)}
						/>
						{(field.unit !== null || helpers.length > 0) && (
							<InputGroupAddon align="inline-end">
								{field.unit !== null && (
									<InputGroupText>{field.unit}</InputGroupText>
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
	scope,
	field,
	targets,
	text,
	invalid,
	describedBy,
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
	describedBy: string | undefined;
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
				aria-invalid={invalid}
				aria-describedby={describedBy}
				render={
					<Button
						type="button"
						variant="outline"
						className={cn(
							"h-7 w-full justify-between font-normal",
							text === "" && "text-muted-foreground",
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
