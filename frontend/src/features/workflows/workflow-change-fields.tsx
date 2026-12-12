import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useEffect, useId, useRef, useState } from "react";
import { CHANGE_OPERATIONS } from "@/features/workflows/constants";
import { renameKeyword, setArgument } from "@/features/workflows/form";
import { readsNumberIn, type Scope } from "@/features/workflows/scope";
import { useAttributeProblem } from "@/features/workflows/use-attribute-problem";
import { useChangeWords } from "@/features/workflows/use-change-words";
import { useComponentAttributes } from "@/features/workflows/use-component-attributes";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { nextAttribute, workflowFramework } from "@/features/workflows/utils";
import {
	buildReferenceValue,
	type ChangeOperation,
	operandFor,
	type Reference,
	readChangeOf,
	readReference,
	readScalar,
} from "@/features/workflows/values";
import { WorkflowJsonField } from "@/features/workflows/workflow-json-field";
import { WorkflowReferenceChip } from "@/features/workflows/workflow-reference-chip";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { WorkflowStepFieldProblems } from "@/features/workflows/workflow-step-field";
import { Button } from "@/ui/button";
import { Link2Icon, PlusIcon, XIcon } from "@/ui/icons";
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

const isStructured = (operand: WorkflowValue) =>
	typeof operand === "object" && operand !== null;

// Text that `readScalar` reads back as the operand: a number ungrouped, a boolean as
// `true` or `false`.
const amountText = (operand: WorkflowValue) =>
	operand === null || isStructured(operand) ? "" : String(operand);

function WorkflowChangeFieldsAmount({
	label,
	operand,
	isNumber,
	scope,
	onChange,
}: {
	label: string;
	operand: WorkflowValue;
	isNumber: boolean;
	scope: Scope;
	onChange: (operand: WorkflowValue) => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const problemId = useId();
	const [held, setHeld] = useState(operand);
	const [text, setText] = useState(() => amountText(operand));
	const [problem, setProblem] = useState(false);
	const [isJson, setIsJson] = useState(() => isStructured(operand));
	const [isEntering, setIsEntering] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const isOpeningEntry = useRef(false);
	const chipRef = useRef<HTMLDivElement>(null);
	const isReturningFocus = useRef(false);
	useEffect(() => {
		if (isEntering) inputRef.current?.focus();
		else if (isReturningFocus.current) {
			isReturningFocus.current = false;
			chipRef.current?.querySelector("button")?.focus();
		}
	}, [isEntering]);
	const stopEntering = () => {
		isOpeningEntry.current = false;
		setIsEntering(false);
		setProblem(false);
		setText(amountText(operand));
	};
	const show = (next: WorkflowValue) => {
		isOpeningEntry.current = false;
		setHeld(next);
		setIsEntering(false);
		setText(amountText(next));
		setProblem(false);
		setIsJson(isStructured(next));
	};
	if (JSON.stringify(held) !== JSON.stringify(operand)) show(operand);
	// Typing keeps its own text, so the caret stays where it is.
	const write = (next: WorkflowValue) => {
		setHeld(next);
		onChange(next);
	};
	const replace = (next: WorkflowValue) => {
		show(next);
		onChange(next);
	};
	const wants = isNumber ? "operand" : "scalar";
	const pick = (next: Reference) => replace(buildReferenceValue(next));
	const reference = readReference(operand);
	const showsReference = reference !== undefined && !isEntering;
	const lowered = label.charAt(0).toLowerCase() + label.slice(1);
	return (
		<div className="grid gap-1.5">
			<Label htmlFor={id}>{t`Amount`}</Label>
			{!showsReference ? (
				<div className="flex items-start gap-1">
					{isJson && !isEntering ? (
						<WorkflowJsonField
							id={id}
							label={label}
							value={operand ?? undefined}
							onChange={(next) => write(next ?? null)}
						/>
					) : (
						<Input
							id={id}
							ref={inputRef}
							aria-label={label}
							aria-invalid={problem || undefined}
							aria-describedby={problem ? problemId : undefined}
							value={text}
							inputMode={isNumber ? "decimal" : undefined}
							onBlur={() => {
								if (isEntering) stopEntering();
							}}
							onKeyDown={(event) => {
								if (event.key !== "Escape" || !isEntering) return;
								event.stopPropagation();
								isReturningFocus.current = true;
								stopEntering();
							}}
							onChange={(event) => {
								const next = event.target.value;
								setText(next);
								const isBlank = next.trim() === "";
								const number = Number(next);
								const isRefused =
									isNumber && (isBlank || !Number.isFinite(number));
								setProblem(isRefused);
								if (isRefused) return;
								if (isNumber) {
									setIsEntering(false);
									setIsJson(false);
									return write(number);
								}
								write(isBlank ? null : readScalar(next));
							}}
						/>
					)}
					<WorkflowReferenceMenu
						scope={scope}
						wants={wants}
						label={t`Read ${lowered} from…`}
						onPick={pick}
						className="grid size-7.5 shrink-0 place-items-center rounded-md text-foreground-faint hover:bg-accent hover:text-foreground"
					>
						<Link2Icon aria-hidden className="size-4" />
					</WorkflowReferenceMenu>
				</div>
			) : (
				<div ref={chipRef} className="contents">
					<WorkflowReferenceChip
						reference={reference}
						wants={wants}
						scope={scope}
						label={label}
						onPick={pick}
						onClear={
							isNumber
								? () => {
										isOpeningEntry.current = true;
										setIsEntering(true);
									}
								: () => replace(null)
						}
						finalFocus={() => !isOpeningEntry.current}
						className="min-h-7.5 w-full justify-start font-mono text-sm"
					/>
				</div>
			)}
			{problem && (
				<p id={problemId} className="text-xs text-destructive">
					{t`Enter a number.`}
				</p>
			)}
		</div>
	);
}

export function WorkflowChangeFields({
	node,
	declared,
	scope,
}: {
	node: WorkflowStepNode;
	declared: ReadonlySet<string>;
	scope: Scope;
}) {
	const { t } = useLingui();
	const { form, edit } = useWorkflowEditing();
	const words = useChangeWords();
	const problemWith = useAttributeProblem();
	const [problems, setProblems] = useState<ReadonlyMap<string, string>>(
		new Map(),
	);
	const placed = useStepProblems(node.id);
	const attributeId = useId();
	const componentType = node.keywords?.component_type;
	const attributes = useComponentAttributes(
		form === null ? undefined : workflowFramework(form),
		typeof componentType === "string" ? componentType : undefined,
	);
	const changes = Object.entries(node.keywords ?? {}).filter(
		([name]) => !declared.has(name),
	);
	const taken = [...declared, ...changes.map(([name]) => name)];
	const readsNumber = readsNumberIn(scope, form?.variables ?? []);
	const write = (name: string, value: WorkflowValue | undefined) =>
		edit(
			(current) => setArgument(current, node.id, name, value, false),
			`${node.id}:${name}`,
		);
	const rename = (from: string, to: string) => {
		if (to === from) return;
		const problem = taken.includes(to)
			? t`The step already sets ${to}.`
			: problemWith(to);
		if (problem !== undefined)
			return setProblems((held) => new Map(held).set(from, problem));
		edit((current) => renameKeyword(current, node.id, from, to, declared));
	};
	return (
		<>
			{changes.map(([name, value], index) => {
				const change = readChangeOf(value);
				const refused = placed.filter((problem) => problem.parameter === name);
				const refusedId = `${attributeId}-${index}-refused`;
				const problem = problems.get(name);
				const settle = (input: HTMLInputElement) => {
					const to = input.value.trim();
					if (to === "") input.value = name;
					else rename(name, to);
				};
				return (
					<fieldset
						key={`change:${name}`}
						aria-label={t`The change of ${name}`}
						aria-describedby={refused.length === 0 ? undefined : refusedId}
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
										write(name, {
											[chosen]: operandFor(
												chosen as ChangeOperation,
												change.operand,
												readsNumber,
											),
										});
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
							key={change.operation}
							label={t`Amount of ${name}`}
							operand={change.operand}
							isNumber={change.operation !== "$set"}
							scope={scope}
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
										aria-invalid={problem !== undefined || undefined}
										aria-describedby={
											problem === undefined
												? undefined
												: `${attributeId}-${index}-problem`
										}
										defaultValue={name}
										spellCheck={false}
										className="font-mono"
										onChange={() =>
											setProblems((held) => {
												const next = new Map(held);
												next.delete(name);
												return next;
											})
										}
										onBlur={(event) => settle(event.target)}
										onKeyDown={(event) => {
											if (
												event.key === "Enter" &&
												!event.nativeEvent.isComposing
											)
												settle(event.currentTarget);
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
							{problem !== undefined && (
								<p
									id={`${attributeId}-${index}-problem`}
									className="text-xs text-destructive"
								>
									{problem}
								</p>
							)}
						</div>
						<WorkflowStepFieldProblems id={refusedId} problems={refused} />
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
