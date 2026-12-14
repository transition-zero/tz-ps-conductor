import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import { VALUE_CHIP_CLASS } from "@/features/workflows/constants";
import {
	addFunction,
	listCalls,
	readFunctions,
} from "@/features/workflows/functions";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useFunctionProblems } from "@/features/workflows/use-function-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFunctionSelection } from "@/features/workflows/use-workflow-function-selection";
import { cn } from "@/lib/utils";
import { FunctionSquareIcon, PlusIcon } from "@/ui/icons";

function FunctionChip({
	fn,
	uses,
	isSelected,
	onSelect,
}: {
	fn: WorkflowFunction;
	uses: number;
	isSelected: boolean;
	onSelect: () => void;
}) {
	const isRefused = useFunctionProblems(fn.name).length > 0;
	return (
		<button
			type="button"
			aria-pressed={isSelected}
			aria-invalid={isRefused || undefined}
			onClick={onSelect}
			className={cn(
				VALUE_CHIP_CLASS,
				"border-info/50 text-sm",
				isSelected && "bg-info/10",
				isRefused && "border-destructive",
			)}
		>
			<FunctionSquareIcon aria-hidden className="size-3.5 text-info" />
			<span className="text-info">{fn.name}</span>{" "}
			<span className="text-foreground-secondary">
				{plural(uses, { 0: "unused", one: "# use", other: "# uses" })}
			</span>
		</button>
	);
}

/** The form's functions, each with its number of calls, and a way to add one. */
export function WorkflowFunctionsStrip({ form }: { form: WorkflowForm }) {
	const { t } = useLingui();
	const { edit, isReadOnly } = useWorkflowEditing();
	const { selected, select } = useWorkflowFunctionSelection();
	const steps = useQuery(stepListQueryOptions()).data?.items ?? [];
	const functions = readFunctions(form);
	if (functions.length === 0) return null;
	const add = () => {
		let name: string | undefined;
		edit((current) => {
			const added = addFunction(current, steps);
			name = added.name;
			return added.form;
		});
		if (name !== undefined) select(name);
	};
	return (
		<fieldset
			aria-label={t`Functions`}
			data-slot="workflow-functions"
			className={cn(
				"mt-3 inline-flex max-w-4xl flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-border-strong bg-card px-2.5 py-1.5 shadow-xs",
				selected !== undefined &&
					functions.some((fn) => fn.name === selected) &&
					"border-brand ring-3 ring-brand-soft",
			)}
		>
			<span className="text-xs text-foreground-faint">{t`Functions`}</span>
			{functions.map((fn) => (
				<FunctionChip
					key={fn.name}
					fn={fn}
					uses={listCalls(form, fn.name).length}
					isSelected={fn.name === selected}
					onSelect={() => select(fn.name)}
				/>
			))}
			{!isReadOnly && (
				<button
					type="button"
					onClick={add}
					className={cn(
						VALUE_CHIP_CLASS,
						"border-dashed text-foreground-faint hover:text-foreground",
					)}
				>
					<PlusIcon aria-hidden className="size-3" />
					{t`New function`}
				</button>
			)}
		</fieldset>
	);
}
