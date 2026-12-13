import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import {
	useBlocker,
	useMatchRoute,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useEditedSlot } from "@/features/workflows/use-edited-slot";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import {
	type DraftSlot,
	type SentDraft,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import {
	handoverOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
import { markShown } from "@/features/workflows/utils";
import { forgetRenameFollowedFrom } from "@/features/workflows/workflow-renames";
import { toast } from "@/ui/toast";

const opensDraft = (search: object) =>
	"draft" in search && search.draft === true;

/**
 * Asks before the editor is left for another page, or for the other slot of its name,
 * while its draft holds edits; a change of step or tab never asks. A create opens its
 * stored workflow without asking once its edits are moved, but only after Stay while
 * asking. Leave stays, and says so, when the browser refuses the draft; asking ends in
 * leaving once the draft holds no edits. Closing the tab does not ask: the draft is
 * written as the page hides. Nor does leaving while a save in flight carries every edit
 * the draft holds, unless the browser has refused the drafts.
 */
export function useWorkflowLeaveGuard(
	project: string,
	workflow: string,
	opens: DraftSlot,
): {
	isAsking: boolean;
	edits: number;
	stay: () => void;
	leave: () => Promise<void>;
} {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const matchRoute = useMatchRoute();
	const router = useRouter();
	const slot = useEditedSlot(project, workflow, opens);
	const handover = useWorkflowSaved((state) =>
		handoverOf(state.handovers, project, workflow),
	);
	const isGoing = useRef(false);
	const leaving = useRef(0);
	const edits = useWorkflowDrafts((state) =>
		Math.max(
			workflowDraftOf(state.drafts, project, workflow, slot)?.edits ?? 0,
			0,
		),
	);
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) => {
			if (
				current.pathname === next.pathname &&
				opensDraft(current.search) === opensDraft(next.search)
			)
				return false;
			const { drafts, refused } = useWorkflowDrafts.getState();
			const draft = workflowDraftOf(drafts, project, workflow, slot);
			if (draft === undefined || draft.edits <= 0) return false;
			const text = JSON.stringify(draft.form);
			const isSent = queryClient
				.getMutationCache()
				.findAll({
					mutationKey: saveMutationKey(project, workflow),
					status: "pending",
				})
				.some(
					(saving) =>
						(saving.state.variables as SentDraft | undefined)?.text === text,
				);
			return refused || !isSent;
		},
		withResolver: true,
		enableBeforeUnload: false,
		disabled: edits === 0,
	});
	useEffect(() => {
		if (blocker.status !== "blocked" || edits > 0) return;
		isGoing.current = true;
		blocker.proceed();
	}, [blocker, edits]);
	useEffect(() => {
		if (
			opens !== "draft" ||
			handover !== "moved" ||
			blocker.status === "blocked" ||
			isGoing.current
		)
			return;
		const params = { project, workflow };
		const to = "/projects/$project/workflows/$workflow";
		// Without `pending`, a navigation still loading matches the page it leaves.
		const pending = router.state.status === "pending";
		if (!matchRoute({ to, params, search: { draft: true }, pending })) return;
		isGoing.current = true;
		// The create's answer is in the cache as the stored workflow: no read again.
		markShown({ ...params, draft: false, cause: "stay" });
		void navigate({
			from: to,
			to,
			params,
			search: (previous) => ({ ...previous, draft: undefined }),
			replace: true,
			ignoreBlocker: true,
		})
			.catch(() => undefined)
			// Only once this editor shows the stored workflow: until then it would find its
			// draft gone.
			.finally(() =>
				useWorkflowSaved.getState().endHandover(project, workflow),
			);
	}, [
		opens,
		handover,
		blocker,
		project,
		workflow,
		matchRoute,
		navigate,
		router,
	]);
	return {
		isAsking: blocker.status === "blocked",
		edits,
		stay: () => {
			leaving.current += 1;
			// A rename that asked before leaving its changes behind is no longer followed.
			forgetRenameFollowedFrom(project, workflow, opens === "draft");
			if (blocker.status === "blocked") blocker.reset();
		},
		leave: async () => {
			if (blocker.status !== "blocked") return;
			leaving.current += 1;
			const request = leaving.current;
			const isKept = await useWorkflowDrafts.getState().flush();
			if (request !== leaving.current) return;
			if (isKept) {
				isGoing.current = true;
				blocker.proceed();
			} else
				toast.add({
					title: t`Could not keep your changes in this browser. Save or discard them before you leave.`,
					type: "error",
				});
		},
	};
}
