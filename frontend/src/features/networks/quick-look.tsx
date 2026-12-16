import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { CatchNotFound, Link } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { NetworkFacts } from "@/features/networks/network-facts";
import { ReadFailed } from "@/features/networks/read-failed";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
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

function PlaceholderRow() {
	return (
		<div className="flex items-center gap-3 px-2 py-1.25">
			<Skeleton className="size-6 shrink-0 bg-foreground/8" />
			<Skeleton className="h-4 w-20 bg-foreground/8" />
			<Skeleton className="ms-auto h-4 w-24 bg-foreground/8" />
		</div>
	);
}

function Placeholder() {
	return (
		<>
			<div className="mx-1 rounded-inset bg-background p-1">
				<div className="flex flex-col gap-2 p-2">
					{PLACEHOLDERS.map((key) => (
						<Skeleton key={key} className="h-5 w-full bg-foreground/8" />
					))}
				</div>
				<PlaceholderRow />
			</div>
			<div aria-hidden className="-mx-3 mt-4 border-t" />
			<div className="mt-3 flex flex-col gap-0.5 px-1">
				{PLACEHOLDERS.map((key) => (
					<PlaceholderRow key={key} />
				))}
			</div>
		</>
	);
}

export function QuickLook({
	network,
	open,
	onOpenChange,
}: {
	network?: NetworkSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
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
				className="w-120"
				onClick={(event) => {
					if (
						event.button === 0 &&
						!event.metaKey &&
						!event.ctrlKey &&
						!event.shiftKey &&
						event.target instanceof Element &&
						event.target.closest("a")
					)
						onOpenChange(false);
				}}
			>
				{network && (
					<Look network={network} onClose={() => onOpenChange(false)} />
				)}
			</DrawerContent>
		</Drawer>
	);
}

function Look({
	network: { project, name, framework },
	onClose,
}: {
	network: NetworkSummary;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const { data, error, refetch } = useQuery(
		networkOverviewQueryOptions(project, name),
	);
	const types = useQuery(getListFrameworkComponentTypesQueryOptions(framework));
	const gone = isApiNotFound(error);
	const links = tabLinks(project, name, null);
	const goneText = (
		<p className="px-3 font-semibold">{t`This network no longer exists.`}</p>
	);

	return (
		<>
			<DrawerHeader>
				<DrawerTitle>{t`Quick look`}</DrawerTitle>
				<DrawerClose
					render={<Button variant="ghost" size="icon" aria-label={t`Close`} />}
				>
					<XIcon />
				</DrawerClose>
			</DrawerHeader>
			<ScrollArea className="min-h-0 flex-1">
				<div className="p-3">
					<div className="px-3 pt-2 pb-1">
						<p
							title={name}
							className="line-clamp-2 text-lg font-semibold wrap-anywhere"
						>
							{name}
						</p>
						{data?.description && (
							<p className="mt-1.5 leading-relaxed text-foreground-secondary">
								{data.description}
							</p>
						)}
					</div>
					<div className="mt-3">
						{gone ? (
							goneText
						) : data && !types.isPending ? (
							<CatchNotFound fallback={() => goneText}>
								<NetworkFacts network={data} newestRun labelColumn />
							</CatchNotFound>
						) : error ? (
							<ReadFailed
								error={error}
								onRetry={() => void refetch()}
								className="px-3"
							/>
						) : (
							<Placeholder />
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
								onClose();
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
		</>
	);
}
