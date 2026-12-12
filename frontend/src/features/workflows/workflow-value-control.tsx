import { useLingui } from "@lingui/react/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	EMPTY_VALUE_CHIP_CLASS,
	INPUT_STEMS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { setVariables } from "@/features/workflows/form";
import type { Scope } from "@/features/workflows/scope";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { nextInputName } from "@/features/workflows/utils";
import { controlFor } from "@/features/workflows/value-control";
import {
	buildReferenceValue,
	formatValue,
	readReference,
} from "@/features/workflows/values";
import { WorkflowNetworkChoice } from "@/features/workflows/workflow-network-choice";
import { WorkflowReferenceChip } from "@/features/workflows/workflow-reference-chip";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import { WorkflowValuePopover } from "@/features/workflows/workflow-value-popover";
import { cn } from "@/lib/utils";
import { Link2Icon } from "@/ui/icons";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

export type WorkflowValueChange = (
	value: WorkflowValue | undefined,
	// Another change of the form, made in the same undo step.
	alsoChange?: (form: WorkflowForm) => WorkflowForm,
) => void;

export interface WorkflowValueControlProps {
	type: WorkflowStepValueType;
	value: WorkflowValue | undefined;
	onChange: WorkflowValueChange;
	scope: Scope;
	label: string;
	placeholder?: string;
	// A value that may read nothing, as an input's default.
	isFixed?: boolean;
	// A project's network picked for a step becomes a network input, which a run pins.
	pinsNetwork?: boolean;
	tone?: "plain" | "code";
}

const isNetworkReference = (
	value: unknown,
): value is { project: string; name: string } =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as { name?: unknown }).name === "string" &&
	typeof (value as { project?: unknown }).project === "string";

/** One value of a step's sentence, edited in place by the control its type calls for. */
export function WorkflowValueControl(props: WorkflowValueControlProps) {
	const { t } = useLingui();
	const { type, value, onChange, scope, label, isFixed = false } = props;
	const reference = readReference(value);
	const kind = controlFor(type, value);
	const hasFixedControl = type.kind !== "network";
	if (reference !== undefined)
		return (
			<WorkflowReferenceChip
				reference={reference}
				wants={type}
				scope={scope}
				label={label}
				onPick={(next) => onChange(buildReferenceValue(next))}
				onClear={hasFixedControl ? () => onChange(undefined) : undefined}
			/>
		);
	if (kind === "reference")
		return (
			<WorkflowReferenceMenu
				scope={scope}
				wants={type}
				label={t`Choose what ${label} reads`}
				onPick={(next) => onChange(buildReferenceValue(next))}
				className={cn(VALUE_CHIP_CLASS, EMPTY_VALUE_CHIP_CLASS)}
			>
				{props.placeholder ?? t`choose`}
			</WorkflowReferenceMenu>
		);
	const fixed = <WorkflowFixedControl {...props} />;
	if (isFixed) return fixed;
	return (
		<span className="group/value inline-flex items-center">
			{fixed}
			<WorkflowReferenceMenu
				scope={scope}
				wants={type}
				label={t`Read ${label} from…`}
				onPick={(next) => onChange(buildReferenceValue(next))}
				className="grid h-4 w-0 place-items-center overflow-hidden rounded-sm text-foreground-faint opacity-0 transition-all duration-150 group-focus-within/value:ms-0.5 group-focus-within/value:w-4 group-focus-within/value:opacity-100 group-hover/value:ms-0.5 group-hover/value:w-4 group-hover/value:opacity-100 hover:text-foreground focus-visible:w-4 focus-visible:opacity-100 aria-expanded:w-4 aria-expanded:opacity-100 motion-reduce:transition-none"
			>
				<Link2Icon aria-hidden className="size-3" />
			</WorkflowReferenceMenu>
		</span>
	);
}

function WorkflowFixedControl({
	type,
	value,
	onChange,
	label,
	placeholder,
	pinsNetwork = false,
	tone = "plain",
}: WorkflowValueControlProps) {
	const { t } = useLingui();
	const { form } = useWorkflowEditing();
	const isEmpty = value === undefined;
	const chip = cn(
		VALUE_CHIP_CLASS,
		tone === "code" && "font-mono",
		isEmpty && EMPTY_VALUE_CHIP_CLASS,
	);
	const shown = isEmpty ? (placeholder ?? t`no value`) : formatValue(value);
	switch (controlFor(type, value)) {
		case "number":
			return (
				<WorkflowValuePopover<number>
					label={label}
					text={typeof value === "number" ? String(value) : ""}
					inputMode={type.kind === "integer" ? "numeric" : "decimal"}
					read={(text) => {
						if (text.trim() === "") return { ok: true, value: undefined };
						const number = Number(text);
						if (!Number.isFinite(number))
							return { ok: false, problem: t`Enter a number.` };
						return {
							ok: true,
							value: type.kind === "integer" ? Math.trunc(number) : number,
						};
					}}
					onCommit={(next) => onChange(next)}
					className={chip}
				>
					{shown}
				</WorkflowValuePopover>
			);
		case "text":
			return (
				<WorkflowValuePopover<string>
					label={label}
					text={typeof value === "string" ? value : ""}
					isCode={tone === "code"}
					read={(text) => ({ ok: true, value: text === "" ? undefined : text })}
					onCommit={(next) => onChange(next)}
					className={chip}
				>
					{shown}
				</WorkflowValuePopover>
			);
		case "choice":
		case "boolean": {
			const choices =
				type.kind === "boolean"
					? [
							{ key: "yes", label: t`yes`, value: true },
							{ key: "no", label: t`no`, value: false },
						]
					: (type.allowed_values ?? []).map((choice) => ({
							key: choice,
							label: choice,
							value: choice,
						}));
			const chosen = choices.find((choice) => choice.value === value);
			return (
				<Select
					value={chosen?.key ?? null}
					onValueChange={(key) =>
						onChange(choices.find((choice) => choice.key === key)?.value)
					}
				>
					<SelectTrigger
						aria-label={label}
						className={cn(chip, "data-[size=default]:h-auto gap-1 pe-1")}
					>
						{chosen?.label ?? shown}
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false} align="start">
						{choices.map((choice) => (
							<SelectItem key={choice.key} value={choice.key}>
								{choice.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			);
		}
		case "network_ref":
			return (
				<WorkflowNetworkChoice
					label={label}
					withInputs={pinsNetwork}
					onPickInput={(name) => onChange({ $var: name })}
					onPickNetwork={(network) => {
						const picked = { project: network.project, name: network.name };
						if (!pinsNetwork) return onChange(picked);
						const held = form?.variables.find(
							(variable) =>
								variable.type === "NetworkRef" &&
								isNetworkReference(variable.default) &&
								variable.default.project === picked.project &&
								variable.default.name === picked.name,
						);
						if (held !== undefined) return onChange({ $var: held.name });
						const name = nextInputName(
							form?.variables ?? [],
							INPUT_STEMS.network,
						);
						onChange({ $var: name }, (current) =>
							setVariables(current, (variables) => [
								...variables,
								{
									name,
									type: "NetworkRef",
									framework: network.framework,
									default: picked,
								},
							]),
						);
					}}
					className={chip}
				>
					{shown}
				</WorkflowNetworkChoice>
			);
		default:
			return (
				<WorkflowValueChip value={value} fallback={placeholder} tone={tone} />
			);
	}
}
