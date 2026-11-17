import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
	getListAllNetworksQueryKey,
	listAllNetworks,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { ProjectName } from "@/features/projects/project-name";
import { useProjectLabel } from "@/features/projects/use-project-label";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { CheckIcon, SearchIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

const PAGE_SIZE = 200;
const PLACEHOLDERS = Array.from({ length: 5 }, (_, i) => `network-${i}`);

type Source = { project: string; name: string };

export function CopyNetworkPicker() {
	const open = useNewNetwork((state) => state.dialog === "copy");
	const close = useNewNetwork((state) => state.close);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) close();
			}}
		>
			<DialogContent className="flex flex-col sm:max-w-130">
				<CopyNetworkPickerBody onClose={close} />
			</DialogContent>
		</Dialog>
	);
}

function CopyNetworkPickerBody({ onClose }: { onClose: () => void }) {
	const { t } = useLingui();
	const projectLabel = useProjectLabel();
	const openMakeCopy = useMakeCopy((state) => state.open);
	const [search, setSearch] = useState("");
	const [chosen, setChosen] = useState<Source>();

	const params = { sort: "-updated_at", limit: PAGE_SIZE } as const;
	const networks = useInfiniteQuery({
		queryKey: [...getListAllNetworksQueryKey(params), "pages"],
		queryFn: ({ pageParam, signal }) =>
			listAllNetworks({ ...params, offset: pageParam }, { signal }),
		initialPageParam: 0,
		getNextPageParam: (last) =>
			last.offset + last.items.length < last.total
				? last.offset + last.items.length
				: undefined,
	});
	const {
		hasNextPage,
		isFetchingNextPage,
		isFetchNextPageError,
		fetchNextPage,
	} = networks;
	useEffect(() => {
		if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
			void fetchNextPage();
	}, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

	const query = search.trim();
	const needle = query.toLowerCase();
	const seen = new Set<string>();
	const rows = (
		networks.data?.pages.flatMap((page) => page.items) ?? []
	).filter((row) => {
		const key = `${row.project}/${row.name}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return (
			row.name.toLowerCase().includes(needle) ||
			projectLabel(row.project).toLowerCase().includes(needle)
		);
	});
	const picked = rows.find(
		(row) => row.project === chosen?.project && row.name === chosen?.name,
	);
	const loaded = networks.data !== undefined && !hasNextPage;

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Copy a network`}</DialogTitle>
			</DialogHeader>
			<div className="relative">
				<SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-foreground-secondary" />
				<Input
					type="text"
					autoFocus
					value={search}
					placeholder={t`Search networks`}
					aria-label={t`Search networks`}
					className="h-10 rounded-lg border-transparent bg-background ps-9 focus-visible:border-transparent focus-visible:ring-0"
					onChange={(event) => setSearch(event.target.value)}
				/>
			</div>
			{networks.error && (
				<p role="alert" className="text-destructive">
					{problemOf(networks.error)?.detail ??
						t`Could not load the networks. Try again.`}
				</p>
			)}
			{networks.data !== undefined || !networks.error ? (
				<ScrollArea className="-mt-2 flex max-h-70 min-h-0 flex-col">
					<fieldset
						aria-label={t`Networks`}
						aria-busy={!loaded && !networks.error}
						className="m-0 grid min-w-0 border-0 p-0"
					>
						{networks.data === undefined &&
							PLACEHOLDERS.map((key) => (
								<div key={key} className="flex h-10 items-center px-3">
									<Skeleton className="h-4 w-full bg-secondary" />
								</div>
							))}
						{loaded && query !== "" && rows.length === 0 && (
							<p className="px-3 py-6 text-center text-foreground-secondary">
								{t`No networks match “${search.trim()}”`}
							</p>
						)}
						{rows.map((row) => {
							const selected = row === picked;
							return (
								<button
									key={`${row.project}/${row.name}`}
									type="button"
									aria-pressed={selected}
									className={cn(
										"flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 text-start transition-colors outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
										selected && "bg-accent",
									)}
									onClick={() =>
										setChosen({ project: row.project, name: row.name })
									}
								>
									<span className="min-w-0 flex-1 truncate font-medium">
										{row.name}
									</span>
									<span className="max-w-9/20 shrink-0 truncate text-foreground-secondary">
										<ProjectName name={row.project} />
									</span>
									{selected && <CheckIcon className="size-4 shrink-0" />}
								</button>
							);
						})}
					</fieldset>
				</ScrollArea>
			) : null}
			<DialogFooter>
				<Button type="button" variant="ghost" size="lg" onClick={onClose}>
					{t`Cancel`}
				</Button>
				<Button
					type="button"
					size="lg"
					disabled={!picked}
					onClick={() => {
						if (!picked) return;
						onClose();
						openMakeCopy({ project: picked.project, name: picked.name });
					}}
				>
					{t`Next`}
				</Button>
			</DialogFooter>
		</>
	);
}
