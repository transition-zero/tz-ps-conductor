import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getListProjectsQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import { UNASSIGNED } from "@/features/projects/constants";
import { ProjectCard } from "@/features/projects/project-card";
import { buttonVariants } from "@/ui/button";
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
					className={buttonVariants({ variant: "ghost", size: "sm" })}
				>
					{t`View all`}
					<ArrowRightIcon data-icon="inline-end" strokeWidth={1.75} />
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
