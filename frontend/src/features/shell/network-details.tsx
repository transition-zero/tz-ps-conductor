import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { SEEDED_AT } from "@/features/networks/constants";
import { NetworkFacts } from "@/features/networks/network-facts";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { Button } from "@/ui/button";
import { InfoIcon } from "@/ui/icons";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
	PopoverTrigger,
} from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

export function NetworkDetails({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version?: string;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const network = useQuery({
		...networkOverviewQueryOptions(project, name, version),
		enabled: open,
	});

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				if (next && !open)
					track("preview_opened", { what: "network_details", from: "button" });
				setOpen(next);
			}}
		>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size="icon"
						aria-label={t`Network details`}
						className="text-muted-foreground"
					/>
				}
			>
				<InfoIcon strokeWidth={1.75} />
			</PopoverTrigger>
			<PopoverContent
				align="end"
				className="w-80 gap-0 rounded-2xl border-0 bg-card p-2 shadow-menu"
			>
				<div className="px-3 pt-2 pb-3">
					<PopoverTitle className="truncate text-lg font-semibold">
						{name}
					</PopoverTitle>
					<PopoverDescription className="mt-0.5">
						{t`Network details`}
					</PopoverDescription>
				</div>
				<ScrollArea className="flex min-h-0 flex-col">
					{network.data &&
					!(network.isError && network.dataUpdatedAt === SEEDED_AT) ? (
						<NetworkFacts
							key={`${project}/${name}/${version ?? ""}`}
							network={network.data}
							version={version}
							compact
						/>
					) : network.isError ? (
						<ReadFailed
							error={network.error}
							onRetry={() => void network.refetch()}
							className="px-3 pb-2"
						/>
					) : (
						<div className="flex flex-col gap-2 px-3 pb-2">
							{["a", "b", "c", "d", "e"].map((key) => (
								<Skeleton key={key} className="h-5 w-full bg-foreground/8" />
							))}
						</div>
					)}
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
