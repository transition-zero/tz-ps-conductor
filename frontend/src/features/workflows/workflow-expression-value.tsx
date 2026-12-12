import { useLingui } from "@lingui/react/macro";
import {
	ExpressionEditor,
	type ExpressionNetwork,
} from "@/features/expressions/expression-editor";
import { ExpressionText } from "@/features/expressions/expression-text";
import {
	EMPTY_VALUE_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

/**
 * An expression chip that opens its editor, completing against `network`; with none,
 * a plain box with no completions. Each keystroke writes it.
 */
export function WorkflowExpressionValue({
	label,
	text,
	placeholder,
	network,
	onText,
}: {
	label: string;
	text: string;
	placeholder?: string;
	network: ExpressionNetwork | undefined;
	onText: (text: string) => void;
}) {
	const { t } = useLingui();
	return (
		<Popover>
			<PopoverTrigger
				aria-label={label}
				className={cn(
					VALUE_CHIP_CLASS,
					"font-mono",
					text === "" && EMPTY_VALUE_CHIP_CLASS,
				)}
			>
				{text === "" ? (
					(placeholder ?? t`no expression`)
				) : (
					<ExpressionText text={text} />
				)}
			</PopoverTrigger>
			<PopoverContent align="start" className="w-140 p-2">
				{network === undefined ? (
					<Input
						aria-label={label}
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
						onChange={onText}
					/>
				)}
			</PopoverContent>
		</Popover>
	);
}
