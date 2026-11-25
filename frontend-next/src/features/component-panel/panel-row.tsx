import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { Button } from "@/ui/button";
import {
	Field,
	FieldError,
	FieldLabel,
	FieldDescription as FieldNote,
} from "@/ui/field";
import { AsteriskIcon } from "@/ui/icons";

export function PanelRow({
	id,
	label,
	attribute,
	plain = false,
	required = false,
	error,
	warning,
	hint,
	retry,
	action,
	group = false,
	children,
}: {
	id: string;
	label: string;
	attribute?: string;
	// A label cannot point at a control that is not a form control.
	plain?: boolean;
	required?: boolean;
	error?: string;
	warning?: string;
	hint?: string;
	retry?: () => void;
	// Sits at the right of the label.
	action?: ReactNode;
	// The children are several controls, so the label names their group, not an input.
	group?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const text = (
		<>
			<span className="font-medium text-foreground">{label}</span>
			{required && (
				<AsteriskIcon aria-hidden className="-ms-1 size-3 text-destructive" />
			)}
			{attribute !== undefined && attribute !== label && (
				<span className="font-normal text-foreground-faint text-xs">
					{attribute}
				</span>
			)}
		</>
	);
	const heading = plain ? (
		<span id={`${id}-label`} className="flex items-baseline gap-1.5 text-sm">
			{text}
		</span>
	) : (
		<FieldLabel
			id={`${id}-label`}
			htmlFor={group ? undefined : id}
			className="items-baseline gap-1.5"
		>
			{text}
		</FieldLabel>
	);
	return (
		<Field data-invalid={error !== undefined} className="gap-1.5">
			{action === undefined ? (
				heading
			) : (
				<div className="flex items-baseline justify-between gap-2">
					{heading}
					{action}
				</div>
			)}
			{group ? (
				<fieldset className="flex min-w-0 flex-col gap-1.5">
					<legend className="sr-only">{label}</legend>
					{children}
				</fieldset>
			) : (
				children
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
				<FieldNote id={`${id}-warning`} className="text-warning-text text-xs">
					{warning}
				</FieldNote>
			)}
		</Field>
	);
}
