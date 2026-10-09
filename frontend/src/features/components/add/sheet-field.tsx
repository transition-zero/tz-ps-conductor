import { CaretDownIcon } from "@phosphor-icons/react";
import { useQueries } from "@tanstack/react-query";
import { cn } from "cn";
import { type ReactNode, useId, useState } from "react";
import { FieldMessage } from "#/features/forms/field-message";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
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

export function SheetSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	const heading = useId();
	return (
		<section aria-labelledby={heading} className="flex flex-col gap-3">
			<SectionLabel
				id={heading}
				render={(props) => <h3 {...props} />}
				className="font-medium"
			>
				{title}
			</SectionLabel>
			<FieldGroup className="gap-1">{children}</FieldGroup>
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
		<Field data-invalid={error !== undefined} className="gap-1.5">
			<FieldRow label="Name" htmlFor="add-component-name" hint="required" />
			<Input
				id="add-component-name"
				value={value}
				onChange={(event) => onChange(event.target.value)}
				aria-invalid={error !== undefined}
			/>
			<FieldMessage error={error} value={value} />
		</Field>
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
						placeholder={defaultPlaceholder(field)}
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
				<SelectValue placeholder={defaultPlaceholder(field) ?? "default"} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="true">true</SelectItem>
				<SelectItem value="false">false</SelectItem>
				<SelectItem value={DEFAULT_CHOICE}>
					{defaultPlaceholder(field) ?? "default"}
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
