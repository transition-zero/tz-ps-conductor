import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { useRef } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { useCrumbFit } from "./crumb-fit";
import { NetworkCrumb, ProjectCrumb, VersionBadge } from "./crumbs";
import { HelpMenu } from "./help-menu";

export function TopBar() {
	const { t } = useLingui();
	const { project, name } = useParams({ strict: false });
	const pathname = useLocation({ select: (location) => location.pathname });
	const row = useRef<HTMLDivElement>(null);
	const level = useCrumbFit(row, pathname);

	return (
		<header className="flex h-shell-top shrink-0 items-center gap-4 border-b bg-card px-3">
			<div ref={row} className="flex min-w-0 flex-1 items-center gap-2">
				<Link
					to="/"
					aria-label={t`Composer`}
					title={t`Home`}
					className="flex shrink-0 items-center gap-2 rounded-md pe-1"
				>
					<img
						src="/tz-icon.svg"
						alt=""
						className="size-5.5 dark:brightness-0 dark:invert"
					/>
					{project === undefined && (
						<span className="text-sm font-semibold">{t`Composer`}</span>
					)}
				</Link>
				{project !== undefined && (
					<ProjectCrumb
						project={project}
						inNetwork={name !== undefined}
						iconOnly={level >= 1}
					/>
				)}
				{project !== undefined && name !== undefined && (
					<>
						<NetworkCrumb project={project} name={name} truncate={level >= 4} />
						<VersionBadge project={project} name={name} />
					</>
				)}
			</div>
			<div className="flex shrink-0 items-center gap-1">
				<HelpMenu />
				<ThemeToggle />
			</div>
		</header>
	);
}
