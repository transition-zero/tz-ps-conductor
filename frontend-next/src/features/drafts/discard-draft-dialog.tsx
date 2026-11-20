import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { DraftChangeList } from "@/features/drafts/draft-change-list";
import { discardDraft } from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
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
						onDone={close}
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
	const record = useDraftRecord(project, name);
	const entries = record?.entries ?? [];
	const changes = plural(changeCount(record), {
		one: "# change",
		other: "# changes",
	});
	const discard = async () => {
		onDiscardingChange(true);
		const stored = await discardDraft(project, name);
		onDiscardingChange(false);
		onDone();
		if (stored) toast.add({ title: t`Draft discarded`, type: "success" });
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Discard the draft?`}</DialogTitle>
				<DialogDescription>
					{t`Your ${changes} to ${name} are lost. The saved version stays as it is.`}
				</DialogDescription>
			</DialogHeader>
			<DraftChangeList
				label={t`Changes to discard`}
				rows={entries.map((entry) => ({ entry }))}
			/>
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
					{t`Discard changes`}
				</Button>
			</DialogFooter>
		</>
	);
}
