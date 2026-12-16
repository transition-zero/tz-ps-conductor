import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { useNewProject } from "@/features/projects/use-new-project";
import { Button } from "@/ui/button";
import { FolderPlusIcon } from "@/ui/icons";
import { NewNetworkButton } from "./new-network-button";
import { RecentNetworks, recentNetworksQueryOptions } from "./recent-networks";
import { RecentProjects, recentProjectsQueryOptions } from "./recent-projects";
import { RecentRuns } from "./recent-runs";
import { StartCards } from "./start-cards";

export function HomePage() {
	const { t } = useLingui();
	const openNewNetwork = useNewNetwork((state) => state.open);
	const networks = useQuery(recentNetworksQueryOptions()).data;
	const projects = useQuery(recentProjectsQueryOptions()).data;
	const firstVisit =
		networks?.items.length === 0 && projects?.items.length === 0;

	return (
		<div>
			<PageHeader>
				<PageHeaderTitle>{t`Home`}</PageHeaderTitle>
				<PageHeaderActions>
					<NewNetworkButton
						size="lg"
						canCopy={networks !== undefined && networks.total > 0}
					/>
					<Button
						size="lg"
						variant="outline"
						className="bg-card"
						onClick={() => useNewProject.setState({ open: true })}
					>
						<FolderPlusIcon />
						{t`New project`}
					</Button>
				</PageHeaderActions>
			</PageHeader>
			<div className="mx-auto flex max-w-310 flex-col gap-10 px-4 pt-4 pb-8">
				{firstVisit ? (
					<StartCards
						onImport={() => openNewNetwork("import")}
						onBlank={() => openNewNetwork("blank")}
					/>
				) : (
					<>
						<RecentRuns />
						<RecentProjects />
						<RecentNetworks />
					</>
				)}
			</div>
		</div>
	);
}
