import { useLingui } from "@lingui/react/macro";
import { splitPath } from "@/features/workflows/run-keys";
import { staleOf } from "@/features/workflows/stale";
import { useWorkflowOutputShown } from "@/features/workflows/use-workflow-output-shown";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowStepPreview } from "@/features/workflows/use-workflow-step-preview";
import { WorkflowOutputTablesMenu } from "@/features/workflows/workflow-output-tables-menu";
import { WorkflowOutputValue } from "@/features/workflows/workflow-output-value";
import { cn } from "@/lib/utils";

/** The card under the use `path` of a step or a call, with its output in the shown pass. */
export function WorkflowStepOutput({ path }: { path: string }) {
	const { t } = useLingui();
	const { id } = splitPath(path);
	const preview = useWorkflowStepPreview(path);
	const isShown = useWorkflowOutputShown(path);
	const staleFrom = staleOf(useWorkflowRunContext().stale, path);
	const data = preview?.query.data;
	if (preview === undefined || data === undefined || !isShown) return null;
	const hasValue = data.value !== null && data.value !== undefined;
	return (
		<div className="flex">
			<span aria-hidden className="ms-4 block w-0.5 shrink-0 bg-brand/40" />
			<section
				aria-label={t`Output of ${id}`}
				data-slot="workflow-step-output"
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
						<WorkflowOutputTablesMenu id={path} preview={data} />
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
