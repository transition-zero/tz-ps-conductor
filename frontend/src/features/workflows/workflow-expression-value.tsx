import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import {
	ExpressionEditor,
	type ExpressionNetwork,
} from "@/features/expressions/expression-editor";
import { ExpressionText } from "@/features/expressions/expression-text";
import {
	EMPTY_VALUE_CHIP_CLASS,
	PROBLEM_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import {
	problemSpan,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

const codePoints = (text: string) => Array.from(text).length;

/**
 * An expression chip that opens its editor, completing against `network`; with none,
 * a plain box with no completions. Each keystroke writes it. A `problem` underlines the
 * span it points at, or marks the whole chip when it points at none.
 */
export function WorkflowExpressionValue({
	label,
	text,
	placeholder,
	network,
	problem,
	describedBy,
	onText,
}: {
	label: string;
	text: string;
	placeholder?: string;
	network: ExpressionNetwork | undefined;
	problem?: WorkflowProblem;
	describedBy?: string;
	onText: (text: string) => void;
}) {
	const { t } = useLingui();
	const span = useMemo(
		() =>
			problem === undefined || text === ""
				? undefined
				: problemSpan(problem, text),
		[problem, text],
	);
	const underlines = useMemo(
		() => (span === undefined ? [] : [{ ...span, severity: "error" as const }]),
		[span],
	);
	const check = useMemo(
		() =>
			problem === undefined
				? undefined
				: {
						problems: [
							{
								severity: "error" as const,
								message: problem.message,
								position:
									span === undefined
										? null
										: codePoints(text.slice(0, span.start)),
								end:
									span === undefined
										? null
										: codePoints(text.slice(0, span.end)),
							},
						],
					},
		[problem, span, text],
	);
	return (
		<Popover>
			<PopoverTrigger
				aria-label={label}
				aria-invalid={problem !== undefined || undefined}
				aria-describedby={describedBy}
				className={cn(
					VALUE_CHIP_CLASS,
					"font-mono",
					text === "" && EMPTY_VALUE_CHIP_CLASS,
					problem !== undefined && span === undefined && PROBLEM_CHIP_CLASS,
				)}
			>
				{text === "" ? (
					(placeholder ?? t`no expression`)
				) : (
					// One box, so the chip's gap does not part the underlined span from its neighbours.
					<span>
						<ExpressionText text={text} underlines={underlines} />
					</span>
				)}
			</PopoverTrigger>
			<PopoverContent align="start" className="w-140 p-2">
				{network === undefined ? (
					<Input
						aria-label={label}
						aria-invalid={problem !== undefined || undefined}
						aria-describedby={describedBy}
						value={text}
						spellCheck={false}
						className="font-mono text-sm"
						onChange={(event) => onText(event.target.value)}
					/>
				) : (
					<ExpressionEditor
						network={network}
						mode="derived"
						label={label}
						value={text}
						check={check}
						onChange={onText}
					/>
				)}
			</PopoverContent>
		</Popover>
	);
}
