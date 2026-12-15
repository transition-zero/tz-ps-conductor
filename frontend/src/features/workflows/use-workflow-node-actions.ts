import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import { useContext } from "react";
import {
	findMoveGap,
	findNode,
	findPlace,
	type Gap,
	getBlock,
	listOwners,
	listShown,
	moveToGap,
	removeNode,
} from "@/features/workflows/form";
import {
	findFunction,
	findResultReader,
	type InlineBlocked,
	inlineCall,
	makeFunction,
} from "@/features/workflows/functions";
import { joinPath, splitPath } from "@/features/workflows/run-keys";
import { findReadBreak, type ReadBreak } from "@/features/workflows/scope";
import {
	type Blocked,
	findStep,
	insertCopy,
	readsByPosition,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useWorkflowAnnouncer } from "@/features/workflows/use-workflow-announcer";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFunctionSelection } from "@/features/workflows/use-workflow-function-selection";
import {
	gapKey,
	useWorkflowPicker,
} from "@/features/workflows/use-workflow-picker";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * What the menu, the shortcuts, the drag and the Step tab do to the node the use `path`
 * draws. Each change works from the form it is given; a duplicate or a move selects and
 * focuses the node in the same use, and a delete focuses the node after it, else the one
 * before, else what holds it.
 */
export function useWorkflowNodeActions(path: string) {
	const { calls, id } = splitPath(path);
	const prefix = calls.map((call) => `${call}/`).join("");
	const { t } = useLingui();
	const { form, edit, isReadOnly } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const navigate = routeApi.useNavigate();
	const selected = routeApi.useSearch({ select: (search) => search.step });
	const stop = useContext(WorkflowTreeStop);
	const signatures = useFunctionSignatures();
	const { select: selectFunction } = useWorkflowFunctionSelection();
	const place = form === null ? undefined : findPlace(form, id);
	const node = form === null ? undefined : findNode(form, id);
	const shown =
		form === null || place === undefined
			? []
			: listShown(getBlock(form, place.block));
	// An unused function's frame is drawn only while it is selected, so a change that
	// clears the selection of a step in it selects the function.
	const frame = calls.length === 0 ? place?.block.function : undefined;
	const select = (next: string) => {
		const at = joinPath(prefix, next);
		void navigate({
			search: (prev) => ({ ...prev, step: at, function: undefined }),
			replace: true,
		});
		stop.focus(at);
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
		canMakeFunction: () =>
			calls.length === 0 &&
			place?.block.function === undefined &&
			node !== undefined &&
			node.kind !== "call" &&
			(form === null ||
				steps === undefined ||
				makeFunction(form, steps, id, signatures) !== undefined),
		canInline:
			form !== null &&
			node?.kind === "call" &&
			findFunction(form, node.function) !== undefined,
		isInFunction: place?.block.function !== undefined,
		makeFunction: () => {
			if (steps === undefined) return;
			let name: string | undefined;
			edit((current) => {
				const made = makeFunction(current, steps, id, signatures);
				name = made?.name;
				return made?.form ?? current;
			});
			if (name !== undefined) selectFunction(name);
		},
		inline: () => {
			if (steps === undefined) return;
			let blocked: InlineBlocked | undefined;
			edit((current) => {
				const inlined = inlineCall(current, steps, id);
				if ("blockedBy" in inlined) {
					blocked = inlined;
					return current;
				}
				return inlined.form;
			});
			if (blocked !== undefined) {
				const fn = node?.kind === "call" ? node.function : id;
				const reader = blocked.blockedBy;
				const frame = blocked.blockedBy;
				const loop = blocked.blockedBy;
				const value = blocked.blockedBy;
				const titles: Record<InlineBlocked["reason"], string> = {
					entry: t`${id} cannot be inlined: the first step of ${fn} would read another network.`,
					reader: t`${id} cannot be inlined: ${reader} after it reads it.`,
					last: t`${id} cannot be inlined: ${frame} would give the last step of ${fn}, not what ${fn} gives.`,
					loop: t`${id} cannot be inlined: ${loop} in ${fn} would read a value from outside the loop.`,
					value: t`${id} cannot be inlined: ${value} would read a plain value where only a reference can be read.`,
					name: t`${id} cannot be inlined: a step of ${fn} would take a name the workflow's code already uses.`,
					unbound: t`${id} cannot be inlined: it gives no value for a parameter of ${fn} that has no default.`,
				};
				toast.add({ title: titles[blocked.reason], type: "error" });
				return;
			}
			const held = selected === undefined ? undefined : splitPath(selected);
			if (held !== undefined && (held.id === id || held.calls.includes(id)))
				void navigate({
					search: (prev) => ({
						...prev,
						step: undefined,
						...(frame !== undefined && { function: frame }),
					}),
					replace: true,
				});
		},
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
					.setOpenAt(gapKey({ block: place.block, after: id }, prefix));
		},
		duplicate: () => {
			if (steps === undefined) return;
			let copy: string | undefined;
			let blocked: Blocked | undefined;
			edit((current) => {
				const copied = insertCopy(current, steps, id, signatures);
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
				const reader = findResultReader(current, id);
				if (reader !== undefined) {
					refusal = t`${id} cannot be deleted: the function ${reader} gives it.`;
					return current;
				}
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
			const held = selected === undefined ? undefined : splitPath(selected);
			if (
				held !== undefined &&
				[...held.calls, held.id].some(
					(segment) => segment === id || listOwners(form, segment).includes(id),
				)
			)
				void navigate({
					search: (prev) => ({
						...prev,
						step: undefined,
						...(frame !== undefined && { function: frame }),
					}),
					replace: true,
				});
			if (next != null) stop.focus(joinPath(prefix, next));
			else if (calls.length > 0) stop.focus(prefix.slice(0, -1));
		},
	};
}
