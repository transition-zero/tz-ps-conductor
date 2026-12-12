import { useLingui } from "@lingui/react/macro";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { useId, useState } from "react";
import {
	PYTHON_KEYWORDS,
	VALUE_CHIP_CLASS,
	VARIABLE_NAME,
} from "@/features/workflows/constants";
import { renameVariable, setVariables } from "@/features/workflows/form";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

export function WorkflowInputName({
	variable,
	index,
}: {
	variable: WorkflowVariable;
	index: number;
}) {
	const { t } = useLingui();
	const { edit, form } = useWorkflowEditing();
	const problemId = useId();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState(variable.name);
	const [problem, setProblem] = useState<string>();
	const rename = () => {
		const next = name.trim();
		if (!VARIABLE_NAME.test(next) || PYTHON_KEYWORDS.has(next)) {
			setProblem(
				t`Use lower-case letters, digits and single underscores, starting with a letter.`,
			);
			return;
		}
		if (
			next !== variable.name &&
			form?.variables.some((held) => held.name === next)
		) {
			setProblem(t`Another input is named ${next}.`);
			return;
		}
		// A read of a name two inputs hold cannot say which it means, so it stays.
		const isShared =
			(form?.variables.filter((held) => held.name === variable.name).length ??
				0) > 1;
		if (next !== variable.name)
			edit((current) =>
				isShared
					? setVariables(current, (variables) =>
							variables.map((held, at) =>
								at === index ? { ...held, name: next } : held,
							),
						)
					: renameVariable(current, variable.name, next),
			);
		setOpen(false);
	};
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setName(variable.name);
				setProblem(undefined);
			}}
		>
			<PopoverTrigger
				aria-label={t`Input ${variable.name}`}
				className={cn(VALUE_CHIP_CLASS, "font-mono")}
			>
				{variable.name}
			</PopoverTrigger>
			<PopoverContent align="start" className="w-64 gap-2 p-2">
				<Input
					aria-label={t`Name of ${variable.name}`}
					aria-invalid={problem !== undefined || undefined}
					aria-describedby={problem === undefined ? undefined : problemId}
					value={name}
					spellCheck={false}
					className="font-mono text-sm"
					onChange={(event) => {
						setName(event.target.value);
						setProblem(undefined);
					}}
					onKeyDown={(event) => {
						if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
						event.preventDefault();
						rename();
					}}
				/>
				{problem !== undefined && (
					<p id={problemId} className="px-0.5 text-xs text-destructive">
						{problem}
					</p>
				)}
				<Button
					variant="ghost"
					size="sm"
					className="w-fit text-destructive"
					onClick={() => {
						setOpen(false);
						edit((current) =>
							setVariables(current, (variables) =>
								variables.filter((_, at) => at !== index),
							),
						);
					}}
				>
					{t`Remove input`}
				</Button>
			</PopoverContent>
		</Popover>
	);
}
