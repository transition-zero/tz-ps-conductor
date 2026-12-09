import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { ThemeToggle } from "@/components/theme-toggle";
import { SearchPill } from "@/features/palette/search-pill";
import { ActivityTray } from "@/features/shell/activity-tray";
import conductorIcon from "@/features/shell/conductor-icon.svg";
import { DOCS_URL } from "@/features/shell/constants";
import {
	NetworkCrumb,
	ProjectCrumb,
	VersionBadge,
} from "@/features/shell/crumbs";
import { HelpMenu } from "@/features/shell/help-menu";
import { WorkflowCrumbs } from "@/features/workflows/workflow-crumbs";
import { buttonVariants } from "@/ui/button";
import { CustomBookOpen, HouseIcon } from "@/ui/icons";

export function TopBar() {
	const { t } = useLingui();
	const { project, name, workflow } = useParams({ strict: false });
	const inWorkflows = useLocation({
		select: (location) =>
			/\/projects\/[^/]+\/workflows(\/|$)/.test(location.pathname),
	});

	return (
		<header className="@container/bar flex h-12 shrink-0 items-center gap-4 border-b border-border/55 bg-card/90 px-3 backdrop-blur-md">
			<div className="@container flex min-w-0 flex-1 items-center gap-2">
				<Link
					to="/"
					aria-label={t`Conductor`}
					className="group/home flex shrink-0 items-center gap-2 rounded-sm pe-1 outline-none"
				>
					<span className="relative flex size-8 items-center justify-center rounded-sm transition-colors group-hover/home:bg-accent group-focus-visible/home:bg-accent">
						<img
							src={conductorIcon}
							alt=""
							className="transition duration-200 ease-standard motion-reduce:transition-none size-5.5 group-hover/home:scale-60 group-hover/home:opacity-0 group-hover/home:blur-xs group-focus-visible/home:opacity-0"
						/>
						<HouseIcon
							strokeWidth={1.75}
							className="transition duration-200 ease-standard motion-reduce:transition-none absolute size-4.5 scale-60 opacity-0 blur-xs group-hover/home:scale-100 group-hover/home:opacity-100 group-hover/home:blur-none group-focus-visible/home:scale-100 group-focus-visible/home:opacity-100 group-focus-visible/home:blur-none"
						/>
					</span>
					{project === undefined && (
						<span className="text-sm font-semibold">{t`Conductor`}</span>
					)}
				</Link>
				{project !== undefined && (
					<ProjectCrumb
						project={project}
						inNetwork={name !== undefined || inWorkflows}
					/>
				)}
				{project !== undefined && inWorkflows && (
					<WorkflowCrumbs project={project} workflow={workflow} />
				)}
				{project !== undefined && name !== undefined && (
					<>
						<NetworkCrumb project={project} name={name} />
						<VersionBadge project={project} name={name} />
					</>
				)}
			</div>
			<div className="flex shrink-0 items-center gap-1.5">
				<a
					href={DOCS_URL}
					target="_blank"
					rel="noopener noreferrer"
					aria-label={t`Documentation (opens in a new tab)`}
					title={t`Documentation`}
					className={buttonVariants({ variant: "ghost", size: "icon" })}
				>
					<CustomBookOpen className="size-4" strokeWidth={1.75} />
				</a>
				<HelpMenu />
				<ThemeToggle />
				<ActivityTray />
				<SearchPill />
			</div>
		</header>
	);
}
