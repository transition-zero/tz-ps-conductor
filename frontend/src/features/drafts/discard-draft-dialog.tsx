import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useParams } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { DraftChangeList } from "@/features/drafts/draft-change-list";
import { seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import {
	discardDraft,
	draftKey,
	draftRevision,
	subscribeDrafts,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { track } from "@/features/product-tips/track";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { toast } from "@/ui/toast";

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
	const { t } = useLingui();
	const [outcome, setOutcome] = useState<WriteOutcome>();
	const record = useDraftRecord(project, name);
	const revision = useSyncExternalStore(subscribeDrafts, () =>
		draftRevision(project, name),
	);
	const entries = [...(record?.entries ?? []), ...(record?.constraints ?? [])];
	const series = changedSeries(seriesPart(record));
	const count = changeCount(record);
	useEffect(() => {
		if (count === 0 && !discarding) onDone();
	}, [count, discarding, onDone]);
	const lost = t`${plural(count, {
		one: `Your # change to ${name} is lost.`,
		other: `Your # changes to ${name} are lost.`,
	})}`;
	const discard = async () => {
		onDiscardingChange(true);
		const settled = await discardDraft(project, name, revision);
		onDiscardingChange(false);
		setOutcome(settled);
		if (settled !== "stored") return;
		useDiscardDraft.getState().discarded(draftKey(project, name));
		track("draft_discarded");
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
			<DraftChangeList
				project={project}
				name={name}
				label={t`Changes to discard`}
				rows={entries.map((entry) => ({ entry }))}
				series={{ label: t`Series to discard`, rows: series }}
			/>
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
