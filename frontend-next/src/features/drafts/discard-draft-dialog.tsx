import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useParams } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { DraftEntry } from "@/features/drafts/draft";
import { seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import {
	discardDraft,
	draftRevision,
	subscribeDrafts,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { typeLabel, typeSingularLabel } from "@/features/networks/utils";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { ScrollArea } from "@/ui/scroll-area";
import { toast } from "@/ui/toast";

// The grid's own words for a curve, so both share one message.
const curve = (points: number) =>
	plural(points, { one: "Curve · # point", other: "Curve · # points" });

export function DiscardDraftDialog() {
	const network = useDiscardDraft((state) => state.network);
	const close = useDiscardDraft((state) => state.close);
	const [discarding, setDiscarding] = useState(false);
	const page = useParams({ strict: false });
	// The shell stays mounted, so Back can leave the network the draft belongs to.
	const elsewhere =
		network !== null &&
		(network.project !== page.project ||
			network.name !== page.name ||
			page.version !== undefined);
	useEffect(() => {
		if (elsewhere && !discarding) close();
	}, [elsewhere, discarding, close]);
	useEffect(() => () => close(), [close]);
	return (
		<Dialog
			open={network !== null}
			onOpenChange={(next) => {
				if (!next && !discarding) close();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!discarding}>
				{network && (
					<DiscardDraftDialogBody
						project={network.project}
						name={network.name}
						discarding={discarding}
						onDiscardingChange={setDiscarding}
						onDone={() => close(network)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function DiscardDraftDialogBody({
	project,
	name,
	discarding,
	onDiscardingChange,
	onDone,
}: {
	project: string;
	name: string;
	discarding: boolean;
	onDiscardingChange: (discarding: boolean) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const [outcome, setOutcome] = useState<WriteOutcome>();
	const record = useDraftRecord(project, name);
	const revision = useSyncExternalStore(subscribeDrafts, () =>
		draftRevision(project, name),
	);
	const entries = record?.entries ?? [];
	const series = changedSeries(seriesPart(record));
	const count = changeCount(record);
	useEffect(() => {
		if (count === 0 && !discarding) onDone();
	}, [count, discarding, onDone]);
	const lost = t`${plural(count, {
		one: `Your # change to ${name} is lost.`,
		other: `Your # changes to ${name} are lost.`,
	})}`;
	const shown = (value: unknown) =>
		value === null || value === undefined || value === ""
			? t`empty`
			: typeof value === "number"
				? shownNumber(i18n, value)
				: typeof value === "boolean"
					? value
						? t`True`
						: t`False`
					: typeof value === "object"
						? curve(Object.keys(value).length)
						: String(value);
	const detail = (entry: DraftEntry) => {
		if (entry.op === "create") return t`Added`;
		if (entry.op === "delete") return t`Removed`;
		const fields = Object.keys(entry.patch);
		const [only] = fields;
		if (fields.length === 1 && only !== undefined) {
			const before = shown(entry.before[only]);
			const after = shown(entry.patch[only]);
			return t`${only}: ${before} → ${after}`;
		}
		const listed = fields.slice(0, 3).join(", ");
		return fields.length > 3
			? t`${plural(fields.length, {
					one: `# field: ${listed}…`,
					other: `# fields: ${listed}…`,
				})}`
			: t`${plural(fields.length, {
					one: `# field: ${listed}`,
					other: `# fields: ${listed}`,
				})}`;
	};
	const discard = async () => {
		onDiscardingChange(true);
		const settled = await discardDraft(project, name, revision);
		onDiscardingChange(false);
		setOutcome(settled);
		if (settled !== "stored") return;
		onDone();
		toast.add({ title: t`Draft discarded`, type: "success" });
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Discard the draft?`}</DialogTitle>
				<DialogDescription>
					{lost} {t`The saved version stays as it is.`}
				</DialogDescription>
			</DialogHeader>
			<ScrollArea className="max-h-80 min-h-0 rounded-xl border">
				{entries.length > 0 && (
					<ul aria-label={t`Changes to discard`} className="divide-y">
						{entries.map((entry) => (
							<DiscardDraftDialogRow
								key={`${entry.op}/${entry.type}/${entry.name}`}
								type={entry.type}
								name={entry.name}
								detail={detail(entry)}
								removed={entry.op === "delete"}
							/>
						))}
					</ul>
				)}
				{series.length > 0 && (
					<ul
						aria-label={t`Series to discard`}
						className={cn("divide-y", entries.length > 0 && "border-t")}
					>
						{series.map((each) => (
							<DiscardDraftDialogRow
								key={JSON.stringify([
									each.type,
									each.attribute,
									each.component,
								])}
								type={each.type}
								name={each.component}
								detail={each.attribute}
							/>
						))}
					</ul>
				)}
			</ScrollArea>
			{outcome !== undefined && outcome !== "stored" && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{outcome === "changed"
						? t`The draft has changed. Check the changes, then discard again.`
						: t`The draft could not be discarded. It is still in this browser.`}
				</p>
			)}
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={discarding}
					onClick={onDone}
				>
					{t`Keep editing`}
				</Button>
				<Button
					type="button"
					variant="destructive"
					size="lg"
					disabled={discarding}
					onClick={() => void discard()}
				>
					{outcome === "refused" ? t`Try again` : t`Discard changes`}
				</Button>
			</DialogFooter>
		</>
	);
}

function DiscardDraftDialogRow({
	type,
	name,
	detail,
	removed = false,
}: {
	type: string;
	name: string;
	detail: string;
	removed?: boolean;
}) {
	return (
		<li className="flex items-center gap-3 px-3 py-2">
			<span className="w-23 shrink-0 truncate text-xs text-muted-foreground">
				{typeSingularLabel(type) ?? typeLabel(type)}
			</span>
			<span className="min-w-0 flex-1">
				<span
					className={cn(
						"block truncate text-sm text-foreground",
						removed && "line-through",
					)}
				>
					{name}
				</span>
				<span className="block truncate text-xs text-muted-foreground tabular-nums">
					{detail}
				</span>
			</span>
		</li>
	);
}
