import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { NewProjectDialog } from "@/features/projects/new-project-dialog";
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
			<PageHeader>
				<PageHeaderTitle>{t`Home`}</PageHeaderTitle>
				<PageHeaderActions>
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
				</PageHeaderActions>
			</PageHeader>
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
