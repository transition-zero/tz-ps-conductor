import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getListProjectsQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import { ProjectCard } from "@/features/projects/project-card";
import { UNASSIGNED } from "@/features/projects/project-name";
import { ArrowRightIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import {
	HomeSection,
	HomeSectionContent,
	HomeSectionError,
	HomeSectionHeader,
	HomeSectionTitle,
} from "./home-section";

const MAX_PROJECTS = 6;
const PLACEHOLDERS = Array.from({ length: 3 }, (_, i) => `project-${i}`);

export const recentProjectsQueryOptions = () =>
	getListProjectsQueryOptions(
		{ sort: "-last_updated_at", limit: MAX_PROJECTS + 1 },
		{ query: { retryOnMount: false } },
	);

export function RecentProjects() {
	const { t } = useLingui();
	const { data, error } = useQuery(recentProjectsQueryOptions());
	const shown = data?.items
		.filter((p) => p.name !== UNASSIGNED || p.network_count > 0)
		.slice(0, MAX_PROJECTS);
	if (shown?.length === 0) return null;
	return (
		<HomeSection>
			<HomeSectionHeader>
				<HomeSectionTitle>{t`Projects`}</HomeSectionTitle>
				<Link
					to="/projects"
					className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground"
				>
					{t`View all`}
					<ArrowRightIcon className="size-3.5" strokeWidth={1.75} />
				</Link>
			</HomeSectionHeader>
			{error && !shown ? (
				<HomeSectionError error={error} />
			) : (
				<HomeSectionContent className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
					{shown
						? shown.map((project) => (
								<ProjectCard key={project.name} project={project} />
							))
						: PLACEHOLDERS.map((key) => (
								<Skeleton key={key} className="min-h-29 rounded-xl" />
							))}
				</HomeSectionContent>
			)}
		</HomeSection>
	);
}
