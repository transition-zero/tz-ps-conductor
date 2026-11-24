import { QueryErrorResetBoundary, useQuery } from "@tanstack/react-query";
import { CatchBoundary, useRouter } from "@tanstack/react-router";
import { getListProjectsQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { type ReactNode, Suspense } from "react";
import { FIRST_PROJECTS_PAGE } from "#/features/projects/project-pages";
import { Button } from "#/ui/components/button";

interface ProjectsBoundaryProps {
	fallback: ReactNode;
	children: ReactNode;
}

export function ProjectsBoundary({
	fallback,
	children,
}: ProjectsBoundaryProps) {
	const router = useRouter();
	// Subscribes without fetching, so a listing that the page's Try again
	// reloads also resets this boundary.
	const { dataUpdatedAt } = useQuery({
		...getListProjectsQueryOptions(FIRST_PROJECTS_PAGE),
		enabled: false,
	});

	return (
		<QueryErrorResetBoundary>
			{({ reset: resetQueries }) => (
				<CatchBoundary
					getResetKey={() => dataUpdatedAt}
					errorComponent={({ reset }) => (
						<div className="flex items-center justify-between gap-2 px-2 py-1 text-muted-foreground text-xs">
							<p>Projects could not be loaded.</p>
							<Button
								variant="ghost"
								size="xs"
								onClick={() => {
									resetQueries();
									reset();
									void router.invalidate({
										filter: (match) => match.status === "error",
									});
								}}
							>
								Try again
							</Button>
						</div>
					)}
				>
					<Suspense fallback={fallback}>{children}</Suspense>
				</CatchBoundary>
			)}
		</QueryErrorResetBoundary>
	);
}
