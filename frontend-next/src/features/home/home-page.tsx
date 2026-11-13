import { useLingui } from "@lingui/react/macro";
import { useScrolledPast } from "@/hooks/use-scrolled-past";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { FolderPlusIcon } from "@/ui/icons";
import { NewNetworkButton } from "./new-network-button";
import { RecentNetworks } from "./recent-networks";
import { RecentProjects } from "./recent-projects";
import { RecentRuns } from "./recent-runs";

export function HomePage() {
	const { t } = useLingui();
	const scrolledPast = useScrolledPast();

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
				<RecentNetworks />
			</div>
		</div>
	);
}
