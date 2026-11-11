import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import { useRelativeTime } from "@/lib/relative-time";

export const UNASSIGNED = "_unassigned";

export function ProjectCard({ project }: { project: Project }) {
	const { t } = useLingui();
	const relative = useRelativeTime();
	const count = project.network_count;
	const updated = relative(project.last_updated_at);
	return (
		<Link
			to="/projects/$project"
			params={{ project: project.name }}
			className="flex min-h-29 flex-col justify-between gap-3 rounded-panel border bg-card px-4 py-3.5 transition-colors hover:border-border-strong"
		>
			<span className="truncate text-base font-medium">
				<ProjectName name={project.name} />
			</span>
			<span className="text-xs text-muted-foreground">
				{t`${plural(count, { one: "# network", other: "# networks" })} · Updated ${updated}`}
			</span>
		</Link>
	);
}

export function ProjectName({ name }: { name: string }) {
	const { t } = useLingui();
	return name === UNASSIGNED ? t`Unassigned` : name;
}
