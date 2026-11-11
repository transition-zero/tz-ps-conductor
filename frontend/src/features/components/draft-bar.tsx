import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	getGetNetworkQueryOptions,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { cn } from "cn";
import { useEffect, useState } from "react";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { changedSeries, invalidCells } from "#/features/series/series-draft";
import { seriesGroups } from "#/features/series/series-draft-save";
import { findVersion } from "#/features/versions/version-label";
import { plural } from "#/lib/format-number";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { changesLabel } from "./change-list";
import type { BatchRefusal } from "./draft/batch-problem";
import { typeCounts } from "./draft/draft";
import { restsOn, seriesPart } from "./draft/record";
import { useDraftRecord } from "./draft/store";
import { type DraftDialog, DraftDialogs } from "./draft-dialogs";
import { typeMaps, typeNameOf } from "./type-label";
import { UndoButton, type UndoHistory } from "./undo-history";

export function draftLabel(changes: number, series: number): string {
	return [
		changes > 0 ? changesLabel(changes) : undefined,
		series > 0 ? `${plural(series, "series", "series")} changed` : undefined,
	]
		.filter((part) => part !== undefined)
		.join(" · ");
}

export function DraftBar({
	project,
	network,
	onRefused,
	onGoTo,
	history,
}: {
	project: string;
	network: string;
	onRefused: (refusals: BatchRefusal[]) => void;
	onGoTo: (refusal: BatchRefusal) => void;
	history?: UndoHistory;
}) {
	const draft = useDraftRecord(project, network);
	const [open, setOpen] = useState<DraftDialog>();
	const queryClient = useQueryClient();
	const current = useQuery(getGetNetworkQueryOptions(project, network)).data;
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	const framework = current?.framework;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	});
	const target = current?.version_id ?? undefined;
	const stale =
		draft !== undefined && target !== undefined && !restsOn(draft, target);
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(project, network),
		enabled: stale,
	});
	const numberOf = (id: string | undefined) =>
		findVersion(versions.data?.items, id)?.version_number;
	const targetNumber = numberOf(target);
	const listed = versions.data !== undefined;
	useEffect(() => {
		if (stale && listed && targetNumber === undefined) {
			void queryClient.invalidateQueries({
				queryKey: getListNetworkVersionsQueryKey(project, network),
			});
		}
	}, [stale, listed, targetNumber, queryClient, project, network]);
	// The bar stays mounted while it renders nothing, so a dialog left open when the
	// draft emptied would reopen on the next edit.
	useEffect(() => {
		if (draft === undefined) {
			setOpen(undefined);
		}
	}, [draft]);
	if (draft === undefined) {
		return null;
	}
	const baseNumber = numberOf(draft.baseVersion);
	const ready = framework !== undefined && types.data !== undefined;
	const maps = typeMaps(types.data?.items ?? []);
	const series = seriesPart(draft);
	const byType = [
		...[...typeCounts(draft)].map(
			([type, count]) => `${typeNameOf(maps.names, type)} ×${count}`,
		),
		...seriesGroups(series).map(
			(group) =>
				`${typeNameOf(maps.names, group.type)} ${group.attribute} ×${group.components.length}`,
		),
	].join(" · ");
	const seriesCount = changedSeries(series).length;
	const count = draft.entries.length + seriesCount;

	const onto = !isHistoryKept
		? " on the current version"
		: targetNumber === undefined
			? ""
			: ` on v${targetNumber}`;
	return (
		<section
			aria-label="Draft"
			className={cn(
				"flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-2.5 text-sm",
				stale
					? "border-destructive/40 bg-destructive/10"
					: "border-warning-accent/40 bg-warning-accent/10",
			)}
		>
			{stale ? (
				<>
					<Badge
						variant="destructive"
						className="font-semibold text-[11px] tracking-wide"
					>
						STALE
					</Badge>
					<span className="font-medium">
						{network} changed
						{targetNumber === undefined || !isHistoryKept
							? ""
							: ` to v${targetNumber}`}{" "}
						while you edited
					</span>
					<span className="text-muted-foreground">
						Your {count === 1 ? "change was" : `${count} changes were`} drafted
						on{" "}
						{baseNumber === undefined ? "an earlier version" : `v${baseNumber}`}
						.
					</span>
				</>
			) : (
				<>
					<Badge className="border-warning-accent/50 bg-warning-accent/10 font-semibold text-[11px] text-warning tracking-wide">
						DRAFT
					</Badge>
					<span className="font-medium">
						{draftLabel(draft.entries.length, seriesCount)}
					</span>
					<span className="text-muted-foreground">
						{byType} — runs and results use the last saved version
					</span>
				</>
			)}
			<div className="ms-auto flex items-center gap-2">
				{history !== undefined && <UndoButton history={history} />}
				<Button variant="outline" size="sm" onClick={() => setOpen("discard")}>
					Discard
				</Button>
				<Button
					size="sm"
					disabled={!ready || (!stale && invalidCells(series) > 0)}
					onClick={() => setOpen(stale ? "rebase" : "save")}
				>
					{stale ? `Re-apply${onto}…` : "Save version…"}
				</Button>
			</div>
			<DraftDialogs
				project={project}
				network={network}
				framework={framework ?? ""}
				draft={draft}
				types={maps}
				open={ready || open === "discard" ? open : undefined}
				onOpenChange={setOpen}
				onRefused={onRefused}
				onGoTo={onGoTo}
			/>
		</section>
	);
}
