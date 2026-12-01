import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useRelativeTime } from "@/lib/relative-time";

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
				className="flex min-h-29 flex-col justify-between gap-3 rounded-xl border bg-card px-4 py-3.5 transition-colors group-hover/card:border-border-strong"
			>
				<span className="truncate pe-8 text-base font-medium">
					{project.name}
				</span>
				<span className="text-sm text-muted-foreground">
					{t`${plural(count, { one: "# network", other: "# networks" })} · Updated ${updated}`}
				</span>
			</Link>
			<ProjectMenu
				project={project}
				className="absolute end-2 top-2 opacity-0 transition-opacity group-hover/card:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
			/>
		</div>
	);
}
