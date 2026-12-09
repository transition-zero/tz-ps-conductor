import { useLingui } from "@lingui/react/macro";
import type { SolveOption } from "@tz-ps-conductor/sdk/generated/model";
import { BOXED } from "@/features/component-panel/constants";
import { PanelRow } from "@/features/component-panel/panel-row";
import { FieldHelp } from "@/features/forms/field-help";
import { OptionControl } from "@/features/runs/option-control";
import { OptionRows } from "@/features/runs/option-rows";
import { type ChoiceValue, controlOf } from "@/features/runs/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldSet,
} from "@/ui/field";
import { PlusIcon } from "@/ui/icons";

export function SolveOptionField({
	id,
	option,
	value,
	errors,
	blocked,
	disabled,
	top = false,
	tick = false,
	onValueChange,
	onBlur,
}: {
	id: string;
	option: SolveOption;
	value: ChoiceValue;
	errors: ({ message?: string } | undefined)[];
	// Why the option does not apply, shown under its control.
	blocked: string | undefined;
	disabled: boolean;
	top?: boolean;
	tick?: boolean;
	onValueChange: (value: ChoiceValue) => void;
	onBlur: () => void;
}) {
	const { t, i18n } = useLingui();
	const label = option.label ?? option.name;
	const isInvalid = errors.length > 0;
	const errorId = `${id}-error`;
	const noteId = `${id}-note`;
	const error = isInvalid && <FieldError id={errorId} errors={errors} />;
	const note = blocked !== undefined && (
		<FieldDescription id={noteId} className="text-xs">
			{blocked}
		</FieldDescription>
	);
	const help = (
		<FieldHelp
			label={label}
			attribute={option.name}
			description={option.description}
		/>
	);
	const describedBy = isInvalid
		? errorId
		: blocked === undefined
			? undefined
			: noteId;
	if (tick) {
		return (
			<div className="flex flex-col gap-1">
				<Field
					orientation="horizontal"
					data-invalid={isInvalid}
					data-disabled={disabled}
					className="flex-wrap items-center gap-x-2 gap-y-0.5"
				>
					<Checkbox
						id={id}
						aria-labelledby={`${id}-label`}
						checked={value === true}
						onCheckedChange={(checked) => onValueChange(checked)}
						onBlur={onBlur}
						disabled={disabled}
						aria-invalid={isInvalid}
						aria-describedby={describedBy}
					/>
					<FieldLabel id={`${id}-label`} htmlFor={id} className="font-normal">
						{label}
					</FieldLabel>
					<span className="ms-auto flex min-w-0 items-center gap-1">
						<span className="break-all font-mono text-foreground-faint text-xs">
							{option.name}
						</span>
						{help}
					</span>
				</Field>
				{error}
				{note}
			</div>
		);
	}
	const control = (
		<OptionControl
			id={id}
			option={option}
			value={value}
			onValueChange={onValueChange}
			onBlur={onBlur}
			disabled={disabled}
			aria-invalid={isInvalid}
			aria-describedby={describedBy}
			className="w-30"
		/>
	);
	if (top) {
		return (
			<PanelRow
				id={id}
				label={label}
				attribute={option.name}
				description={option.description}
				disabled={disabled}
				error={
					isInvalid
						? errors.map((each) => each?.message ?? "").join("\n")
						: undefined
				}
				hint={blocked}
			>
				<OptionControl
					id={id}
					option={option}
					value={value}
					onValueChange={onValueChange}
					onBlur={onBlur}
					disabled={disabled}
					aria-label={label}
					aria-invalid={isInvalid}
					aria-describedby={
						isInvalid
							? `${id}-error`
							: blocked === undefined
								? undefined
								: `${id}-hint`
					}
					className={cn(BOXED, "w-full px-3 data-[size=default]:h-11.5")}
				/>
			</PanelRow>
		);
	}
	if (controlOf(option) !== "rows") {
		return (
			<div className="flex flex-col gap-1">
				<Field
					orientation="horizontal"
					data-invalid={isInvalid}
					data-disabled={disabled}
					className="has-[>[data-slot=field-content]]:items-center"
				>
					<FieldContent>
						<div className="flex items-center gap-1.5">
							<FieldLabel htmlFor={id}>{label}</FieldLabel>
							{help}
						</div>
						{error}
					</FieldContent>
					{control}
				</Field>
				{note}
			</div>
		);
	}
	const rows = Array.isArray(value) ? value : [];
	return (
		<FieldSet
			aria-labelledby={`${id}-label`}
			aria-describedby={describedBy}
			className="gap-1.5"
		>
			<div className="flex items-center justify-between gap-3">
				<div
					className={cn(
						"flex items-center gap-1.5 text-sm font-medium",
						disabled && "opacity-50",
					)}
				>
					<span id={`${id}-label`}>{label}</span>
					{rows.length > 0 && (
						<span className="inline-flex h-5.5 items-center rounded-full border border-border bg-card px-2 text-xs tabular-nums">
							{i18n.number(rows.length)}
						</span>
					)}
					{help}
				</div>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={disabled}
					className="-me-2 text-brand hover:text-brand"
					onClick={() =>
						onValueChange([
							...rows,
							{ id: crypto.randomUUID(), key: "", value: "" },
						])
					}
				>
					<PlusIcon />
					{t`Add option`}
				</Button>
			</div>
			{rows.length > 0 && (
				<OptionRows
					keys={option.allowed_keys ?? []}
					value={rows}
					onValueChange={onValueChange}
					disabled={disabled}
					errorId={isInvalid ? errorId : undefined}
				/>
			)}
			{error}
			{note}
		</FieldSet>
	);
}
