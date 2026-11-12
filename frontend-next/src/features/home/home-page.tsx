import { useLingui } from "@lingui/react/macro";
import { useScrolledPast } from "@/hooks/use-scrolled-past";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { FolderPlusIcon } from "@/ui/icons";
import { NewNetworkButton } from "./new-network-button";
import { RecentProjects } from "./recent-projects";
import { RecentRuns } from "./recent-runs";

export function HomePage() {
	const { t } = useLingui();
	const { scrolledPast, sentinelRef } = useScrolledPast();

	return (
		// top-23.5: the top bar (h-12) plus the workspace tabs (h-11.5).
		<div className="relative">
			<div ref={sentinelRef} aria-hidden className="absolute -top-23.5 h-px" />
			<header
				className={cn(
					"sticky top-23.5 z-20 border-b bg-background transition-all duration-200",
					scrolledPast
						? "mb-15 py-2 shadow-sm"
						: "mb-10 border-transparent pt-8",
				)}
			>
				<div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-8">
					<h1
						className={cn(
							"font-heading font-semibold transition-all duration-200",
							scrolledPast ? "text-xl/8" : "text-2xl/9",
						)}
					>
						{t`Home`}
					</h1>
					<div className="flex items-center gap-3">
						<NewNetworkButton />
						<Button variant="outline" disabled className="bg-card">
							<FolderPlusIcon />
							{t`New project`}
						</Button>
					</div>
				</div>
			</header>
			<div className="mx-auto flex max-w-7xl flex-col gap-10 px-8 pb-8">
				<RecentRuns />
				<RecentProjects />
			</div>
		</div>
	);
}
