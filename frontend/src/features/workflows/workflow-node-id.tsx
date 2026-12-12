import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import { useId, useState } from "react";
import { isStepId, listIds, renameNode } from "@/features/workflows/form";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { Editable, EditableInput, EditablePreview } from "@/ui/editable";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** The Step tab's heading: the node's label, then its id, which a click renames. */
export function WorkflowNodeId({ id, label }: { id: string; label: string }) {
	const { t } = useLingui();
	const { edit } = useWorkflowEditing();
	const navigate = routeApi.useNavigate();
	const [refusal, setRefusal] = useState<string>();
	const refusalId = useId();
	const rename = (next: string) => {
		let refused: string | undefined;
		edit((current) => {
			if (!isStepId(next))
				refused = t`Use lower-case letters, digits and single hyphens, starting with a letter.`;
			else if (listIds(current).includes(next))
				refused = t`Another step is called ${next}.`;
			return refused === undefined ? renameNode(current, id, next) : current;
		});
		if (refused !== undefined) {
			setRefusal(refused);
			throw new Error(refused);
		}
		setRefusal(undefined);
		void navigate({
			search: (prev) => ({ ...prev, step: next }),
			replace: true,
		});
	};
	return (
		<Editable
			key={id}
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
