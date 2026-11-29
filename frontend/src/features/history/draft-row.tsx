import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import type { DraftRecord } from "@/features/drafts/record";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount } from "@/features/drafts/utils";
import {
	type RailLanes,
	VersionHistoryRail,
} from "@/features/networks/version-history";
import { cn } from "@/lib/utils";

// `earlier`: the components rest on a version before Current. `split`: the series rest
// on another version than the components, whichever versions those are. `unknown`:
// Current is not known yet.
export type DraftRests = "current" | "earlier" | "split" | "unknown";

const ROW = "flex w-full items-center gap-1.5 ps-2 pe-3.5";

export function DraftRow({
	project,
	name,
	record,
	rests,
	listed,
	lanes,
	picked,
	onPick,
}: {
	project: string;
	name: string;
	record: DraftRecord;
	rests: DraftRests;
	// The base's number where the version list holds it; read otherwise.
	listed: number | undefined;
	lanes: RailLanes;
	picked: boolean;
	onPick: (() => void) | undefined;
}) {
	const { t, i18n } = useLingui();
	const count = changeCount(record);
	const read = useVersionNumber(
		project,
		name,
		listed === undefined ? record.baseVersion : undefined,
	);
	const base = listed ?? read;
	const on = base === undefined ? undefined : i18n.number(base);
	const note =
		rests === "split"
			? t`Needs Re-apply`
			: rests === "current" || rests === "unknown"
				? undefined
				: on === undefined
					? t`Drafted on an earlier version`
					: t`Drafted on v${on}`;
	const word = t`Draft`;
	const changes = t`${plural(count, { one: "# unsaved change", other: "# unsaved changes" })}`;
	const resting = rests === "current" && on !== undefined ? t`on v${on}` : null;
	const pickable = rests === "current" && onPick !== undefined;
	const content = (
		<>
			<VersionHistoryRail
				status="not_run"
				lanes={lanes}
				height={note === undefined ? 36 : 48}
				pick={pickable && picked ? "B" : undefined}
				draftMark
			/>
			{/* The {" "} keep the parts apart for the button's name, as a version row's do. */}
			<span className="min-w-8.5 shrink-0 text-xs font-medium text-warning-text">
				{word}
			</span>{" "}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-sm text-foreground-secondary">
					{changes}
				</span>{" "}
				{note !== undefined && (
					<span className="truncate text-xs text-muted-foreground">{note}</span>
				)}
			</span>{" "}
			<span className="w-13 shrink-0 truncate text-end text-xs text-muted-foreground tabular-nums">
				{resting}
			</span>
		</>
	);
	const height = note === undefined ? "h-9" : "h-12";
	const described = useId();
	return (
		<li className="group/row relative">
			{pickable ? (
				<button
					type="button"
					aria-label={[word, changes, resting]
						.filter((part) => part !== null)
						.join(", ")}
					aria-pressed={picked}
					aria-describedby={picked ? described : undefined}
					onClick={onPick}
					className={cn(
						ROW,
						height,
						"text-start transition-colors group-hover/row:bg-foreground/6",
					)}
				>
					{content}
				</button>
			) : (
				<div className={cn(ROW, height)}>{content}</div>
			)}
			{pickable && picked && (
				<span id={described} hidden>
					{t`Compare`}
				</span>
			)}
		</li>
	);
}
