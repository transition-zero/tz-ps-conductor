import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { WorkflowView } from "@/features/workflows/use-workflow-view";
import { WorkflowReadOnlyBanner } from "@/features/workflows/workflow-read-only-banner";
import { useRelativeTime } from "@/lib/relative-time";

export function WorkflowVersionBanner({
	view,
	restore,
}: {
	view: Extract<WorkflowView, { kind: "version" }>;
	restore?: ReactNode;
}) {
	const { t, i18n } = useLingui();
	const relative = useRelativeTime();
	const { stored } = view;
	if (stored === undefined)
		return <WorkflowReadOnlyBanner heading={t`Viewing version…`} />;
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
			{restore}
		</WorkflowReadOnlyBanner>
	);
}
