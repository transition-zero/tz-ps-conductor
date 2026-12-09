import { useLingui } from "@lingui/react/macro";
import { linkOptions } from "@tanstack/react-router";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import { useId, useState } from "react";
import type { DraftRecord } from "@/features/drafts/record";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { DRAFT_PICK } from "@/features/history/constants";
import { type DraftRests, DraftRow } from "@/features/history/draft-row";
import {
	accentSpan,
	buildHistory,
	type Pair,
	railToDraft,
} from "@/features/history/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { RestoreVersionDialog } from "@/features/networks/restore-version-dialog";
import { VersionHistoryRow } from "@/features/networks/version-history";
import { shortId } from "@/features/runs/utils";
import { Button } from "@/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card";
import { RotateCcwIcon } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

const LOADING_ROWS = ["a", "b", "c", "d", "e", "f", "g"];

function PickState({ count }: { count: number }) {
	const { t } = useLingui();
	const words = [t`Pick two`, t`Pick one more`, t`2 picked`];
	return (
		<span className="flex gap-1 text-sm text-muted-foreground">
			<span aria-hidden>·</span>
			<span>{words[count]}</span>
		</span>
	);
}

export interface PanelDraft {
	project: string;
	name: string;
	record: DraftRecord;
	rests: DraftRests;
	picked: boolean;
	onPick: (() => void) | undefined;
}

export function VersionPanel({
	project,
	name,
	items,
	error,
	onRetry,
	current,
	pair,
	onPick,
	draft,
	onRestored,
}: {
	project: string;
	name: string;
	items: readonly NetworkVersion[] | undefined;
	error: unknown;
	onRetry: () => void;
	current: string | undefined;
	pair: Pair;
	onPick: (id: string) => void;
	draft?: PanelDraft;
	onRestored?: (restored: Pair) => void;
}) {
	const { t, i18n } = useLingui();
	const title = useId();
	const [restoring, setRestoring] = useState<string | null>(null);
	const writes = useDraftAccess() === "writer";
	const history = buildHistory(items ?? [], current);
	const joined = railToDraft(
		history,
		draft?.rests === "current" ? current : undefined,
	);
	const { rows, laneCount } = joined;
	const span = accentSpan(history.rows, pair);
	const drafted =
		draft?.picked === true && joined.base !== -1
			? { lane: joined.lane, accent: true }
			: { lane: joined.lane };
	const picks = [pair.from, pair.to].filter((id) => id !== null).length;

	return (
		<Card
			aria-labelledby={title}
			aria-busy={items === undefined && !error}
			className="w-full shrink-0 lg:min-h-0 lg:w-95"
		>
			<CardHeader className="h-14 justify-start gap-2 px-4">
				<CardTitle id={title} className="text-base">
					{t`Version history`}
				</CardTitle>
				{items !== undefined && <PickState count={picks} />}
			</CardHeader>
			{error ? (
				<CardContent>
					<ReadFailed error={error} onRetry={onRetry} />
				</CardContent>
			) : items === undefined ? (
				<div className="flex flex-col gap-4 px-4 py-3">
					{LOADING_ROWS.map((key) => (
						<div key={key} className="flex h-5 items-center gap-3">
							<Skeleton className="size-3 rounded-full bg-foreground/8" />
							<Skeleton className="h-3 w-6 bg-foreground/8" />
							<Skeleton className="h-3 flex-1 bg-foreground/8" />
							<Skeleton className="h-3 w-16 bg-foreground/8" />
						</div>
					))}
				</div>
			) : (
				<ScrollArea className="min-h-0 flex-1">
					<ScrollArea orientation="horizontal">
						<ol
							aria-label={t`Versions`}
							className="flex flex-col py-1"
							style={{
								width: 0,
								minWidth: `max(100%, ${310 + (laneCount - 1) * 20}px)`,
							}}
						>
							{draft !== undefined && (
								<DraftRow
									{...draft}
									listed={
										items.find(
											(item) => item.version_id === draft.record.baseVersion,
										)?.version_number
									}
									lanes={{
										lane: joined.lane,
										count: laneCount,
										above: [],
										below: joined.base === -1 ? [] : [joined.lane],
										joining: [],
										...(joined.base === -1
											? {}
											: { draft: { ...drafted, below: true } }),
									}}
								/>
							)}
							{rows.map((row, index) => {
								const { version } = row;
								const source = row.restoredFrom;
								const from =
									source === undefined
										? ""
										: "number" in source
											? t`v${i18n.number(source.number)}`
											: shortId(source.id);
								const notes = [
									...(row.overtaken ? [t`overtaken`] : []),
									...(source === undefined ? [] : [t`restored from ${from}`]),
								];
								const shared = {
									version,
									ring:
										version.version_id === current
											? ("current" as const)
											: undefined,
									lanes: {
										lane: row.lane,
										count: laneCount,
										above: row.above,
										below: row.below,
										joining: row.joining,
										...(index > joined.base
											? {}
											: {
													draft: {
														...drafted,
														below: index < joined.base,
													},
												}),
									},
									note: notes.length === 0 ? undefined : notes.join(" · "),
								};
								// The token always means the draft, so a version saved under its
								// spelling cannot be picked; its row opens it instead.
								if (version.version_id === DRAFT_PICK) {
									return (
										<VersionHistoryRow
											key={version.version_id}
											{...shared}
											link={
												version.version_id === current
													? linkOptions({
															to: "/projects/$project/networks/$name",
															params: { project, name },
														})
													: linkOptions({
															to: "/projects/$project/networks/$name/versions/$version",
															params: { project, name, version: DRAFT_PICK },
														})
											}
										/>
									);
								}
								const restorable = writes && version.version_id !== current;
								return (
									<VersionHistoryRow
										key={version.version_id}
										{...shared}
										action={
											restorable ? (
												<Button
													variant="outline"
													size="xs"
													aria-label={t`Restore v${i18n.number(version.version_number)}, ${version.title}`}
													onClick={() => setRestoring(version.version_id)}
												>
													<RotateCcwIcon />
													{t`Restore`}
												</Button>
											) : undefined
										}
										pick={
											version.version_id === pair.from
												? "A"
												: version.version_id === pair.to
													? "B"
													: undefined
										}
										accentTop={
											span !== null && index > span[0] && index <= span[1]
										}
										accentBottom={
											span !== null && index >= span[0] && index < span[1]
										}
										onPick={() => onPick(version.version_id)}
									/>
								);
							})}
						</ol>
					</ScrollArea>
				</ScrollArea>
			)}
			<RestoreVersionDialog
				target={
					restoring === null ? null : { project, name, version: restoring }
				}
				onClose={() => setRestoring(null)}
				onRestored={(written) =>
					onRestored?.({ from: restoring, to: written.version_id })
				}
			/>
		</Card>
	);
}
