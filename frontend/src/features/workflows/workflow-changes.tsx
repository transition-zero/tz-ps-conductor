import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { ReactNode } from "react";
import {
	CHANGE_OPERATIONS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { renameKeyword, setArgument } from "@/features/workflows/form";
import { readsNumberIn, type Scope } from "@/features/workflows/scope";
import { useAttributeProblem } from "@/features/workflows/use-attribute-problem";
import { useChangeWords } from "@/features/workflows/use-change-words";
import { useComponentAttributes } from "@/features/workflows/use-component-attributes";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { nextAttribute, workflowFramework } from "@/features/workflows/utils";
import { operandFor, readChangeOf } from "@/features/workflows/values";
import { WorkflowPicker } from "@/features/workflows/workflow-picker";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { cn } from "@/lib/utils";
import { ChevronDownIcon, PlusIcon, XIcon } from "@/ui/icons";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

const NUMBER = { kind: "number", is_nullable: false } as const;
const SCALAR = { kind: "string", is_nullable: true } as const;

function Glue({ children }: { children: ReactNode }) {
	return <span className="text-xs text-foreground-faint">{children}</span>;
}

export function WorkflowChanges({
	node,
	declared,
	scope,
	problemsId,
}: {
	node: WorkflowStepNode;
	declared: ReadonlySet<string>;
	scope: Scope;
	problemsId: string;
}) {
	const { t } = useLingui();
	const { form, edit, isReadOnly } = useWorkflowEditing();
	const words = useChangeWords();
	const problemWith = useAttributeProblem();
	const problems = useStepProblems(node.id);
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
	return (
		<>
			{changes.map(([name, value]) => {
				const change = readChangeOf(value);
				const operation = isReadOnly ? (
					<span className={VALUE_CHIP_CLASS}>{words[change.operation]}</span>
				) : (
					<Select
						value={change.operation}
						onValueChange={(next) => {
							if (next !== null)
								write(name, {
									[next]: operandFor(next, change.operand, readsNumber),
								});
						}}
					>
						<SelectTrigger
							aria-label={t`How ${name} changes`}
							className={cn(
								VALUE_CHIP_CLASS,
								"data-[size=default]:h-auto pe-1",
							)}
						>
							{words[change.operation]}
						</SelectTrigger>
						<SelectContent alignItemWithTrigger={false} align="start">
							{CHANGE_OPERATIONS.map((each) => (
								<SelectItem key={each} value={each}>
									{words[each]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				);
				const attribute = isReadOnly ? (
					<span className={cn(VALUE_CHIP_CLASS, "font-mono")}>{name}</span>
				) : (
					<WorkflowPicker
						label={t`Attribute of the change of ${name}`}
						placeholder={t`Find an attribute`}
						className={cn(VALUE_CHIP_CLASS, "font-mono")}
						groups={[
							{
								items: (attributes ?? [])
									.filter((each) => each === name || !taken.includes(each))
									.map((each) => ({
										key: each,
										label: each,
										isCode: true,
										onSelect: () =>
											each !== name &&
											edit((current) =>
												renameKeyword(current, node.id, name, each, declared),
											),
									})),
							},
						]}
						onTyped={{
							label: (text) => t`Use ${text}`,
							refusal: (to) =>
								to !== name && taken.includes(to)
									? t`The step already sets ${to}.`
									: problemWith(to),
							onSelect: (text) =>
								text !== name &&
								!taken.includes(text) &&
								problemWith(text) === undefined &&
								edit((current) =>
									renameKeyword(current, node.id, name, text, declared),
								),
						}}
					>
						{name}
						<ChevronDownIcon
							aria-hidden
							className="size-3 text-foreground-faint"
						/>
					</WorkflowPicker>
				);
				const problem = problems.find((problem) => problem.parameter === name);
				const operand = (
					<WorkflowValueControl
						type={change.operation === "$set" ? SCALAR : NUMBER}
						isScalar={change.operation === "$set"}
						isOperand={change.operation !== "$set"}
						value={change.operand ?? undefined}
						scope={scope}
						label={t`Amount of ${name}`}
						problem={problem}
						describedBy={
							problem === undefined
								? undefined
								: `${problemsId}-${problems.indexOf(problem)}`
						}
						onChange={(next) =>
							write(name, { [change.operation]: next ?? null })
						}
					/>
				);
				return (
					<span
						key={`change:${name}`}
						className="group/change inline-flex items-center gap-1.5"
					>
						{operation}
						{change.operation === "$add" ? (
							<>
								{operand}
								<Glue>{t`to`}</Glue>
								{attribute}
							</>
						) : change.operation === "$scale" ? (
							<>
								{attribute}
								<Glue>{t`by`}</Glue>
								{operand}
							</>
						) : (
							<>
								{attribute}
								<Glue>{t`to`}</Glue>
								{operand}
							</>
						)}
						{!isReadOnly && (
							<button
								type="button"
								aria-label={t`Remove the change of ${name}`}
								onClick={() => write(name, undefined)}
								className="grid size-4 place-items-center rounded-sm text-foreground-faint opacity-0 group-focus-within/change:opacity-100 group-hover/change:opacity-100 hover:text-foreground focus-visible:opacity-100"
							>
								<XIcon aria-hidden className="size-3" />
							</button>
						)}
					</span>
				);
			})}
			{!isReadOnly && (
				<button
					type="button"
					aria-label={t`Change another value`}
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
					className={cn(
						VALUE_CHIP_CLASS,
						"border-dashed text-foreground-faint",
					)}
				>
					<PlusIcon aria-hidden className="size-3" />
				</button>
			)}
		</>
	);
}
