import { useLingui } from "@lingui/react/macro";
import type { SolveOption } from "@tz-ps-composer/sdk/generated/model";
import { FloatingField } from "@/features/runs/floating-field";
import { HelpTooltip } from "@/features/runs/help-tooltip";
import { OptionControl } from "@/features/runs/option-control";
import { OptionRows } from "@/features/runs/option-rows";
import { useOptionLabel } from "@/features/runs/use-option-label";
import { type ChoiceValue, controlOf } from "@/features/runs/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Field,
	FieldContent,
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
	help,
	disabled,
	top = false,
	onValueChange,
	onBlur,
}: {
	id: string;
	option: SolveOption;
	value: ChoiceValue;
	errors: ({ message?: string } | undefined)[];
	help: string | undefined;
	disabled: boolean;
	top?: boolean;
	onValueChange: (value: ChoiceValue) => void;
	onBlur: () => void;
}) {
	const { t, i18n } = useLingui();
	const label = useOptionLabel()(option.name);
	const isInvalid = errors.length > 0;
	const errorId = `${id}-error`;
	const error = isInvalid && <FieldError id={errorId} errors={errors} />;
	const control = (
		<OptionControl
			id={id}
			option={option}
			value={value}
			onValueChange={onValueChange}
			onBlur={onBlur}
			disabled={disabled}
			aria-invalid={isInvalid}
			aria-describedby={isInvalid ? errorId : undefined}
			className={
				top ? "w-full rounded-lg px-3 data-[size=default]:h-11.5" : "w-30"
			}
		/>
	);
	if (top) {
		return (
			<FloatingField
				id={id}
				label={label}
				help={help}
				invalid={isInvalid}
				disabled={disabled}
				error={error}
			>
				{control}
			</FloatingField>
		);
	}
	if (controlOf(option) !== "rows") {
		return (
			<Field
				orientation="horizontal"
				data-invalid={isInvalid}
				data-disabled={disabled}
				className="has-[>[data-slot=field-content]]:items-center"
			>
				<FieldContent>
					<div className="flex items-center gap-1.5">
						<FieldLabel htmlFor={id}>{label}</FieldLabel>
						<HelpTooltip label={label} help={help} />
					</div>
					{error}
				</FieldContent>
				{control}
			</Field>
		);
	}
	const rows = Array.isArray(value) ? value : [];
	return (
		<FieldSet
			aria-labelledby={`${id}-label`}
			aria-describedby={isInvalid ? errorId : undefined}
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
					<HelpTooltip label={label} help={help} />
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
		</FieldSet>
	);
}
