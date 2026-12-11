import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, useMatchRoute, useRouter } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { type ReactNode, useMemo } from "react";
import { fromGridSort, toGridSort } from "@/components/data-grid";
import { SearchBox } from "@/components/search-box";
import { NetworksTableSkeleton } from "@/features/networks/networks-table";
import { ReadFailed } from "@/features/networks/read-failed";
import { filterByName } from "@/features/networks/utils";
import { EmptyState } from "@/features/projects/empty-state";
import { WORKFLOWS_SORTS } from "@/features/workflows/constants";
import { useNewWorkflow } from "@/features/workflows/use-new-workflow";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { sortWorkflowRows, workflowRows } from "@/features/workflows/utils";
import { WorkflowsTable } from "@/features/workflows/workflows-table";
import { Button } from "@/ui/button";
import { BanIcon, SearchIcon, WorkflowIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/");

export function WorkflowsSection({ project }: { project: string }) {
	const { t } = useLingui();
	const { wsearch, wsort } = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const matchRoute = useMatchRoute();
	const router = useRouter();
	const openNew = useNewWorkflow((state) => state.open);
	const drafts = useWorkflowDrafts((state) => state.drafts);
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const workflows = useQuery(getListWorkflowsQueryOptions(project));
	const rows = useMemo(
		() => workflows.data && workflowRows(project, workflows.data.items, drafts),
		[project, workflows.data, drafts],
	);
	const shown = useMemo(
		() => rows && sortWorkflowRows(filterByName(rows, wsearch), wsort),
		[rows, wsearch, wsort],
	);
	const showing = () =>
		Boolean(
			matchRoute({
				to: "/projects/$project",
				params: { project },
				fuzzy: false,
				pending: router.state.status === "pending",
			}),
		);

	const unavailable = capabilities.data?.workflow_runs;
	const newButton = (
		<Button variant="outline" size="lg" onClick={() => openNew(project)}>
			{t`New workflow`}
		</Button>
	);

	let body: ReactNode;
	let actions: ReactNode = null;
	if (unavailable?.is_available === false) {
		body = (
			<EmptyState
				icon={<BanIcon />}
				title={t`Workflows are not available here`}
				description={unavailable.detail}
			/>
		);
	} else if (workflows.error && !workflows.data) {
		actions = newButton;
		body = (
			<div className="rounded-xl border border-dashed p-8">
				<ReadFailed
					title={t`Could not load the workflows`}
					error={workflows.error}
					onRetry={() => void workflows.refetch()}
					className="items-center text-center"
				/>
			</div>
		);
	} else if (!shown || !rows) {
		actions = newButton;
		body = <NetworksTableSkeleton rows={3} />;
	} else if (rows.length === 0) {
		body = (
			<EmptyState
				icon={<WorkflowIcon />}
				title={t`No workflows yet`}
				description={t`A workflow runs steps on a network in order: read it, change it, solve it, and keep what it finds.`}
			>
				{newButton}
			</EmptyState>
		);
	} else {
		actions = newButton;
		body = (
			<WorkflowsTable
				workflows={shown}
				sort={toGridSort(wsort)}
				onSortChange={(next) => {
					if (!showing()) return;
					void navigate({
						search: (prev) => ({
							...prev,
							wsort: fromGridSort(next, WORKFLOWS_SORTS),
						}),
					});
				}}
				noRows={
					<EmptyState
						icon={<SearchIcon />}
						title={t`No workflows found`}
						description={t`Try a different name.`}
					/>
				}
			/>
		);
	}

	return (
		<section className="mt-12 grid gap-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h2 className="text-2xl font-semibold">{t`Workflows`}</h2>
				{actions && (
					<div className="flex items-center gap-2.5">
						<SearchBox
							kind="workflows"
							search={wsearch}
							onSearch={(next) => {
								if (!showing()) return;
								void navigate({
									search: (prev) => ({ ...prev, wsearch: next }),
									replace: true,
								});
							}}
						/>
						{actions}
					</div>
				)}
			</div>
			{body}
		</section>
	);
}
