import { useQuery } from "@tanstack/react-query";
import {
	Link,
	useLocation,
	useMatchRoute,
	useParams,
} from "@tanstack/react-router";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "@tz-ps-composer/sdk/generated/runs/runs";
import { getGetWorkflowRunQueryOptions } from "@tz-ps-composer/sdk/generated/workflow-runs/workflow-runs";
import { cn } from "cn";
import type { ReactElement, ReactNode } from "react";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { projectLabel } from "#/features/projects/reserved-project";
import { useRunTitle } from "#/features/runs/run-title";
import { workflowRunName } from "#/features/workflow-runs/workflow-run-status";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/ui/components/breadcrumb";
import { CrumbText, titleFromText } from "./crumb-picker";
import { NetworkPicker, TypePicker } from "./network-picker";
import { ProjectPicker } from "./project-picker";

export function ShellBreadcrumbs() {
	const { project, name, type, id, version } = useParams({
		strict: false,
	});
	const pathname = useLocation({ select: (l) => l.pathname });
	const matchRoute = useMatchRoute();
	const versions = matchRoute({
		to: "/projects/$project/networks/$name/versions",
		fuzzy: true,
	});
	const comparing = matchRoute({
		to: "/projects/$project/networks/$name/versions/compare",
	});
	const statistics = matchRoute({
		to: "/projects/$project/networks/$name/statistics",
	});
	const comparingRuns = matchRoute({ to: "/runs/compare" }) !== false;
	const seriesSet = matchRoute({
		to: "/projects/$project/networks/$name/components/$type/series",
	});
	const workflowRun = matchRoute({ to: "/workflow-runs/$id" });
	const isNetworkRun = id !== undefined && workflowRun === false;

	return (
		<Breadcrumb className="min-w-0">
			<BreadcrumbList className="flex-nowrap gap-1 font-medium text-base text-foreground/80">
				<BreadcrumbItem>
					{pathname === "/runs" ? (
						<CrumbPage>Runs</CrumbPage>
					) : isNetworkRun || comparingRuns ? (
						<BreadcrumbLink
							render={<Link to="/runs" activeOptions={{ exact: true }} />}
						>
							Runs
						</BreadcrumbLink>
					) : pathname === "/projects" ? (
						<CrumbPage>Projects</CrumbPage>
					) : (
						<BreadcrumbLink render={<Link to="/projects" />}>
							Projects
						</BreadcrumbLink>
					)}
				</BreadcrumbItem>
				{isNetworkRun && (
					<Crumb>
						<RunCrumb id={id} />
					</Crumb>
				)}
				{workflowRun !== false && <WorkflowRunCrumbs id={workflowRun.id} />}
				{comparingRuns && (
					<Crumb>
						<CrumbPage>Compare</CrumbPage>
					</Crumb>
				)}
				{project !== undefined && (
					<Crumb>
						<PickerCrumb
							label={projectLabel(project)}
							link={
								name === undefined ? undefined : (
									<Link to="/projects/$project" params={{ project }} />
								)
							}
							picker={(label) => (
								<ProjectPicker current={project} label={label} />
							)}
						/>
					</Crumb>
				)}
				{project !== undefined && name !== undefined && (
					<Crumb className="max-w-[40%] shrink-0">
						<PickerCrumb
							label={name}
							link={
								type === undefined && !versions && !statistics ? undefined : (
									<Link
										to="/projects/$project/networks/$name"
										params={{ project, name }}
									/>
								)
							}
							picker={(label) => (
								<NetworkPicker project={project} current={name} label={label} />
							)}
						/>
					</Crumb>
				)}
				{project !== undefined && name !== undefined && versions && (
					<Crumb>
						{comparing || version !== undefined ? (
							<BreadcrumbLink
								render={
									<Link
										to="/projects/$project/networks/$name/versions"
										params={{ project, name }}
									/>
								}
							>
								Versions
							</BreadcrumbLink>
						) : (
							<CrumbPage>Versions</CrumbPage>
						)}
					</Crumb>
				)}
				{project !== undefined && name !== undefined && statistics && (
					<Crumb>
						<CrumbPage>Statistics</CrumbPage>
					</Crumb>
				)}
				{project !== undefined && name !== undefined && comparing && (
					<Crumb>
						<CrumbPage>Compare</CrumbPage>
					</Crumb>
				)}
				{project !== undefined &&
					name !== undefined &&
					version !== undefined && (
						<Crumb>
							<CrumbPage>
								<VersionNumber
									project={project}
									network={name}
									versionId={version}
								/>
							</CrumbPage>
						</Crumb>
					)}
				{project !== undefined && name !== undefined && type !== undefined && (
					<Crumb className="max-w-[30%] shrink-0">
						<PickerCrumb
							label={
								<NetworkTypeLabel
									project={project}
									network={name}
									urlToken={type}
								/>
							}
							link={
								!seriesSet ? undefined : (
									<Link
										to="/projects/$project/networks/$name/components/$type"
										params={{ project, name, type }}
									/>
								)
							}
							picker={(label) => (
								<TypePicker
									project={project}
									network={name}
									current={type}
									label={label}
								/>
							)}
						/>
					</Crumb>
				)}
				{seriesSet !== false && (
					<Crumb>
						<CrumbPage>Series</CrumbPage>
					</Crumb>
				)}
			</BreadcrumbList>
		</Breadcrumb>
	);
}

function RunCrumb({ id }: { id: string }) {
	const { data: run } = useQuery(getGetRunQueryOptions(id));
	return (
		<CrumbPage>{run === undefined ? id : <RunTitle run={run} />}</CrumbPage>
	);
}

function RunTitle({ run }: { run: Run }) {
	return useRunTitle(run);
}

function WorkflowRunCrumbs({ id }: { id: string }) {
	const { data: run } = useQuery(getGetWorkflowRunQueryOptions(id));
	if (run === undefined) {
		return null;
	}
	return (
		<>
			{run.project !== null && (
				<Crumb>
					<BreadcrumbLink
						render={
							<Link to="/projects/$project" params={{ project: run.project }} />
						}
						className="min-w-0 truncate"
					>
						<CrumbText>{projectLabel(run.project)}</CrumbText>
					</BreadcrumbLink>
				</Crumb>
			)}
			<Crumb>
				<CrumbPage>{workflowRunName(run)}</CrumbPage>
			</Crumb>
		</>
	);
}

// Only the project's crumb shrinks to fit: a share of the shrinking, however small, cuts
// a crumb's last letter, and a shared one cuts a short type to a letter.
function Crumb({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<>
			<BreadcrumbSeparator>/</BreadcrumbSeparator>
			<BreadcrumbItem className={cn("min-w-0", className)}>
				{children}
			</BreadcrumbItem>
		</>
	);
}

function CrumbPage({ children }: { children: ReactNode }) {
	return (
		<BreadcrumbPage
			ref={titleFromText}
			className="min-w-0 truncate px-2 py-1 font-semibold"
		>
			{children}
		</BreadcrumbPage>
	);
}

function PickerCrumb({
	label,
	link,
	picker,
}: {
	label: ReactNode;
	link: ReactElement | undefined;
	picker: (label?: ReactNode) => ReactNode;
}) {
	if (link === undefined) {
		return picker(label);
	}
	return (
		<>
			<BreadcrumbLink render={link} className="min-w-0 truncate">
				<CrumbText>{label}</CrumbText>
			</BreadcrumbLink>
			{picker()}
		</>
	);
}

function TypeLabel({
	framework,
	urlToken,
}: {
	framework: string;
	urlToken: string;
}) {
	const { data } = useQuery(
		getListFrameworkComponentTypesQueryOptions(framework),
	);
	return typeNameOf(typeMaps(data?.items ?? []).names, urlToken);
}

function NetworkTypeLabel({
	project,
	network,
	urlToken,
}: {
	project: string;
	network: string;
	urlToken: string;
}) {
	const { data } = useQuery(getGetNetworkQueryOptions(project, network));
	return data === undefined ? (
		urlToken
	) : (
		<TypeLabel framework={data.framework} urlToken={urlToken} />
	);
}

function VersionNumber({
	project,
	network,
	versionId,
}: {
	project: string;
	network: string;
	versionId: string;
}) {
	const version = useQuery(
		getGetNetworkVersionQueryOptions(project, network, versionId),
	);
	return version.data === undefined
		? versionId
		: `v${version.data.version_number}`;
}
