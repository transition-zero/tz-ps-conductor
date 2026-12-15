import { Trans, useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import { shortId } from "@/features/runs/utils";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowVersionNumbers } from "@/features/workflows/use-workflow-version-numbers";
import type { WorkflowView } from "@/features/workflows/use-workflow-view";
import { WorkflowReadOnlyBanner } from "@/features/workflows/workflow-read-only-banner";
import { WorkflowRunStatusWords } from "@/features/workflows/workflow-run-status-words";
import { useRelativeTime } from "@/lib/relative-time";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function WorkflowRunBanner({
	view,
}: {
	view: Extract<WorkflowView, { kind: "run" }>;
}) {
	const { t, i18n } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const relative = useRelativeTime();
	const { shown } = useWorkflowRunContext();
	const numbers = useWorkflowVersionNumbers(project, workflow, true);
	// The shown run's status follows its polled nodes.
	const run = shown?.id === view.runId ? shown : view.run;
	if (run === undefined)
		return (
			<WorkflowReadOnlyBanner
				heading={
					view.isNotFound || view.isError ? t`Viewing a run` : t`Viewing run…`
				}
			/>
		);
	const id = shortId(run.id);
	const time = relative(run.started_at ?? run.submitted_at);
	const number =
		run.workflow_version_id === null
			? undefined
			: numbers?.get(run.workflow_version_id);
	const version = number === undefined ? undefined : i18n.number(number);
	return (
		<WorkflowReadOnlyBanner
			heading={
				<>
					{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
					<Trans>
						Viewing run <span className="font-mono">{id}</span>
					</Trans>
					{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
				</>
			}
			detail={
				<span className="inline-flex min-w-0 items-center gap-1">
					<span className="shrink-0">
						{run.started_at === null
							? t`Submitted ${time}`
							: t`Started ${time}`}
						{version !== undefined && t` · version ${version}`}
						{" · "}
					</span>
					<WorkflowRunStatusWords run={run} />
				</span>
			}
		/>
	);
}
