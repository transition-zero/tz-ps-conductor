import { useLingui } from "@lingui/react/macro";
import { Link, useParams } from "@tanstack/react-router";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";
import { HouseIcon } from "@/ui/icons";
import { NetworkCrumb, ProjectCrumb, VersionBadge } from "./crumbs";
import { HelpMenu } from "./help-menu";

const SWAP =
	"transition-[opacity,scale,filter] duration-base ease-standard motion-reduce:transition-none";

export function TopBar() {
	const { t } = useLingui();
	const { project, name } = useParams({ strict: false });

	return (
		<header className="flex h-shell-top shrink-0 items-center gap-4 border-b bg-card px-3">
			<div className="@container flex min-w-0 flex-1 items-center gap-2">
				<Link
					to="/"
					aria-label={t`Composer`}
					className="group/home flex shrink-0 items-center gap-2 rounded-md pe-1 outline-none"
				>
					<span className="relative flex size-8 items-center justify-center rounded-md transition-colors group-hover/home:bg-accent group-focus-visible/home:bg-accent">
						<img
							src="/tz-icon.svg"
							alt=""
							className={cn(
								SWAP,
								"size-5.5 group-hover/home:scale-60 group-hover/home:opacity-0 group-hover/home:blur-xs group-focus-visible/home:opacity-0 dark:brightness-0 dark:invert",
							)}
						/>
						<HouseIcon
							strokeWidth={1.75}
							className={cn(
								SWAP,
								"absolute size-4.5 scale-60 opacity-0 blur-xs group-hover/home:scale-100 group-hover/home:opacity-100 group-hover/home:blur-none group-focus-visible/home:scale-100 group-focus-visible/home:opacity-100 group-focus-visible/home:blur-none",
							)}
						/>
					</span>
					{project === undefined && (
						<span className="text-sm font-semibold">{t`Composer`}</span>
					)}
				</Link>
				{project !== undefined && (
					<ProjectCrumb project={project} inNetwork={name !== undefined} />
				)}
				{project !== undefined && name !== undefined && (
					<>
						<NetworkCrumb project={project} name={name} />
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
