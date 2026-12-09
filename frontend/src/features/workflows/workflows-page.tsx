import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { type ReactNode, useState } from "react";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { NewWorkflowDialog } from "@/features/workflows/new-workflow-dialog";
import { projectRunsQueryOptions } from "@/features/workflows/runs";
import { StatusDot } from "@/features/workflows/status-dot";
import { useStatusWords } from "@/features/workflows/use-status-words";
import { useWorkflowDraft } from "@/features/workflows/use-workflow-draft";
import { WorkflowMenu } from "@/features/workflows/workflow-menu";
import { problemOf } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { PlusIcon, WorkflowIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/");

export const storedWorkflowsQueryOptions = (project: string) =>
	getListWorkflowsQueryOptions(project);

/** The workflows a project stores, with each one's last run, and drafts never saved. */
export function WorkflowsPage() {
	const { t } = useLingui();
	const { project } = routeApi.useParams();
	const [creating, setCreating] = useState(false);
	const stored = useQuery(storedWorkflowsQueryOptions(project));
	const runs = useQuery(projectRunsQueryOptions(project)).data?.items;
	const drafts = useWorkflowDraft((state) => state.drafts);
	const relative = useRelativeTime();
	const words = useStatusWords();
	// A listed workflow with no version is one a run names and nothing stores.
	const saved =
		stored.data?.items.filter((item) => item.version !== null) ?? [];
	const names = saved.map((item) => item.name);
	const unsaved = Object.entries(drafts)
		.filter(
			([key, draft]) =>
				key.startsWith(`${project}/`) && draft.baseVersionId === undefined,
		)
		.map(([, draft]) => draft.form.name)
		.filter((name) => !names.includes(name));
	const edited = new Set(
		Object.entries(drafts)
			.filter(
				([key, draft]) => key.startsWith(`${project}/`) && draft.edits > 0,
			)
			.map(([, draft]) => draft.form.name),
	);
	return (
		<div>
			<PageHeader>
				<PageHeaderTitle>{t`Workflows`}</PageHeaderTitle>
				<PageHeaderActions>
					<Button size="lg" onClick={() => setCreating(true)}>
						<PlusIcon />
						{t`New workflow`}
					</Button>
				</PageHeaderActions>
			</PageHeader>
			<div className="mx-auto grid max-w-310 gap-3 px-4 pb-16">
				{stored.error !== null && (
					<p className="text-sm text-destructive">
						{problemOf(stored.error)?.detail ??
							t`Could not load the workflows. Try again.`}
					</p>
				)}
				{stored.isPending &&
					[1, 2, 3].map((row) => (
						<Skeleton key={row} className="h-20 w-full rounded-xl" />
					))}
				{stored.data !== undefined &&
					saved.length === 0 &&
					unsaved.length === 0 && (
						<div className="grid justify-items-start gap-3 rounded-2xl border border-dashed border-border-strong bg-card p-8">
							<span className="grid size-10 place-items-center rounded-full bg-brand-soft text-brand">
								<WorkflowIcon className="size-5" />
							</span>
							<b className="text-base">{t`No workflows yet`}</b>
							<p className="max-w-prose text-sm text-foreground-secondary">
								{t`A workflow runs steps on a network in order: load it, change it, solve it, loop until it is feasible, and save what it finds.`}
							</p>
							<Button onClick={() => setCreating(true)}>
								<PlusIcon />
								{t`New workflow`}
							</Button>
						</div>
					)}
				{unsaved.map((name) => (
					<WorkflowRow key={`draft:${name}`} project={project} name={name}>
						<Badge className="bg-brand-soft text-brand">{t`New · not saved`}</Badge>
					</WorkflowRow>
				))}
				{saved.map((item) => {
					const version = item.version;
					if (version === null) return null;
					const last = runs?.find((run) => run.name === item.name);
					return (
						<WorkflowRow
							key={item.name}
							project={project}
							name={item.name}
							title={version.title}
							description={version.description}
							menu={
								<WorkflowMenu
									project={project}
									name={item.name}
									currentVersionId={version.version_id}
									taken={[...names, ...unsaved]}
								/>
							}
						>
							{edited.has(item.name) && (
								<Badge className="bg-brand-soft text-brand">{t`Draft`}</Badge>
							)}
							<Badge variant="secondary">{`v${version.version_number}`}</Badge>
							<span className="text-xs text-foreground-faint">
								{t`Saved ${relative(version.created_at)}`}
							</span>
							{last !== undefined && (
								<span className="inline-flex items-center gap-1.5 text-xs text-foreground-secondary">
									<StatusDot status={last.status} />
									{t`Last run ${words(last.status)} · ${relative(last.submitted_at)}`}
								</span>
							)}
						</WorkflowRow>
					);
				})}
			</div>
			<NewWorkflowDialog
				project={project}
				taken={[...names, ...unsaved]}
				open={creating}
				onOpenChange={setCreating}
			/>
		</div>
	);
}

function WorkflowRow({
	project,
	name,
	title,
	description,
	children,
	menu,
}: {
	project: string;
	name: string;
	title?: string;
	description?: string;
	children: ReactNode;
	menu?: ReactNode;
}) {
	return (
		<div className="group flex items-center gap-2 rounded-xl border bg-card pe-2 shadow-xs transition-shadow duration-150 hover:border-border-strong hover:shadow-sm">
			<Link
				to="/projects/$project/workflows/$workflow"
				params={{ project, workflow: name }}
				className="flex min-w-0 flex-1 items-center gap-4 rounded-xl px-4 py-3.5 outline-none focus-visible:ring-3 focus-visible:ring-brand-soft"
			>
				<span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-foreground-secondary group-hover:bg-brand-soft group-hover:text-brand">
					<WorkflowIcon className="size-4.5" />
				</span>
				<span className="grid min-w-0 flex-1 gap-0.5">
					<span className="flex items-baseline gap-2">
						<span className="font-mono text-sm font-semibold">{name}</span>
						{title !== undefined && title !== name && (
							<span className="truncate text-sm text-foreground-secondary">
								{title}
							</span>
						)}
					</span>
					{description !== undefined && description !== "" && (
						<span className="truncate text-xs text-foreground-faint">
							{description}
						</span>
					)}
				</span>
				<span className="flex shrink-0 items-center gap-2.5">{children}</span>
			</Link>
			{menu}
		</div>
	);
}
