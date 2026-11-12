import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import { ComingSoon } from "@/components/coming-soon";
import { useRelativeTime } from "@/lib/relative-time";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { EllipsisIcon, PencilIcon, Trash2Icon } from "@/ui/icons";

export const UNASSIGNED = "_unassigned";

export function ProjectCard({ project }: { project: Project }) {
	const { t } = useLingui();
	const relative = useRelativeTime();
	const count = project.network_count;
	const updated = relative(project.last_updated_at);
	return (
		<div className="group/card relative">
			<Link
				to="/projects/$project"
				params={{ project: project.name }}
				className="flex min-h-29 flex-col justify-between gap-3 rounded-panel border bg-card px-4 py-3.5 transition-colors group-hover/card:border-border-strong"
			>
				<span className="truncate pe-8 text-base font-medium">
					<ProjectName name={project.name} />
				</span>
				<span className="text-xs text-muted-foreground">
					{t`${plural(count, { one: "# network", other: "# networks" })} · Updated ${updated}`}
				</span>
			</Link>
			{project.name !== UNASSIGNED && <ProjectMenu name={project.name} />}
		</div>
	);
}

function ProjectMenu({ name }: { name: string }) {
	const { t } = useLingui();
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Actions for ${name}`}
						className="absolute end-2 top-2 opacity-0 transition-opacity group-hover/card:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-48">
				<ComingSoon>
					<DropdownMenuItem
						disabled
						className="data-disabled:pointer-events-auto"
					>
						<PencilIcon />
						{t`Rename…`}
					</DropdownMenuItem>
				</ComingSoon>
				<DropdownMenuSeparator />
				<ComingSoon>
					<DropdownMenuItem
						disabled
						variant="destructive"
						className="data-disabled:pointer-events-auto"
					>
						<Trash2Icon />
						{t`Delete project…`}
					</DropdownMenuItem>
				</ComingSoon>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function ProjectName({ name }: { name: string }) {
	const { t } = useLingui();
	return name === UNASSIGNED ? t`Unassigned` : name;
}
