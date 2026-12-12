import { useLingui } from "@lingui/react/macro";
import { SMALL_VALUE_CHARS } from "@/features/workflows/constants";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowStepPreview } from "@/features/workflows/use-workflow-step-preview";
import { WorkflowOutputTablesMenu } from "@/features/workflows/workflow-output-tables-menu";
import { WorkflowOutputValue } from "@/features/workflows/workflow-output-value";
import { cn } from "@/lib/utils";

/**
 * The card under a step with its output in the shown pass: shown when its value is
 * small, or when the step's Output action opened it.
 */
export function WorkflowStepOutput({ id }: { id: string }) {
	const { t } = useLingui();
	const preview = useWorkflowStepPreview(id);
	const isOpen = useWorkflowPasses((state) => state.openOutputs[id] === true);
	const staleFrom = useWorkflowRunContext().stale.get(id);
	const data = preview?.query.data;
	if (preview === undefined || data === undefined) return null;
	const hasValue = data.value !== null && data.value !== undefined;
	const isSmall =
		hasValue && JSON.stringify(data.value).length <= SMALL_VALUE_CHARS;
	if (!isSmall && !isOpen) return null;
	return (
		<div className="flex">
			<span aria-hidden className="ms-4 block w-0.5 shrink-0 bg-brand/40" />
			<section
				aria-label={t`Output of ${id}`}
				className={cn(
					"my-1.5 ms-7 w-fit max-w-2xl min-w-80 overflow-hidden rounded-xl border bg-card shadow-xs",
					staleFrom !== undefined && "opacity-75",
				)}
			>
				<div className="flex min-h-9 items-center gap-2 border-b ps-3.5 pe-1.5">
					<span className="font-mono text-xs text-foreground-secondary">
						{preview.key}
					</span>
					{staleFrom !== undefined && (
						<span className="text-xs text-warning-text">
							{t`before your edit to ${staleFrom}`}
						</span>
					)}
					<span className="grow" />
					{data.tables.length > 0 && (
						<WorkflowOutputTablesMenu id={id} preview={data} />
					)}
				</div>
				{hasValue && (
					<WorkflowOutputValue
						value={data.value}
						isCut={data.is_cut}
						className="px-3.5 py-2.5"
					/>
				)}
			</section>
		</div>
	);
}
