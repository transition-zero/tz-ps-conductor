import { useLingui } from "@lingui/react/macro";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import { StatusDot } from "@/features/workflows/status-dot";
import { readPassNumber } from "@/features/workflows/statuses";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useStatusWords } from "@/features/workflows/use-status-words";
import { formatValue } from "@/features/workflows/values";
import { cn } from "@/lib/utils";

const TONES: Partial<Record<WorkflowRunPass["status"], string>> = {
	succeeded: "border-success text-success",
	infeasible: "border-warning text-warning",
	not_converged: "border-warning text-warning",
	failed: "border-destructive text-destructive",
	running: "border-brand text-brand motion-safe:animate-pulse",
	reused: "border-success border-dashed text-success",
};

/** A loop's passes as dots; picking one shows that pass in every node inside. */
export function PassScrubber({
	loopKey,
	passes,
	shown,
	limit,
	isForEach,
}: {
	loopKey: string;
	passes: WorkflowRunPass[];
	shown: number;
	limit: number | undefined;
	isForEach: boolean;
}) {
	const { t } = useLingui();
	const words = useStatusWords();
	const newest = passes.at(-1);
	const pick = (pass: number) =>
		useEditorStore.setState((state) => {
			const next = { ...state.passes };
			// Picking the newest pass goes back to following the newest.
			if (newest !== undefined && pass === readPassNumber(newest))
				delete next[loopKey];
			else next[loopKey] = pass;
			return { passes: next };
		});
	if (passes.length === 0) return null;
	// The passes left to the limit show only while it runs: after, they crowd the header.
	const rest =
		newest?.status === "running"
			? Math.max(0, Math.min(12, (limit ?? 0) - passes.length))
			: 0;
	if (isForEach)
		return (
			<fieldset
				aria-label={t`Pass shown`}
				className="inline-flex shrink-0 overflow-hidden rounded-md border border-border-strong bg-card"
			>
				{passes.map((pass) => {
					const number = readPassNumber(pass);
					return (
						<button
							key={number}
							type="button"
							aria-pressed={number === shown}
							title={t`Pass ${number}: ${words(pass.status)}`}
							onClick={() => pick(number)}
							className={cn(
								"inline-flex items-center gap-1.5 border-e px-2 py-0.5 text-xs tabular-nums last:border-e-0 hover:bg-accent",
								number === shown &&
									"bg-brand-soft font-semibold text-brand hover:bg-brand-soft",
							)}
						>
							<StatusDot status={pass.status} />
							{pass.item === null ? number : formatValue(pass.item)}
						</button>
					);
				})}
			</fieldset>
		);
	return (
		<div className="flex shrink-0 items-center gap-1.5">
			<span className="text-xs text-foreground-faint">{t`Pass`}</span>
			<fieldset
				aria-label={t`Pass shown`}
				className="inline-flex items-center gap-1"
			>
				{passes.map((pass) => {
					const number = readPassNumber(pass);
					const isShown = number === shown;
					return (
						<button
							key={number}
							type="button"
							aria-pressed={isShown}
							title={t`Pass ${number}: ${pass.detail ?? words(pass.status)}`}
							onClick={() => pick(number)}
							className={cn(
								"grid size-5 place-items-center rounded-full border border-border-strong bg-card text-xs tabular-nums outline-none transition duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 animate-in zoom-in-50 motion-reduce:animate-none motion-reduce:transition-none",
								TONES[pass.status],
								isShown &&
									"border-brand bg-brand font-bold text-brand-foreground motion-safe:animate-none",
							)}
						>
							{number}
						</button>
					);
				})}
				{Array.from(
					{ length: rest },
					(_, index) => passes.length + index + 1,
				).map((number) => (
					<span
						key={number}
						aria-hidden
						className="size-5 rounded-full border border-dashed border-border-strong"
					/>
				))}
			</fieldset>
		</div>
	);
}
