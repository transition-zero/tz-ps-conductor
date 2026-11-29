import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DraftRecord } from "@/features/drafts/record";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount } from "@/features/drafts/utils";
import {
	type RailLanes,
	VersionHistoryRail,
} from "@/features/networks/version-history";
import { cn } from "@/lib/utils";

// `earlier`: the components rest on a version before Current. `split`: the series rest
// on another version than the components, whichever versions those are.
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
	const count = changeCount(record);
	const base = useVersionNumber(project, name, record.baseVersion);
	const on = base === undefined ? undefined : i18n.number(base);
	const compact = i18n.number(count, { notation: "compact" });
	const full = t`${plural(count, { one: "# unsaved change", other: "# unsaved changes" })}`;
	const shown =
		count >= 1000
			? t`${plural(count, { one: `${compact} unsaved change`, other: `${compact} unsaved changes` })}`
			: full;
	const note =
		rests === "split"
			? t`Needs Re-apply`
			: rests === "current"
				? undefined
				: on === undefined
					? t`Drafted on an earlier version`
					: t`Drafted on v${on}`;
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
					draftMark
				/>
				<span className="min-w-8.5 shrink-0 text-xs font-medium text-warning-text">
					{t`Draft`}
				</span>
				<span className="flex min-w-0 flex-1 flex-col">
					<span
						title={shown === full ? undefined : full}
						className="truncate text-sm text-foreground-secondary"
					>
						{shown}
					</span>
					{note !== undefined && (
						<span className="truncate text-xs text-muted-foreground">
							{note}
						</span>
					)}
				</span>
				<span className="w-13 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
					{rests === "current" && on !== undefined ? t`on v${on}` : null}
				</span>
			</div>
		</li>
	);
}
