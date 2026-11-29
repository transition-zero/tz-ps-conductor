import { useLingui } from "@lingui/react/macro";
import { useState, useSyncExternalStore } from "react";
import { takeOverDraft } from "@/features/drafts/draft-lock";
import { draftStuck, subscribeDrafts } from "@/features/drafts/store";
import { Button } from "@/ui/button";

export function ReaderBanner({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const [taking, setTaking] = useState(false);
	const stuck = useSyncExternalStore(subscribeDrafts, () =>
		draftStuck(project, name),
	);
	return (
		<div className="flex shrink-0 items-center gap-2 text-sm">
			<span className="text-foreground-secondary">
				{stuck
					? t`This tab could not start editing`
					: t`Editing in another tab`}
			</span>
			<Button
				variant="outline"
				disabled={taking}
				onClick={() => {
					setTaking(true);
					void takeOverDraft(project, name).finally(() => setTaking(false));
				}}
			>
				{t`Take over`}
			</Button>
		</div>
	);
}
