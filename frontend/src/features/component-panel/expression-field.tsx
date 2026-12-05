import { useEffect, useRef } from "react";
import type { ConstraintCheckSource } from "@/features/constraints/use-constraint-check-context";
import type { DraftRow } from "@/features/drafts/draft";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { useConstraintCheck } from "@/features/expressions/use-constraint-check";
import { FieldError } from "@/ui/field";

/**
 * A form's expression, checked as it is typed. `onBlocked` hears, under `blockKey`,
 * whether the text may not be applied: an error, a check that failed or has not
 * answered; never a warning, nor a blank, which the form's own required check refuses.
 * It hears false once the field goes.
 */
export function ExpressionField({
	id,
	source,
	label,
	required,
	value,
	row,
	error,
	autoFocus = false,
	onAutoFocused,
	onChange,
	onBlur,
	blockKey,
	onBlocked,
}: {
	id: string;
	source: ConstraintCheckSource;
	label: string;
	required: boolean;
	value: string;
	// The row the expression is of, which places it in the checked list; none for a new one.
	row: DraftRow | undefined;
	error: string | undefined;
	autoFocus?: boolean;
	onAutoFocused?: () => void;
	onChange: (value: string) => void;
	onBlur?: () => void;
	blockKey: string;
	// Stable, as the field reports through it from an effect.
	onBlocked: (key: string, blocked: boolean) => void;
}) {
	const box = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		if (!autoFocus) return;
		box.current?.focus();
		onAutoFocused?.();
	}, [autoFocus, onAutoFocused]);
	const check = useConstraintCheck({
		network: source.network,
		constraints: source.constraints,
		at: source.at(row),
		expression: value,
		draft: source.draft,
	});
	const blocked =
		value.trim() !== "" &&
		(check.problems === undefined ||
			// The browser's own findings can stand beside a failed server check, which
			// leaves the text unchecked all the same.
			check.failure !== undefined ||
			check.problems.some((problem) => problem.severity === "error"));
	useEffect(() => onBlocked(blockKey, blocked), [blockKey, blocked, onBlocked]);
	useEffect(() => () => onBlocked(blockKey, false), [blockKey, onBlocked]);
	return (
		<div className="flex flex-col gap-1">
			<ExpressionEditor
				ref={box}
				network={source.network}
				mode="constraint"
				label={label}
				required={required}
				value={value}
				onChange={onChange}
				onBlur={onBlur}
				check={check}
				preview={source.preview}
				invalid={error !== undefined}
				describedBy={error === undefined ? undefined : `${id}-error`}
			/>
			{error !== undefined && (
				<FieldError id={`${id}-error`} className="text-xs">
					{error}
				</FieldError>
			)}
		</div>
	);
}
