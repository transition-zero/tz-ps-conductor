import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListProjectsQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { pollListsWhileMcpServed } from "@/features/projects/list-poll";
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

const PLACEHOLDERS = Array.from({ length: 3 }, (_, i) => `project-${i}`);

export const recentProjectsQueryOptions = () =>
	getListProjectsQueryOptions(
		{ sort: "-last_updated_at", limit: 6 },
		{ query: { retryOnMount: false } },
	);

export function RecentProjects() {
	const { t } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { data, error, refetch } = useQuery({
		...recentProjectsQueryOptions(),
		refetchInterval: pollListsWhileMcpServed(capabilities),
	});
	const shown = data?.items;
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
				<HomeSectionError
					title={t`Could not load the projects`}
					error={error}
					onRetry={() => void refetch()}
				/>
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
