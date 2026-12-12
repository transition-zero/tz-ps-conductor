import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { WorkflowView } from "@/features/workflows/use-workflow-view";
import { WorkflowReadOnlyBanner } from "@/features/workflows/workflow-read-only-banner";
import { WorkflowRestoreDialog } from "@/features/workflows/workflow-restore-dialog";
import { useRelativeTime } from "@/lib/relative-time";
import { Button } from "@/ui/button";
import { RotateCcwIcon } from "@/ui/icons";

export function WorkflowVersionBanner({
	view,
}: {
	view: Extract<WorkflowView, { kind: "version" }>;
}) {
	const { t, i18n } = useLingui();
	const relative = useRelativeTime();
	const [isAsking, setIsAsking] = useState(false);
	const { stored } = view;
	if (stored === undefined)
		return (
			<WorkflowReadOnlyBanner
				heading={
					view.isError ? t`Viewing an earlier version` : t`Viewing version…`
				}
			/>
		);
	const number = i18n.number(stored.version.version_number);
	const saved = relative(stored.version.created_at);
	const { author } = stored.version;
	return (
		<WorkflowReadOnlyBanner
			heading={t`Viewing version ${number}`}
			detail={
				author === null ? t`Saved ${saved}` : t`Saved ${saved} by ${author}`
			}
		>
			<Button size="sm" onClick={() => setIsAsking(true)}>
				<RotateCcwIcon />
				{t`Restore this version…`}
			</Button>
			<WorkflowRestoreDialog
				open={isAsking}
				onOpenChange={setIsAsking}
				version={stored}
			/>
		</WorkflowReadOnlyBanner>
	);
}
