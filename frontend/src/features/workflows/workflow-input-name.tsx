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

/** An input's name, which opens a box to rename it and a button to remove it. */
export function WorkflowInputName({
	variable,
	index,
}: {
	variable: WorkflowVariable;
	index: number;
}) {
	const { t } = useLingui();
	const { edit } = useWorkflowEditing();
	const problemId = useId();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState(variable.name);
	const [problem, setProblem] = useState(false);
	const rename = () => {
		const next = name.trim();
		if (!VARIABLE_NAME.test(next) || PYTHON_KEYWORDS.has(next)) {
			setProblem(true);
			return;
		}
		if (next !== variable.name)
			edit((current) => renameVariable(current, variable.name, next));
		setOpen(false);
	};
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setName(variable.name);
				setProblem(false);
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
					aria-invalid={problem || undefined}
					aria-describedby={problem ? problemId : undefined}
					value={name}
					spellCheck={false}
					className="font-mono text-sm"
					onChange={(event) => {
						setName(event.target.value);
						setProblem(false);
					}}
					onKeyDown={(event) => {
						if (event.key !== "Enter") return;
						event.preventDefault();
						rename();
					}}
				/>
				{problem && (
					<p id={problemId} className="px-0.5 text-xs text-destructive">
						{t`Use lower-case letters, digits and single underscores, starting with a letter.`}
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
