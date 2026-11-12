import { useLingui } from "@lingui/react/macro";
import { ComingSoon } from "@/components/coming-soon";
import { useScrolledPast } from "@/hooks/use-scrolled-past";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { FolderPlusIcon } from "@/ui/icons";
import { NewNetworkButton } from "./new-network-button";
import { RecentProjects } from "./recent-projects";
import { RecentRuns } from "./recent-runs";

export function HomePage() {
	const { t } = useLingui();
	const { scrolledPast: stuck, sentinelRef } =
		useScrolledPast<HTMLDivElement>();

	return (
		<div className="relative mx-auto flex w-full max-w-7xl flex-col gap-10 px-8 pb-8">
			{/* Sits a chrome's height above the header, so it leaves the viewport as the header sticks. */}
			<div
				ref={sentinelRef}
				aria-hidden
				className="absolute -top-chrome h-px"
			/>
			{/* Stuck, it loses 20px of height and gains 20px of margin, so the content under it stays put. */}
			<header
				className={cn(
					"sticky top-chrome z-20 -mx-2 flex items-center justify-between gap-4 bg-background px-2 transition-all duration-base",
					stuck ? "bleed-band mb-5 py-2" : "pt-8",
				)}
			>
				<h1
					className={cn(
						"font-heading font-semibold transition-all duration-base",
						stuck ? "text-title-stuck" : "text-title",
					)}
				>
					{t`Home`}
				</h1>
				<div className="flex items-center gap-3">
					<NewNetworkButton />
					<ComingSoon>
						<Button
							variant="outline"
							disabled
							focusableWhenDisabled
							className="bg-card aria-disabled:opacity-50"
						>
							<FolderPlusIcon />
							{t`New project`}
						</Button>
					</ComingSoon>
				</div>
			</header>
			<RecentRuns />
			<RecentProjects />
		</div>
	);
}
