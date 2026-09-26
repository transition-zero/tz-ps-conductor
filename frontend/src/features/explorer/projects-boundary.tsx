import { QueryErrorResetBoundary } from "@tanstack/react-query";
import { CatchBoundary } from "@tanstack/react-router";
import { type ReactNode, Suspense } from "react";
import { Button } from "#/ui/components/button";

interface ProjectsBoundaryProps {
	fallback: ReactNode;
	children: ReactNode;
}

export function ProjectsBoundary({
	fallback,
	children,
}: ProjectsBoundaryProps) {
	return (
		<QueryErrorResetBoundary>
			{({ reset: resetQueries }) => (
				<CatchBoundary
					getResetKey={() => "projects"}
					errorComponent={({ reset }) => (
						<div className="flex items-center justify-between gap-2 px-2 py-1 text-muted-foreground text-xs">
							<p>Projects could not be loaded.</p>
							<Button
								variant="ghost"
								size="xs"
								onClick={() => {
									resetQueries();
									reset();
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
