import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { NewProjectDialog } from "@/features/projects/new-project-dialog";
import { useScrolledPast } from "@/hooks/use-scrolled-past";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { FolderPlusIcon } from "@/ui/icons";
import { NewNetworkButton } from "./new-network-button";
import { RecentNetworks, recentNetworksQueryOptions } from "./recent-networks";
import { RecentProjects, recentProjectsQueryOptions } from "./recent-projects";
import { RecentRuns } from "./recent-runs";
import { StartCards } from "./start-cards";
import { isShownProject } from "./utils";

export function HomePage() {
	const { t } = useLingui();
	const scrolledPast = useScrolledPast();
	const openNewNetwork = useNewNetwork((state) => state.open);
	const onBlank = () => openNewNetwork("blank");
	const onCopy = () => openNewNetwork("copy");
	const onImport = () => openNewNetwork("import");
	const [creatingProject, setCreatingProject] = useState(false);
	const networks = useQuery(recentNetworksQueryOptions()).data;
	const projects = useQuery(recentProjectsQueryOptions()).data;
	const firstVisit =
		networks?.items.length === 0 &&
		projects !== undefined &&
		!projects.items.some(isShownProject);

	return (
		<div>
			<header
				className={cn(
					"sticky top-(--shell-height) z-20 border-b bg-background transition-all duration-200 motion-reduce:transition-none",
					scrolledPast
						? "mb-15 py-2 shadow-sm"
						: "mb-10 border-transparent pt-8",
				)}
			>
				<div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-8">
					<h1
						className={cn(
							"font-heading font-semibold transition-all duration-200 motion-reduce:transition-none",
							scrolledPast ? "text-xl/8" : "text-2xl/9",
						)}
					>
						{t`Home`}
					</h1>
					<div className="flex items-center gap-3">
						<NewNetworkButton
							onBlank={onBlank}
							onImport={onImport}
							onCopy={networks && networks.total > 0 ? onCopy : undefined}
						/>
						<Button
							variant="outline"
							className="bg-card"
							onClick={() => setCreatingProject(true)}
						>
							<FolderPlusIcon />
							{t`New project`}
						</Button>
					</div>
				</div>
			</header>
			<div className="mx-auto flex max-w-7xl flex-col gap-10 px-8 pb-8">
				{firstVisit ? (
					<StartCards onImport={onImport} onBlank={onBlank} />
				) : (
					<>
						<RecentRuns />
						<RecentProjects />
						<RecentNetworks />
					</>
				)}
			</div>
			<NewProjectDialog
				open={creatingProject}
				onOpenChange={setCreatingProject}
			/>
		</div>
	);
}
