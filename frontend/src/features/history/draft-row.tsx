import { useLingui } from "@lingui/react/macro";
import type { DraftRecord } from "@/features/drafts/record";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount, changesWords } from "@/features/drafts/utils";
import {
	type RailLanes,
	VersionHistoryRail,
} from "@/features/networks/version-history";
import { cn } from "@/lib/utils";

// `earlier`: the components rest on a version before Current. `split`: they rest on
// Current but the series rest on another.
export type DraftRests = "current" | "earlier" | "split";

export function DraftRow({
	project,
	name,
	record,
	rests,
	lanes,
}: {
	project: string;
	name: string;
	record: DraftRecord;
	rests: DraftRests;
	lanes: RailLanes;
}) {
	const { t, i18n } = useLingui();
	const base = record.baseVersion;
	const drafted = useVersionNumber(
		project,
		name,
		rests === "earlier" ? base : undefined,
	);
	const note =
		rests === "current"
			? undefined
			: rests === "split"
				? t`Needs Re-apply`
				: drafted === undefined
					? t`Drafted on an earlier version`
					: t`Drafted on v${i18n.number(drafted)}`;
	return (
		<li className="relative">
			<div
				className={cn(
					"flex w-full items-center gap-1.5 ps-2 pe-3.5",
					note === undefined ? "h-9" : "h-12",
				)}
			>
				<VersionHistoryRail
					status="not_run"
					label={t`Draft`}
					lanes={lanes}
					height={note === undefined ? 36 : 48}
				/>
				<span aria-hidden className="min-w-8.5 shrink-0" />
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="truncate text-sm text-foreground">{t`Draft`}</span>
					{note !== undefined && (
						<span className="truncate text-xs text-muted-foreground">
							{note}
						</span>
					)}
				</span>
				<span className="shrink-0 text-end text-xs text-muted-foreground tabular-nums">
					{changesWords(i18n, changeCount(record)).short}
				</span>
			</div>
		</li>
	);
}
