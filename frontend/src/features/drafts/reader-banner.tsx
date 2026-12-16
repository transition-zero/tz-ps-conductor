import { useLingui } from "@lingui/react/macro";
import { useSyncExternalStore } from "react";
import { draftStuck, subscribeDrafts } from "@/features/drafts/store";
import { TakeOverButton } from "@/features/drafts/take-over-button";

export function ReaderBanner({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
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
			<TakeOverButton project={project} name={name} from="header" />
		</div>
	);
}
