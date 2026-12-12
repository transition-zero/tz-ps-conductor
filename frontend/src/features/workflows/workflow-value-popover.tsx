import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

export type WorkflowValueReading<T> =
	| { ok: true; value: T | undefined }
	| { ok: false; problem: string };

/**
 * A chip that opens one text box. Enter, or a click outside, writes what it reads;
 * Escape drops it. A text it cannot read stays open with its problem.
 * `onDismiss` runs when it closes with nothing written.
 */
export function WorkflowValuePopover<T>({
	label,
	text,
	read,
	onCommit,
	isCode = false,
	inputMode,
	startsOpen = false,
	onDismiss,
	className,
	invalid = false,
	describedBy,
	children,
}: {
	label: string;
	text: string;
	read: (text: string) => WorkflowValueReading<T>;
	onCommit: (value: T | undefined) => void;
	isCode?: boolean;
	inputMode?: "decimal" | "numeric";
	startsOpen?: boolean;
	onDismiss?: () => void;
	className?: string;
	invalid?: boolean;
	describedBy?: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const problemId = useId();
	const [open, setOpen] = useState(startsOpen);
	const [draft, setDraft] = useState(text);
	const [problem, setProblem] = useState<string>();
	const commit = () => {
		const reading = read(draft);
		if (!reading.ok) {
			setProblem(reading.problem);
			return false;
		}
		if (draft !== text) onCommit(reading.value);
		return true;
	};
	return (
		<Popover
			open={open}
			onOpenChange={(next, details) => {
				if (next) {
					setDraft(text);
					setProblem(undefined);
				} else if (details.reason !== "escape-key" && draft !== text) {
					if (!commit()) return;
				} else onDismiss?.();
				setOpen(next);
			}}
		>
			<PopoverTrigger
				aria-label={label}
				aria-invalid={invalid || undefined}
				aria-describedby={describedBy}
				className={className}
			>
				{children}
			</PopoverTrigger>
			<PopoverContent align="start" className="w-64 gap-1.5 p-2">
				<Input
					aria-label={label}
					aria-invalid={problem !== undefined || invalid || undefined}
					aria-describedby={
						[problem === undefined ? undefined : problemId, describedBy]
							.filter(Boolean)
							.join(" ") || undefined
					}
					value={draft}
					inputMode={inputMode}
					spellCheck={false}
					placeholder={t`No value`}
					className={cn(isCode && "font-mono text-sm")}
					onChange={(event) => {
						setDraft(event.target.value);
						setProblem(undefined);
					}}
					onKeyDown={(event) => {
						if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
						event.preventDefault();
						if (commit()) setOpen(false);
					}}
				/>
				{problem !== undefined && (
					<p id={problemId} className="px-0.5 text-xs text-destructive">
						{problem}
					</p>
				)}
			</PopoverContent>
		</Popover>
	);
}
