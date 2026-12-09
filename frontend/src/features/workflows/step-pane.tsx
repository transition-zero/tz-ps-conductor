import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useEffect, useState } from "react";
import {
	findNode,
	removeNode,
	setArgument,
	updateNode,
} from "@/features/workflows/form";
import { findPassPlace } from "@/features/workflows/place";
import { StepId } from "@/features/workflows/step-id";
import { findInputParameter, stepLabel } from "@/features/workflows/steps";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { ValueControl } from "@/features/workflows/value-control";
import { isValueObject, readReference } from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Trash2Icon } from "@/ui/icons";
import { Textarea } from "@/ui/textarea";

// A mapping of plain values takes rows; one holding anything else stays JSON.
function isPlainMapping(value: unknown): boolean {
	return (
		value == null ||
		(isValueObject(value) &&
			readReference(value) === undefined &&
			Object.values(value).every((held) =>
				["string", "number", "boolean"].includes(typeof held),
			))
	);
}

const IN_SENTENCE = new Set([
	"network",
	"network_ref",
	"boolean",
	"integer",
	"number",
	"string",
	"enum",
	"expression",
	"bound_change",
	"list",
	"tuple",
]);

/** The long tail of the selected step: every parameter, and JSON for what the node cannot hold. */
export function StepPane() {
	const { t } = useLingui();
	const { column, form, edit, shown, check } = useEditor();
	const selectedId = useEditorStore((state) => state.selectedId);
	const selectedKey = useEditorStore((state) => state.selectedKey);
	const found =
		selectedId === undefined
			? undefined
			: findPassPlace(
					column,
					selectedId,
					shown.nodes,
					{},
					undefined,
					selectedKey,
				);
	if (found === undefined)
		return (
			<p className="text-sm text-foreground-faint">{t`Select a step to see all of its values.`}</p>
		);
	const { item } = found;
	const refusal =
		check.refusal?.step_id === item.id ? check.refusal : undefined;
	const remove = () => {
		edit((held) => removeNode(held, item.id));
		useEditorStore.getState().select(undefined);
	};
	if (item.kind !== "step") {
		const node = findNode(form, item.id);
		return (
			<div className="grid gap-4">
				<div className="flex items-center gap-2">
					<b className="text-sm">{item.kind.replace("_", " ")}</b>
					<StepId id={item.id} />
				</div>
				<JsonField
					label={t`The loop as JSON`}
					value={node === undefined ? null : stripBlocks(node)}
					onChange={(value) =>
						edit((held) =>
							updateNode(
								held,
								item.id,
								(current) =>
									({
										...current,
										...(value as object),
										id: current.id,
										kind: current.kind,
									}) as typeof current,
							),
						)
					}
				/>
				<Button
					variant="destructive"
					size="sm"
					className="w-fit"
					onClick={remove}
				>
					<Trash2Icon />
					{t`Delete with its steps`}
				</Button>
			</div>
		);
	}
	const { node, step } = item;
	const input = findInputParameter(step);
	const set =
		(parameter: WorkflowStepParameter, isInput: boolean) =>
		(value: WorkflowValue | undefined) =>
			edit(
				(held) => setArgument(held, node.id, parameter.name, value, isInput),
				`${node.id}:${parameter.name}`,
			);
	return (
		<div className="grid gap-4">
			<div className="grid gap-1">
				<div className="flex items-center gap-2">
					<b className="text-sm">
						{step === undefined ? node.step : stepLabel(step)}
					</b>
					<StepId id={node.id} />
				</div>
				<span className="font-mono text-xs text-foreground-faint">
					{node.step}
				</span>
				{step?.description != null && (
					<p className="text-sm text-foreground-secondary">
						{step.description}
					</p>
				)}
			</div>
			{refusal !== undefined && (
				<div
					role="alert"
					className="rounded-lg border border-destructive/45 bg-popover px-3 py-2 text-xs"
				>
					{refusal.message}
				</div>
			)}
			<div className="grid gap-3">
				{step?.parameters.map((parameter, index) => {
					const isInput = index === 0 && input !== undefined;
					const value = isInput ? node.input : node.keywords?.[parameter.name];
					const isRefused = refusal?.parameter === parameter.name;
					if (parameter.type.kind === "attribute_changes")
						return (
							<div key={parameter.name} className="grid gap-1">
								<span className="text-xs font-medium">{parameter.name}</span>
								<span className="text-xs text-foreground-faint">
									{t`Each change is on the node: what to change, how, and by what.`}
								</span>
							</div>
						);
					return (
						<div key={parameter.name} className="grid gap-1">
							<span
								className={cn(
									"text-xs font-medium",
									isRefused && "text-destructive",
								)}
							>
								{parameter.name}
								{!parameter.is_required && (
									<span className="font-normal text-foreground-faint">{` · ${t`optional`}`}</span>
								)}
								{isInput && (
									<span className="font-normal text-foreground-faint">
										{value === undefined ? ` · ${t`reads the step above`}` : ""}
									</span>
								)}
							</span>
							{IN_SENTENCE.has(parameter.type.kind) ||
							(parameter.type.kind === "mapping" && isPlainMapping(value)) ? (
								<span>
									<ValueControl
										type={parameter.type}
										value={value ?? undefined}
										onChange={set(parameter, isInput)}
										scope={item.scope}
										label={parameter.name}
										isRefused={isRefused}
										placeholder={
											isInput && value === undefined
												? t`the step above`
												: parameter.default !== undefined &&
														parameter.default !== null
													? String(parameter.default)
													: undefined
										}
									/>
								</span>
							) : (
								<JsonField
									label={parameter.name}
									value={value ?? null}
									onChange={set(parameter, isInput)}
								/>
							)}
						</div>
					);
				})}
			</div>
			<Button
				variant="destructive"
				size="sm"
				className="w-fit"
				onClick={remove}
			>
				<Trash2Icon />
				{t`Delete step`}
			</Button>
		</div>
	);
}

function stripBlocks(node: object): object {
	const {
		body: _,
		then: __,
		otherwise: ___,
		...rest
	} = node as Record<string, unknown>;
	return rest;
}

function JsonField({
	label,
	value,
	onChange,
}: {
	label: string;
	value: unknown;
	onChange: (value: WorkflowValue | undefined) => void;
}) {
	const { t } = useLingui();
	const shown =
		value === null || value === undefined ? "" : JSON.stringify(value, null, 2);
	const [text, setText] = useState(shown);
	const [isBad, setBad] = useState(false);
	useEffect(() => setText(shown), [shown]);
	return (
		<div className="grid gap-1">
			<Textarea
				aria-label={label}
				aria-invalid={isBad || undefined}
				value={text}
				rows={Math.min(12, Math.max(3, text.split("\n").length))}
				spellCheck={false}
				onChange={(event) => {
					setText(event.target.value);
					setBad(false);
				}}
				onBlur={() => {
					if (text.trim() === "") return onChange(undefined);
					try {
						onChange(JSON.parse(text) as WorkflowValue);
					} catch {
						setBad(true);
					}
				}}
				className="font-mono text-xs"
			/>
			{isBad && (
				<span className="text-xs text-destructive">{t`This is not JSON.`}</span>
			)}
		</div>
	);
}
