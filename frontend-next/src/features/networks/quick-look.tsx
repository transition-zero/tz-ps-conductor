import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { NetworkFacts } from "@/features/networks/network-facts";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { ReadFailed } from "@/features/networks/read-failed";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { tabLinks } from "@/features/shell/tab-links";
import { isApiNotFound } from "@/lib/errors";
import { Button, buttonVariants } from "@/ui/button";
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
} from "@/ui/drawer";
import { CopyIcon, MapIcon, XIcon } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

const PLACEHOLDERS = ["a", "b", "c", "d", "e"];

export function QuickLook({
	network: { project, name },
	open,
	onOpenChange,
}: {
	network: NetworkSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { t } = useLingui();
	const { data, error, refetch } = useQuery(
		networkOverviewQueryOptions(project, name),
	);
	const gone = isApiNotFound(error);
	const links = tabLinks(project, name, null);

	return (
		<Drawer
			open={open}
			onOpenChange={(next, { reason, event }) => {
				if (reason === "escape-key" && event.defaultPrevented) return;
				onOpenChange(next);
			}}
			swipeDirection="right"
		>
			<DrawerContent
				onClick={(event) => {
					if (event.target instanceof Element && event.target.closest("a"))
						onOpenChange(false);
				}}
			>
				<DrawerHeader>
					<DrawerTitle>{t`Quick look`}</DrawerTitle>
					<DrawerClose
						render={
							<Button variant="ghost" size="icon" aria-label={t`Close`} />
						}
					>
						<XIcon />
					</DrawerClose>
				</DrawerHeader>
				<ScrollArea className="min-h-0 flex-1">
					<div className="p-3">
						<div className="px-3 pt-2 pb-1">
							<p className="truncate text-lg font-semibold">{name}</p>
							{data?.description && (
								<p className="mt-1.5 leading-relaxed text-foreground-secondary">
									{data.description}
								</p>
							)}
						</div>
						<div className="mt-3">
							{gone ? (
								<p className="px-3 font-semibold">{t`This network no longer exists.`}</p>
							) : data ? (
								<NetworkFacts network={data} />
							) : error ? (
								<ReadFailed
									error={error}
									onRetry={() => void refetch()}
									className="px-3"
								/>
							) : (
								<div className="flex flex-col gap-2 p-2">
									{PLACEHOLDERS.map((key) => (
										<Skeleton key={key} className="h-5 w-full" />
									))}
								</div>
							)}
						</div>
					</div>
				</ScrollArea>
				<DrawerFooter className="flex-row items-center justify-end border-t px-4 py-3">
					{gone ? (
						<DrawerClose render={<Button variant="outline" />}>
							{t`Close`}
						</DrawerClose>
					) : (
						<>
							<Button
								variant="ghost"
								className="me-auto"
								onClick={() => {
									onOpenChange(false);
									useMakeCopy.getState().open({ project, name });
								}}
							>
								<CopyIcon />
								{t`Make a copy`}
							</Button>
							<Link
								{...links.map}
								className={buttonVariants({ variant: "ghost" })}
							>
								<MapIcon />
								{t`Open map`}
							</Link>
							<Link {...links.overview} className={buttonVariants()}>
								{t`Open`}
							</Link>
						</>
					)}
				</DrawerFooter>
			</DrawerContent>
		</Drawer>
	);
}
