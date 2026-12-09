import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { getListWorkflowVariableTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { CHIP, EDIT_ONLY } from "@/features/workflows/constants";
import { findNode, listIds } from "@/features/workflows/form";
import { useEditor } from "@/features/workflows/use-editor";
import { InlineInput, ValueControl } from "@/features/workflows/value-control";
import { isValueObject } from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { PlusIcon, RefreshCwIcon, XIcon } from "@/ui/icons";

const NAME = /^[a-z_][a-z0-9_]*$/;

/** The type of control a variable's default takes. */
function readVariableType(variable: WorkflowVariable): WorkflowStepValueType {
	const kind =
		variable.type === "NetworkRef"
			? "network_ref"
			: variable.type === "bool"
				? "boolean"
				: variable.type === "int"
					? "integer"
					: variable.type === "float"
						? "number"
						: "string";
	return { kind, is_optional: true };
}

// The network inputs a Save writes a new version of: a run reads the network's newest
// version, so the next run starts from what this one saved.
function readSavedOver(form: WorkflowForm): Set<string> {
	const names = new Set<string>();
	for (const id of listIds(form)) {
		const node = findNode(form, id);
		const target =
			node?.kind === "step" && node.step === "workflow.save"
				? node.keywords?.as_new_version_of
				: undefined;
		if (isValueObject(target) && typeof target.$var === "string")
			names.add(target.$var);
	}
	return names;
}

/** The workflow's variables, each with its default, at the top of the column. */
export function InputsStrip() {
	const { t } = useLingui();
	const { form, edit, shown, isReadOnly } = useEditor();
	const savedOver = readSavedOver(form);
	const hasRun = shown.runs?.some((run) => run.status === "succeeded") ?? false;
	const types = useQuery({
		...getListWorkflowVariableTypesQueryOptions(),
		staleTime: Number.POSITIVE_INFINITY,
	}).data?.items;
	const change = (
		index: number,
		next: WorkflowVariable | undefined,
		coalesce?: string,
	) =>
		edit(
			(held) => ({
				...held,
				variables: held.variables.flatMap((variable, at) =>
					at === index ? (next === undefined ? [] : [next]) : [variable],
				),
			}),
			coalesce,
		);
	return (
		<div className="inline-flex max-w-4xl flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-border-strong bg-card px-2.5 py-1.5 shadow-xs">
			<span className="text-xs text-foreground-faint">{t`Inputs`}</span>
			{form.variables.length === 0 && (
				<span className="text-xs text-foreground-faint italic">{t`none yet`}</span>
			)}
			{form.variables.map((variable, index) => (
				<span
					key={variable.name}
					className="group/input inline-flex items-center gap-1"
				>
					{isReadOnly ? (
						<span className={cn(CHIP, "border border-border font-mono")}>
							{variable.name}
						</span>
					) : (
						<InlineInput
							label={t`Input name`}
							text={variable.name}
							isCode
							isDeferred
							className="border border-border-strong bg-transparent"
							onText={(name) => {
								if (
									NAME.test(name) &&
									!form.variables.some((held) => held.name === name)
								)
									change(index, { ...variable, name });
							}}
						/>
					)}
					<ValueControl
						type={readVariableType(variable)}
						value={variable.default ?? undefined}
						scope={{ outputs: [], loops: [] }}
						label={t`Default of ${variable.name}`}
						isFixed
						placeholder={t`no default`}
						onChange={(value) => {
							const { default: _, ...rest } = variable;
							change(
								index,
								value === undefined ? rest : { ...rest, default: value },
								`var:${index}:default`,
							);
						}}
					/>
					{hasRun && savedOver.has(variable.name) && (
						<span
							title={t`A Save writes a new version of ${variable.name}, and a run reads its newest version, so the next run starts from what the last one saved. To start from the version you began with, restore it on the network's History tab.`}
							className={cn(CHIP, "gap-1 bg-warning/10 text-warning")}
						>
							<RefreshCwIcon className="size-3" />
							{t`next run reads the last run's save`}
						</span>
					)}
					<button
						type="button"
						aria-label={t`Remove the input ${variable.name}`}
						onClick={() => change(index, undefined)}
						className="group-data-read-only/canvas:hidden grid size-4 place-items-center rounded-sm text-foreground-faint opacity-0 group-focus-within/input:opacity-100 group-hover/input:opacity-100 hover:text-foreground"
					>
						<XIcon className="size-3" />
					</button>
				</span>
			))}
			<DropdownMenu>
				<DropdownMenuTrigger
					className={cn(
						CHIP,
						EDIT_ONLY,
						"text-foreground-faint hover:bg-accent hover:text-foreground",
					)}
				>
					<PlusIcon className="size-3" />
					{t`Add input`}
				</DropdownMenuTrigger>
				<DropdownMenuContent>
					{(types ?? []).map((type) => (
						<DropdownMenuItem
							key={type.name}
							onClick={() =>
								edit((held) => {
									const taken = new Set(
										held.variables.map((variable) => variable.name),
									);
									const stem = type.name === "NetworkRef" ? "network" : "value";
									let name = stem;
									for (let count = 2; taken.has(name); count += 1)
										name = `${stem}_${count}`;
									return {
										...held,
										variables: [
											...held.variables,
											// An input with no network yet names no framework, so the
											// expression boxes offer nothing until one is chosen.
											{ name, type: type.name },
										],
									};
								})
							}
						>
							{type.label}
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
