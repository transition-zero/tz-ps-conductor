import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getListProjectsQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import { ProjectCard, UNASSIGNED } from "@/features/projects/project-card";
import { ArrowRightIcon } from "@/ui/icons";
import { HomeSection } from "./home-section";

const SHOWN = 6;

export const recentProjectsQueryOptions = () =>
	getListProjectsQueryOptions({ sort: "-last_updated_at", limit: SHOWN + 1 });

export function RecentProjects() {
	const { t } = useLingui();
	const query = useQuery(recentProjectsQueryOptions());
	return (
		<HomeSection
			title={t`Projects`}
			action={
				<Link
					to="/projects"
					className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground"
				>
					{t`View all`}
					<ArrowRightIcon className="size-3.5" strokeWidth={1.75} />
				</Link>
			}
			query={query}
			placeholders={3}
			grid="grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
		>
			{({ items }) => {
				const shown = items
					.filter((p) => p.name !== UNASSIGNED || p.network_count > 0)
					.slice(0, SHOWN);
				return shown.length === 0
					? null
					: shown.map((project) => (
							<ProjectCard key={project.name} project={project} />
						));
			}}
		</HomeSection>
	);
}
