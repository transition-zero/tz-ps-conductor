import { useLingui } from "@lingui/react/macro";

/** The strip over a workflow that defines or calls a function, which opens read-only. */
export function WorkflowFunctionsBanner() {
	const { t } = useLingui();
	return (
		<div
			role="status"
			className="flex shrink-0 items-center gap-3 border-b border-brand-line bg-brand-soft px-3.5 py-2 text-sm"
		>
			<span className="font-medium">{t`This workflow has functions, so it opens read-only.`}</span>
			<span className="min-w-0 truncate text-foreground-secondary">
				{t`Functions are edited in code for now.`}
			</span>
		</div>
	);
}
