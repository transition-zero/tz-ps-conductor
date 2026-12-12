import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { type ReactNode, useId } from "react";
import {
	findNode,
	type IdNode,
	listFinishedWhen,
} from "@/features/workflows/form";
import {
	findInputParameter,
	findStep,
	readInputValue,
	readKeyword,
	stepLabel,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import {
	formatReference,
	formatValue,
	readChange,
	readReference,
} from "@/features/workflows/values";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Textarea } from "@/ui/textarea";

const words = (name: string) => {
	const spaced = name.replaceAll("_", " ");
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

function Field({
	label,
	value,
	placeholder,
	isCode,
}: {
	label: string;
	value: string;
	placeholder?: string;
	isCode?: boolean;
}) {
	const id = useId();
	return (
		<div className="grid gap-1.5">
			<Label htmlFor={id}>{label}</Label>
			{value.includes("\n") ? (
				<Textarea
					id={id}
					readOnly
					value={value}
					className={isCode ? "font-mono" : undefined}
				/>
			) : (
				<Input
					id={id}
					readOnly
					value={value}
					placeholder={placeholder}
					className={isCode ? "font-mono" : undefined}
				/>
			)}
		</div>
	);
}

const isCode = (value: unknown) => readReference(value) !== undefined;

/** The selected node, read only: what it is, then every value it holds as a field. */
export function WorkflowStepPane({
	form,
	selected,
}: {
	form: WorkflowForm | null;
	selected: string | undefined;
}) {
	const { t, i18n } = useLingui();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const node: IdNode | undefined =
		form === null || selected === undefined
			? undefined
			: findNode(form, selected);
	if (node === undefined)
		return (
			<p className="p-4 text-sm text-muted-foreground">{t`Select a step.`}</p>
		);
	const heading = (label: string) => (
		<h2 className="flex items-baseline gap-2 text-base font-semibold">
			{label}
			<span className="font-mono text-sm font-normal text-foreground-faint">
				{node.id}
			</span>
		</h2>
	);
	const field = (label: string, value: WorkflowValue | undefined) => (
		<Field
			key={label}
			label={label}
			value={formatValue(value)}
			isCode={isCode(value)}
		/>
	);
	if (node.kind !== "step") {
		let fields: ReactNode[];
		if (node.kind === "loop_until") {
			const tests = listFinishedWhen(node);
			const isNumbered = tests.length > 1;
			fields = [
				...tests.flatMap((test, index) => {
					const n = i18n.number(index + 1);
					return [
						field(
							isNumbered ? t`Finished when (${n})` : t`Finished when`,
							test.condition ?? undefined,
						),
						field(isNumbered ? t`Gives (${n})` : t`Gives`, test.value),
					];
				}),
				field(t`At most`, node.max_passes ?? undefined),
				field(
					t`At the limit`,
					node.on_limit === "stop" ? t`stop` : t`carry on`,
				),
			];
		} else if (node.kind === "for_each") {
			fields = [
				...(node.start != null ? [field(t`Starting from`, node.start)] : []),
				field(t`Items`, node.items ?? undefined),
			];
		} else fields = [field(t`Condition`, node.condition ?? undefined)];
		const labels = {
			loop_until: t`Loop until`,
			for_each: t`For each`,
			condition: t`If`,
		};
		return (
			<div className="grid gap-4 p-4">
				{heading(labels[node.kind])}
				{fields}
			</div>
		);
	}
	const step = findStep(steps, node.step);
	const keywords = node.keywords ?? {};
	const raw = (names: (name: string) => boolean) =>
		Object.entries(keywords)
			.filter(([name]) => names(name))
			.map(([name, value]) => field(name, value));
	if (step === undefined)
		return (
			<div className="grid gap-4 p-4">
				{heading(node.step)}
				{node.input !== undefined && field(t`Input`, node.input)}
				{raw(() => true)}
			</div>
		);
	const input = findInputParameter(step);
	const declared = new Set(step.parameters.map((parameter) => parameter.name));
	const takesChanges = step.parameters.some(
		(parameter) => parameter.type.kind === "attribute_changes",
	);
	const operations = {
		$set: (operand: string) => t`set to ${operand}`,
		$add: (operand: string) => t`add ${operand}`,
		$scale: (operand: string) => t`scale by ${operand}`,
	};
	return (
		<div className="grid gap-4 p-4">
			<div className="grid gap-1">
				{heading(stepLabel(step))}
				<span className="font-mono text-xs text-foreground-secondary">
					{node.step}
				</span>
			</div>
			{step.description !== null && (
				<p className="text-sm text-foreground-secondary">{step.description}</p>
			)}
			{step.parameters.flatMap((parameter) => {
				if (parameter.type.kind === "attribute_changes")
					return Object.entries(keywords)
						.filter(([name]) => !declared.has(name))
						.map(([name, value]) => {
							const change = readChange(value);
							return (
								<Field
									key={`change:${name}`}
									label={name}
									value={
										change === undefined
											? formatValue(value)
											: operations[change.operation](
													formatValue(change.operand),
												)
									}
								/>
							);
						});
				const isInput = parameter === input;
				const value = isInput
					? readInputValue(node, parameter)
					: readKeyword(node, parameter.name);
				const reference = readReference(value);
				const label =
					isInput && reference !== undefined
						? t`${words(parameter.name)} · reads ${formatReference(reference)}`
						: words(parameter.name);
				const fallback = formatValue(parameter.default);
				return [
					<Field
						key={parameter.name}
						label={label}
						value={value === "" ? '""' : formatValue(value)}
						placeholder={
							value !== undefined || fallback === "" ? undefined : fallback
						}
						isCode={reference !== undefined || value === ""}
					/>,
				];
			})}
			{!takesChanges && raw((name) => !declared.has(name))}
		</div>
	);
}
