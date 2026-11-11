import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { FolderPlusIcon } from "@/ui/icons";
import { ComingSoon, NewNetworkButton } from "./new-network-button";
import { RecentProjects } from "./recent-projects";
import { RecentRuns } from "./recent-runs";

export function HomePage() {
	const { t } = useLingui();
	const sentinel = useRef<HTMLDivElement>(null);
	const [stuck, setStuck] = useState(false);
	useEffect(() => {
		const element = sentinel.current;
		if (!element || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver((entries) =>
			setStuck(!entries[0]?.isIntersecting),
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	return (
		<div className="relative mx-auto flex w-full max-w-7xl flex-col gap-10 px-8 pb-8">
			<div ref={sentinel} aria-hidden className="absolute top-0 h-0" />
			<header
				data-stuck={stuck || undefined}
				className={cn(
					"sticky top-0 z-20 -mx-2 flex items-center justify-between gap-4 bg-background px-2 transition-all duration-base",
					stuck ? "py-3 shadow-hairline" : "pt-8",
				)}
			>
				<h1
					className={cn(
						"font-heading font-semibold transition-all duration-base",
						stuck ? "text-home-stuck" : "text-home",
					)}
				>
					{t`Home`}
				</h1>
				<div className="flex items-center gap-3">
					<NewNetworkButton />
					<ComingSoon disabled>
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
