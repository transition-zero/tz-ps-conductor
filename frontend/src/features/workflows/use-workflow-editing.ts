import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { useCallback } from "react";
import { holdsFunctions } from "@/features/workflows/form";
import { useEditedSlot } from "@/features/workflows/use-edited-slot";
import { useShownWorkflow } from "@/features/workflows/use-shown-workflow";
import { useViewedForm } from "@/features/workflows/use-viewed-form";
import {
	type DraftSlot,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowView } from "@/features/workflows/use-workflow-view";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export interface WorkflowEditing {
	form: WorkflowForm | null;
	// Edits under one `coalesce` key in a quick run are one undo step.
	edit: (
		change: (form: WorkflowForm) => WorkflowForm,
		coalesce?: string,
	) => void;
	slot: DraftSlot;
	// The stored version the edits build on; none for a workflow never saved.
	baseVersionId?: string;
	// `edit` changes nothing: an earlier version or a run is shown, and `form` is its form,
	// or the form defines or calls a function, which the canvas does not draw.
	isReadOnly: boolean;
}

const readOnlyEdit = () => {};

/** The form the editor shows, and how to change it: each change lands in its draft. */
export function useWorkflowEditing(): WorkflowEditing {
	const { project, workflow } = routeApi.useParams();
	const opens = routeApi.useRouteContext({
		select: (context) => context.opens,
	});
	const slot = useEditedSlot(project, workflow, opens);
	const view = useWorkflowView();
	const shownForm = useShownWorkflow(project, workflow, slot)?.form ?? null;
	const stored = useQuery({
		...storedWorkflowQueryOptions(project, workflow),
		staleTime: "static",
		enabled: slot === "stored",
	}).data;
	const baseVersionId =
		useWorkflowDrafts(
			(state) =>
				workflowDraftOf(state.drafts, project, workflow, slot)?.baseVersionId,
		) ?? stored?.version.version_id;
	const edit = useCallback(
		(change: (form: WorkflowForm) => WorkflowForm, coalesce?: string) =>
			useWorkflowDrafts.getState().edit(project, workflow, slot, change, {
				coalesce,
				base:
					stored?.workflow != null
						? {
								form: stored.workflow,
								baseVersionId: stored.version.version_id,
							}
						: undefined,
			}),
		[project, workflow, slot, stored],
	);
	const isViewing = view.kind !== "editing";
	const isReadOnly =
		isViewing || (shownForm !== null && holdsFunctions(shownForm));
	const viewedForm = useViewedForm(view);
	return {
		form: isViewing ? viewedForm : shownForm,
		edit: isReadOnly ? readOnlyEdit : edit,
		slot,
		baseVersionId: slot === "stored" ? baseVersionId : undefined,
		isReadOnly,
	};
}
