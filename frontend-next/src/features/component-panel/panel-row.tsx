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
	required = false,
	error,
	warning,
	hint,
	retry,
	action,
	children,
}: {
	id: string;
	label: string;
	attribute?: string;
	required?: boolean;
	error?: string;
	warning?: string;
	hint?: string;
	retry?: () => void;
	// Sits at the right of the label.
	action?: ReactNode;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const heading = (
		<FieldLabel
			id={`${id}-label`}
			htmlFor={id}
			className="items-baseline gap-1.5"
		>
			<span className="font-medium text-foreground">{label}</span>
			{required && (
				<AsteriskIcon aria-hidden className="-ms-1 size-3 text-destructive" />
			)}
			{attribute !== undefined && attribute !== label && (
				<span className="font-normal text-foreground-faint text-xs">
					{attribute}
				</span>
			)}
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
			{children}
			{hint !== undefined && error === undefined && (
				<FieldNote id={`${id}-hint`} className="text-xs">
					{hint}
				</FieldNote>
			)}
			{error !== undefined && (
				<FieldError id={`${id}-error`} className="text-xs">
					{error.split("\n").map((line) => (
						<p key={line}>{line}</p>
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
