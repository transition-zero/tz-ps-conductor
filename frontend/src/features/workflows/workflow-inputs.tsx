import { useLingui } from "@lingui/react/macro";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";

export function WorkflowInputs({
	variables,
}: {
	variables: readonly WorkflowVariable[];
}) {
	const { t } = useLingui();
	return (
		<fieldset
			aria-label={t`Inputs`}
			className="inline-flex max-w-4xl flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-border-strong bg-card px-2.5 py-1.5 shadow-xs"
		>
			<span className="text-xs text-foreground-faint">{t`Inputs`}</span>
			{variables.map((variable) => (
				<span key={variable.name} className="inline-flex items-center gap-1">
					<WorkflowValueChip value={variable.name} tone="code" />
					<WorkflowValueChip value={variable.default ?? undefined} />
				</span>
			))}
		</fieldset>
	);
}
