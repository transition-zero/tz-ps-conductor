import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useId, useState } from "react";
import { CHANGE_OPERATIONS } from "@/features/workflows/constants";
import { renameKeyword, setArgument } from "@/features/workflows/form";
import { useChangeWords } from "@/features/workflows/use-change-words";
import { useComponentAttributes } from "@/features/workflows/use-component-attributes";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { nextAttribute, workflowFramework } from "@/features/workflows/utils";
import {
	formatValue,
	readChangeOf,
	readScalar,
} from "@/features/workflows/values";
import { Button } from "@/ui/button";
import { PlusIcon, XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

function WorkflowChangeFieldsAmount({
	label,
	operand,
	isNumber,
	onChange,
}: {
	label: string;
	operand: WorkflowValue;
	isNumber: boolean;
	onChange: (operand: WorkflowValue) => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const problemId = useId();
	const shown = operand === null ? "" : formatValue(operand);
	const [text, setText] = useState(shown);
	const [problem, setProblem] = useState(false);
	const current = text.trim() === "" ? null : readScalar(text);
	if (JSON.stringify(current) !== JSON.stringify(operand) && !problem)
		setText(shown);
	return (
		<div className="grid gap-1.5">
			<Label htmlFor={id}>{t`Amount`}</Label>
			<Input
				id={id}
				aria-label={label}
				aria-invalid={problem || undefined}
				aria-describedby={problem ? problemId : undefined}
				value={text}
				inputMode={isNumber ? "decimal" : undefined}
				onChange={(event) => {
					const next = event.target.value;
					setText(next);
					if (next.trim() === "") {
						setProblem(false);
						return onChange(null);
					}
					const number = Number(next);
					if (isNumber && !Number.isFinite(number)) return setProblem(true);
					setProblem(false);
					onChange(isNumber ? number : readScalar(next));
				}}
			/>
			{problem && (
				<p id={problemId} className="text-xs text-destructive">
					{t`Enter a number.`}
				</p>
			)}
		</div>
	);
}

/** Each change a step makes, as How, Amount and Attribute fields, then Add a change. */
export function WorkflowChangeFields({
	node,
	declared,
}: {
	node: WorkflowStepNode;
	declared: ReadonlySet<string>;
}) {
	const { t } = useLingui();
	const { form, edit } = useWorkflowEditing();
	const words = useChangeWords();
	const attributeId = useId();
	const componentType = node.keywords?.component_type;
	const attributes = useComponentAttributes(
		form === null ? undefined : workflowFramework(form),
		typeof componentType === "string" ? componentType : undefined,
	);
	const changes = Object.entries(node.keywords ?? {}).filter(
		([name]) => !declared.has(name),
	);
	const taken = changes.map(([name]) => name);
	const write = (name: string, value: WorkflowValue | undefined) =>
		edit(
			(current) => setArgument(current, node.id, name, value, false),
			`${node.id}:${name}`,
		);
	const rename = (from: string, to: string) => {
		if (to === from || to.trim() === "" || taken.includes(to)) return;
		edit((current) => renameKeyword(current, node.id, from, to));
	};
	return (
		<>
			{changes.map(([name, value], index) => {
				const change = readChangeOf(value);
				return (
					<fieldset
						key={`change:${name}`}
						aria-label={t`The change of ${name}`}
						className="grid gap-4"
					>
						<div className="grid gap-1.5">
							<span className="text-sm leading-none font-medium">{t`How`}</span>
							<ToggleGroup
								aria-label={t`How ${name} changes`}
								value={[change.operation]}
								onValueChange={(next) => {
									const [chosen] = next;
									if (chosen !== undefined && chosen !== change.operation)
										write(name, { [chosen]: change.operand });
								}}
							>
								{CHANGE_OPERATIONS.map((each) => (
									<ToggleGroupItem key={each} value={each}>
										{words[each]}
									</ToggleGroupItem>
								))}
							</ToggleGroup>
						</div>
						<WorkflowChangeFieldsAmount
							label={t`Amount of ${name}`}
							operand={change.operand}
							isNumber={change.operation !== "$set"}
							onChange={(operand) =>
								write(name, { [change.operation]: operand })
							}
						/>
						<div className="grid gap-1.5">
							<Label htmlFor={`${attributeId}-${index}`}>{t`Attribute`}</Label>
							<div className="flex items-center gap-1.5">
								{attributes === undefined ? (
									<Input
										id={`${attributeId}-${index}`}
										aria-label={t`Attribute of the change of ${name}`}
										defaultValue={name}
										spellCheck={false}
										className="font-mono"
										onBlur={(event) => rename(name, event.target.value.trim())}
										onKeyDown={(event) => {
											if (event.key === "Enter")
												rename(name, event.currentTarget.value.trim());
										}}
									/>
								) : (
									<Select
										value={name}
										onValueChange={(next) => {
											if (next !== null) rename(name, next);
										}}
									>
										<SelectTrigger
											id={`${attributeId}-${index}`}
											aria-label={t`Attribute of the change of ${name}`}
											className="w-full font-mono"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{[...new Set([name, ...attributes])]
												.filter(
													(each) => each === name || !taken.includes(each),
												)
												.map((each) => (
													<SelectItem
														key={each}
														value={each}
														className="font-mono"
													>
														{each}
													</SelectItem>
												))}
										</SelectContent>
									</Select>
								)}
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={t`Remove the change of ${name}`}
									onClick={() => write(name, undefined)}
								>
									<XIcon />
								</Button>
							</div>
						</div>
					</fieldset>
				);
			})}
			<Button
				variant="ghost"
				size="sm"
				className="w-fit"
				onClick={() =>
					edit((current) =>
						setArgument(
							current,
							node.id,
							nextAttribute(taken, attributes),
							{ $set: null },
							false,
						),
					)
				}
			>
				<PlusIcon />
				{t`Add a change`}
			</Button>
		</>
	);
}
