import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import { useContext } from "react";
import {
	findMoveGap,
	findPlace,
	type Gap,
	getBlock,
	listOwners,
	listShown,
	moveToGap,
	removeNode,
} from "@/features/workflows/form";
import { findReadBreak, type ReadBreak } from "@/features/workflows/scope";
import {
	type Blocked,
	findStep,
	insertCopy,
	readsByPosition,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useWorkflowAnnouncer } from "@/features/workflows/use-workflow-announcer";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	gapKey,
	useWorkflowPicker,
} from "@/features/workflows/use-workflow-picker";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * What the menu, the shortcuts, the drag and the Step tab do to the node `id`. Each
 * change works from the form it is given; a duplicate or a move selects and focuses the
 * node, and a delete focuses the node after it, else the one before.
 */
export function useWorkflowNodeActions(id: string) {
	const { t } = useLingui();
	const { form, edit, isReadOnly } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const navigate = routeApi.useNavigate();
	const selected = routeApi.useSearch({ select: (search) => search.step });
	const stop = useContext(WorkflowTreeStop);
	const place = form === null ? undefined : findPlace(form, id);
	const shown =
		form === null || place === undefined
			? []
			: listShown(getBlock(form, place.block));
	const select = (next: string) => {
		void navigate({
			search: (prev) => ({ ...prev, step: next }),
			replace: true,
		});
		stop.focus(next);
	};
	const move = (change: Parameters<typeof edit>[0]) => {
		let broken: ReadBreak | undefined;
		let isMoved = false;
		edit((current) => {
			const next = change(current);
			broken = findReadBreak(current, next, steps);
			isMoved = broken === undefined && next !== current;
			return broken === undefined ? next : current;
		});
		if (broken !== undefined) {
			const frame = broken.blockedBy;
			const reasons: Record<ReadBreak["reason"], string> = {
				tests: t`${id} cannot move there: the stop test of ${frame} reads it.`,
				condition: t`${id} cannot move there: the condition of ${frame} reads it.`,
				items: t`${id} cannot move there: the items of ${frame} read it.`,
				start: t`${id} cannot move there: the start of ${frame} reads it.`,
			};
			toast.add({ title: reasons[broken.reason], type: "error" });
		}
		select(id);
		return isMoved;
	};
	// A drag's own announcer says what its drop did.
	const moveBy = (delta: -1 | 1) => {
		const isMoved = move((current) => {
			const gap = findMoveGap(current, id, delta);
			return gap === undefined ? current : moveToGap(current, id, gap);
		});
		useWorkflowAnnouncer
			.getState()
			.say(isMoved ? t`${id} was moved.` : t`${id} was put back.`);
	};
	const describeCopyRefusal = ({ blockedBy: frame, reason }: Blocked) => {
		if (frame !== id) {
			if (reason === "reads")
				return t`${id} cannot be duplicated: the first step of ${frame} would read what it gives.`;
			if (reason === "follows")
				return t`${id} cannot be duplicated: a step that reads ${frame} would read what it gives.`;
			return reason === "carries"
				? t`${id} cannot be duplicated: ${frame} would start from what it gives, and its passes give something else.`
				: t`${id} cannot be duplicated: the branches of ${frame} would give different types.`;
		}
		if (reason === "reads")
			return t`${id} cannot be duplicated: the first step of its copy would read what it gives.`;
		if (reason === "follows")
			return t`${id} cannot be duplicated: a step that reads its copy would read what it gives.`;
		return reason === "carries"
			? t`${id} cannot be duplicated: its copy would start from what it gives, and its passes give something else.`
			: t`${id} cannot be duplicated: the branches of its copy would give different types.`;
	};
	// A step the catalog lacks may read the previous result, so a delete points it at
	// the deleted step rather than leaving it to read the one before.
	const readsPrevious = (held: WorkflowStepNode) =>
		findStep(steps, held.step) === undefined || readsByPosition(held, steps);
	return {
		isReadOnly,
		canMoveUp: form !== null && findMoveGap(form, id, -1) !== undefined,
		canMoveDown: form !== null && findMoveGap(form, id, 1) !== undefined,
		hasCatalog: steps !== undefined,
		// Resolved in the form the edit is given, so a gap another tab's write removed
		// moves nothing.
		moveUp: () => moveBy(-1),
		moveDown: () => moveBy(1),
		moveTo: (gap: Gap) => {
			move((current) => moveToGap(current, id, gap));
		},
		addAfter: () => {
			if (place !== undefined)
				useWorkflowPicker
					.getState()
					.setOpenAt(gapKey({ block: place.block, after: id }));
		},
		duplicate: () => {
			if (steps === undefined) return;
			let copy: string | undefined;
			let blocked: Blocked | undefined;
			edit((current) => {
				const copied = insertCopy(current, steps, id);
				if (copied === undefined) return current;
				if ("blockedBy" in copied) {
					blocked = copied;
					return current;
				}
				copy = copied.id;
				return copied.form;
			});
			if (blocked !== undefined)
				toast.add({
					title: describeCopyRefusal(blocked),
					type: "error",
				});
			if (copy !== undefined) select(copy);
		},
		remove: () => {
			if (form === null || steps === undefined) return;
			let refusal: string | undefined;
			let isRemoved = false;
			edit((current) => {
				const removed = removeNode(current, id, readsPrevious);
				if ("blockedBy" in removed) {
					const { blockedBy } = removed;
					refusal = t`${id} cannot be deleted: ${blockedBy} after it reads it.`;
					return current;
				}
				const broken = findReadBreak(current, removed.form, steps);
				if (broken !== undefined) {
					const frame = broken.blockedBy;
					const reasons: Record<ReadBreak["reason"], string> = {
						tests: t`${id} cannot be deleted: the stop test of ${frame} reads it.`,
						condition: t`${id} cannot be deleted: the condition of ${frame} reads it.`,
						items: t`${id} cannot be deleted: the items of ${frame} read it.`,
						start: t`${id} cannot be deleted: the start of ${frame} reads it.`,
					};
					refusal = reasons[broken.reason];
					return current;
				}
				isRemoved = true;
				return removed.form;
			});
			if (refusal !== undefined) {
				toast.add({ title: refusal, type: "error" });
				return;
			}
			if (!isRemoved) return;
			const index = place?.index ?? 0;
			const next =
				shown[index + 1]?.id ?? shown[index - 1]?.id ?? place?.block.owner;
			if (
				selected !== undefined &&
				(selected === id || listOwners(form, selected).includes(id))
			)
				void navigate({
					search: (prev) => ({ ...prev, step: undefined }),
					replace: true,
				});
			if (next != null) stop.focus(next);
		},
	};
}
