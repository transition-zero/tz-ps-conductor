import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { buildColumn } from "@/features/workflows/layout";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { WorkflowBlock } from "@/features/workflows/workflow-block";
import { WorkflowInputs } from "@/features/workflows/workflow-inputs";
import { ScrollArea } from "@/ui/scroll-area";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function WorkflowCanvas({ form }: { form: WorkflowForm }) {
	const { t } = useLingui();
	const navigate = routeApi.useNavigate();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const column = buildColumn(form, steps);
	const clear = () =>
		void navigate({
			search: (prev) => ({ ...prev, step: undefined }),
			replace: true,
		});
	return (
		<ScrollArea orientation="both" className="size-full canvas-dots">
			<div
				role="tree"
				aria-label={t`Workflow steps`}
				onClick={clear}
				onKeyDown={(event) => {
					if (event.key === "Escape") clear();
				}}
				className="flex min-h-full min-w-fit flex-col items-start p-6"
			>
				<WorkflowInputs variables={form.variables} />
				{column.length === 0 ? (
					<div className="flex items-center gap-4">
						<span aria-hidden className="ms-4 block h-10 w-0.5 bg-brand/40" />
						<span className="text-sm text-foreground-faint">{t`Add the first step.`}</span>
					</div>
				) : (
					<WorkflowBlock items={column} />
				)}
			</div>
		</ScrollArea>
	);
}
