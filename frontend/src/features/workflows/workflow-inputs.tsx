import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import {
	EMPTY_VALUE_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import {
	hasDefault,
	setVariables,
	withRequiredFirst,
} from "@/features/workflows/form";
import { variableType } from "@/features/workflows/scope";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatValue } from "@/features/workflows/values";
import { WorkflowAddInput } from "@/features/workflows/workflow-add-input";
import { WorkflowInputName } from "@/features/workflows/workflow-input-name";
import { WorkflowNetworkChoice } from "@/features/workflows/workflow-network-choice";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";

const NO_SCOPE = { outputs: [] };

// An Enum's values are not listed, so its default is typed as text.
const defaultType = (variable: WorkflowVariable): WorkflowStepValueType => {
	const type = variableType(variable);
	return type.kind === "enum" ? { ...type, kind: "string" } : type;
};

export function WorkflowInputs({
	variables,
}: {
	variables: readonly WorkflowVariable[];
}) {
	const { t } = useLingui();
	const { edit, form, isReadOnly } = useWorkflowEditing();
	const isEditable = form !== null && !isReadOnly;
	// A form written as code may hold a name twice.
	const seen = new Map<string, number>();
	const keys = variables.map((variable) => {
		const count = seen.get(variable.name) ?? 0;
		seen.set(variable.name, count + 1);
		return `${variable.name}#${count}`;
	});
	const change = (
		index: number,
		update: (variable: WorkflowVariable) => WorkflowVariable,
	) => {
		const name = variables[index]?.name;
		edit(
			(current) =>
				setVariables(current, (held) =>
					withRequiredFirst(
						held.map((variable, at) =>
							at === index ? update(variable) : variable,
						),
					),
				),
			name === undefined || (seen.get(name) ?? 0) > 1
				? undefined
				: `input:${name}:default`,
		);
	};
	const withDefault = (
		variable: WorkflowVariable,
		value: WorkflowValue | undefined,
	) => {
		const { default: _, ...rest } = variable;
		return value === undefined ? rest : { ...rest, default: value };
	};
	return (
		<fieldset
			aria-label={t`Inputs`}
			data-slot="workflow-inputs"
			className="inline-flex max-w-4xl flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-border-strong bg-card px-2.5 py-1.5 shadow-xs"
		>
			<span className="text-xs text-foreground-faint">{t`Inputs`}</span>
			{variables.map((variable, index) =>
				!isEditable ? (
					<span key={variable.name} className="inline-flex items-center gap-1">
						<WorkflowValueChip value={variable.name} tone="code" />
						<WorkflowValueChip value={variable.default} />
					</span>
				) : (
					<span key={keys[index]} className="inline-flex items-center gap-1">
						<WorkflowInputName variable={variable} index={index} />
						{variable.type === "NetworkRef" ? (
							<WorkflowNetworkChoice
								label={t`Default of ${variable.name}`}
								withInputs={false}
								onPickNetwork={(network) =>
									change(index, (held) => ({
										...withDefault(held, {
											project: network.project,
											name: network.name,
										}),
										framework: network.framework,
									}))
								}
								className={cn(
									VALUE_CHIP_CLASS,
									!hasDefault(variable) && EMPTY_VALUE_CHIP_CLASS,
								)}
							>
								{hasDefault(variable)
									? formatValue(variable.default)
									: t`no default`}
							</WorkflowNetworkChoice>
						) : (
							<WorkflowValueControl
								type={defaultType(variable)}
								value={variable.default}
								scope={NO_SCOPE}
								label={t`Default of ${variable.name}`}
								placeholder={t`no default`}
								isFixed
								onChange={(value) =>
									change(index, (held) => withDefault(held, value))
								}
							/>
						)}
						{hasDefault(variable) &&
							(variable.type === "NetworkRef" ||
								variable.type === "bool" ||
								variable.default === null) && (
								<Button
									variant="ghost"
									size="icon-xs"
									aria-label={t`No default for ${variable.name}`}
									onClick={() =>
										change(index, (held) => withDefault(held, undefined))
									}
								>
									<XIcon />
								</Button>
							)}
					</span>
				),
			)}
			{isEditable && <WorkflowAddInput />}
		</fieldset>
	);
}
