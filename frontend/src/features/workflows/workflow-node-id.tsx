import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import { useId, useState } from "react";
import { RESERVED_IN_FUNCTION } from "@/features/workflows/constants";
import {
	findNameClash,
	findNode,
	functionOf,
	isStepId,
	listIds,
	listTakenIds,
	type NameHolder,
	renameNode,
} from "@/features/workflows/form";
import { splitPath } from "@/features/workflows/run-keys";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import { Editable, EditableInput, EditablePreview } from "@/ui/editable";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** The Step tab's heading: the node's label, then its id, which a click renames. */
export function WorkflowNodeId({ id, label }: { id: string; label: string }) {
	const { t } = useLingui();
	const { edit, isReadOnly } = useWorkflowEditing();
	const navigate = routeApi.useNavigate();
	const { project, workflow } = routeApi.useParams();
	const [refusal, setRefusal] = useState<string>();
	const refusalId = useId();
	const clashWords = ({
		name,
		holder,
	}: {
		name: string;
		holder: NameHolder;
	}) => {
		switch (holder.kind) {
			case "input": {
				const input = holder.name;
				return t`In the generated code, ${name} would name both this step and the input ${input}.`;
			}
			case "workflow":
				return t`In the generated code, ${name} would name both this step and the workflow.`;
			case "node": {
				const other = holder.id;
				return t`In the generated code, ${name} would name both this step and ${other}.`;
			}
			case "pass":
				return t`In the generated code, ${name} already names the pass of a loop.`;
			case "previous": {
				const loop = holder.loop;
				return t`In the generated code, ${name} would name both this step and a value the test of ${loop} reads from the pass before.`;
			}
			case "function": {
				const held = holder.name;
				return t`In the generated code, ${name} would name both this step and the function ${held}.`;
			}
			case "parameter": {
				const parameter = holder.name;
				const held = holder.function;
				return t`In the generated code, ${name} would name both this step and the parameter ${parameter} of the function ${held}.`;
			}
		}
	};
	const rename = (next: string) => {
		let refused: string | undefined;
		edit((current) => {
			const kind = findNode(current, id)?.kind ?? "step";
			const clash = findNameClash(current, next, kind, id);
			if (!isStepId(next))
				refused = t`Use lower-case letters, digits and single hyphens, starting with a letter.`;
			else if (
				functionOf(current, id) !== undefined &&
				RESERVED_IN_FUNCTION.includes(next)
			)
				refused = t`A step in a function cannot be named recorded or output.`;
			else if (listIds(current).includes(next))
				refused = t`Another step is called ${next}.`;
			else if (listTakenIds(current).has(next))
				refused = t`A step still reads the deleted step ${next}. Choose another source for it first.`;
			else if (clash !== undefined) refused = clashWords(clash);
			return refused === undefined ? renameNode(current, id, next) : current;
		});
		if (refused !== undefined) {
			setRefusal(refused);
			throw new Error(refused);
		}
		setRefusal(undefined);
		useWorkflowFolds
			.getState()
			.renameFolded({ project, name: workflow }, id, next);
		void navigate({
			search: (prev) => ({
				...prev,
				step:
					prev.step === undefined
						? next
						: [...splitPath(prev.step).calls, next].join("/"),
			}),
			replace: true,
		});
	};
	if (isReadOnly)
		return (
			<h2 className="flex items-baseline gap-1 text-base font-semibold">
				{label}
				<span className="font-mono text-sm font-normal text-foreground-faint">
					{id}
				</span>
			</h2>
		);
	return (
		<Editable
			value={id}
			onSubmit={rename}
			onCancel={() => setRefusal(undefined)}
			aria-label={t`Step id`}
		>
			<h2 className="flex items-baseline gap-1 text-base font-semibold">
				{label}
				<EditablePreview className="font-mono text-sm font-normal text-foreground-faint" />
				<EditableInput
					aria-invalid={refusal !== undefined}
					aria-describedby={refusal === undefined ? undefined : refusalId}
					onChange={() => setRefusal(undefined)}
					className="font-mono text-sm font-normal"
				/>
			</h2>
			{refusal !== undefined && (
				<p id={refusalId} className="text-xs text-destructive">
					{refusal}
				</p>
			)}
		</Editable>
	);
}
