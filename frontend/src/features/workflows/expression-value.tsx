import { useLingui } from "@lingui/react/macro";
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import { useEffect, useRef, useState } from "react";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { readRefusalSpan } from "@/features/workflows/refusals";
import { useEditor } from "@/features/workflows/use-editor";
import { Maximize2Icon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

/** An expression on the node, one line that grows, with a larger editor beside it. */
export function ExpressionValue({
	text,
	mode,
	label,
	refusal,
	onText,
}: {
	text: string;
	mode: ExpressionMode;
	label: string;
	// The server's refusal of this value, whose position, where it gives one, is marked.
	refusal: string | undefined;
	onText: (text: string) => void;
}) {
	const { t } = useLingui();
	const { form } = useEditor();
	const framework = form.variables.find(
		(variable) => variable.type === "NetworkRef" && variable.framework,
	)?.framework;
	const [open, setOpen] = useState(false);
	const large = useRef<HTMLTextAreaElement>(null);
	const span =
		refusal === undefined ? undefined : readRefusalSpan(refusal, text);
	const underlines =
		span === undefined ? [] : [{ ...span, severity: "error" as const }];
	useEffect(() => {
		if (open) requestAnimationFrame(() => large.current?.focus());
	}, [open]);
	return (
		<span className="group/value inline-flex items-center">
			<ExpressionEditor
				framework={framework}
				mode={mode}
				value={text}
				onChange={onText}
				label={label}
				underlines={underlines}
				invalid={refusal !== undefined}
				variant="inline"
				onExpand={() => setOpen(true)}
			/>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger
					aria-label={t`Open ${label} in a larger editor`}
					title={t`Larger editor (Alt+Enter)`}
					className="ms-0.5 grid size-4 place-items-center rounded-sm text-foreground-faint opacity-0 transition-opacity group-focus-within/value:opacity-100 group-hover/value:opacity-100 hover:text-foreground focus-visible:opacity-100"
				>
					<Maximize2Icon className="size-3" />
				</PopoverTrigger>
				<PopoverContent align="start" className="w-140 gap-2 p-3">
					<span className="text-xs text-foreground-faint">
						{mode === "constraint"
							? t`A constraint: two sides and a sense, such as <=`
							: t`A number worked out over the solved network`}
					</span>
					<ExpressionEditor
						ref={large}
						framework={framework}
						mode={mode}
						value={text}
						onChange={onText}
						label={label}
						underlines={underlines}
						invalid={refusal !== undefined}
						variant="block"
					/>
					{refusal !== undefined && (
						<span className="text-xs text-destructive">{refusal}</span>
					)}
				</PopoverContent>
			</Popover>
		</span>
	);
}
