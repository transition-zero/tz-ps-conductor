import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { FieldHelp } from "@/features/forms/field-help";
import { FloatingField } from "@/features/forms/floating-field";
import { hasFieldHelp } from "@/features/forms/utils";
import { Button } from "@/ui/button";
import { FieldError, FieldDescription as FieldNote } from "@/ui/field";

export function PanelRow({
	id,
	label,
	attribute,
	description,
	unit,
	plain = false,
	required = false,
	error,
	warning,
	hint,
	retry,
	action,
	group = false,
	nameFirst = false,
	children,
}: {
	id: string;
	label: string;
	attribute?: string;
	description?: string;
	unit?: string | null;
	// A label cannot point at a control that is not a form control.
	plain?: boolean;
	required?: boolean;
	error?: string;
	warning?: string;
	hint?: string;
	retry?: () => void;
	// Sits under the control, at the right.
	action?: ReactNode;
	// The children are several controls, so the label names their group, not an input.
	group?: boolean;
	// Labels the row by `attribute`, with `label` in the label's tooltip.
	nameFirst?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const keyed = attribute !== undefined && attribute !== label;
	return (
		<FloatingField
			label={keyed && nameFirst ? attribute : label}
			htmlFor={group ? undefined : id}
			labelId={`${id}-label`}
			labelTip={
				!keyed ? undefined : nameFirst ? (
					label
				) : (
					<span className="font-mono">{attribute}</span>
				)
			}
			plain={plain}
			required={required}
			invalid={error !== undefined}
			end={
				keyed || hasFieldHelp({ description, unit }) ? (
					<>
						{unit && (
							<span className="truncate text-foreground-faint text-xs">
								{unit}
							</span>
						)}
						<FieldHelp
							label={label}
							attribute={attribute}
							unit={unit}
							description={description}
						/>
					</>
				) : undefined
			}
			below={
				<>
					{action !== undefined && (
						<div className="-mt-1 flex justify-end">{action}</div>
					)}
					{hint !== undefined && error === undefined && (
						<FieldNote id={`${id}-hint`} className="text-xs">
							{hint}
						</FieldNote>
					)}
					{error !== undefined && (
						<FieldError id={`${id}-error`} className="text-xs">
							{error.split("\n").map((line, index, lines) => (
								<p
									key={`${line}#${lines.slice(0, index).filter((each) => each === line).length}`}
								>
									{line}
								</p>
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
						<FieldNote
							id={`${id}-warning`}
							className="text-warning-text text-xs"
						>
							{warning}
						</FieldNote>
					)}
				</>
			}
		>
			{group ? (
				<fieldset className="flex min-w-0 flex-col gap-1.5 rounded-lg border px-2 pt-4 pb-2">
					<legend className="sr-only">{label}</legend>
					{children}
				</fieldset>
			) : (
				children
			)}
		</FloatingField>
	);
}
