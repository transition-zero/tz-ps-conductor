import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { formatValue, readReference } from "@/features/workflows/values";
import { cn } from "@/lib/utils";

export type WorkflowValueTone = "plain" | "code" | "condition";

/**
 * One value of a sentence, read only. An unset value shows its default faintly, or
 * nothing; an explicit null is a value. `isGone` marks a value that reads a deleted step
 * or a removed input.
 */
export function WorkflowValueChip({
	value,
	fallback,
	tone = "plain",
	isGone = false,
	className,
}: {
	value: WorkflowValue | undefined;
	fallback?: WorkflowValue;
	tone?: WorkflowValueTone;
	isGone?: boolean;
	className?: string;
}) {
	const { t } = useLingui();
	if (value === undefined) {
		const shown = formatValue(fallback);
		if (shown === "") return null;
		return (
			<span className="inline-flex h-5.5 items-center px-0.5 text-xs text-foreground-faint">
				{shown}
			</span>
		);
	}
	const isReference = readReference(value) !== undefined;
	return (
		<span
			className={cn(
				"inline-flex min-h-5.5 max-w-full items-center rounded-md border border-border-strong bg-card px-1.5 text-xs wrap-anywhere",
				(tone === "code" || isReference) && "font-mono",
				isReference && tone !== "condition" && "text-brand",
				tone === "condition" && "border-success/45 font-mono text-success",
				isGone && "gap-1 border-dashed border-destructive text-destructive",
				className,
			)}
		>
			{formatValue(value, tone === "code" && typeof value !== "string")}
			{isGone && <span className="font-sans">{t`· needs a source`}</span>}
		</span>
	);
}
