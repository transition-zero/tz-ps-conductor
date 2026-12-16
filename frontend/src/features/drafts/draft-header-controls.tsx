import { useLingui } from "@lingui/react/macro";
import { useCallback, useLayoutEffect, useRef } from "react";
import { trackUndone } from "@/features/components/track-edits";
import { ON_MAC } from "@/features/drafts/constants";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useCanUndo, useDraftUndo } from "@/features/drafts/use-draft-undo";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { useUndoShortcut } from "@/features/drafts/use-undo-shortcut";
import { changeCount } from "@/features/drafts/utils";
import { VERSION_CHIP_ID } from "@/features/shell/constants";
import { Button } from "@/ui/button";
import { Undo2Icon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

// `shortcut` is false for a second copy, such as Full view's, while the header's copy
// stays mounted beneath it and owns ⌘Z.
export function DraftHeaderControls({
	project,
	name,
	shortcut = true,
}: {
	project: string;
	name: string;
	shortcut?: boolean;
}) {
	const { t } = useLingui();
	const count = changeCount(useDraftRecord(project, name));
	// The Stale band carries Discard while the draft is stale.
	const stale = useStaleDraft(project, name) !== undefined;
	const canUndo = useCanUndo(project, name);
	const undo = useCallback(
		() => useDraftUndo.getState().undo(project, name),
		[project, name],
	);
	const undoByShortcut = useCallback(() => {
		undo();
		trackUndone("undo_shortcut");
	}, [undo]);
	useUndoShortcut(undoByShortcut, shortcut && canUndo);
	return (
		<>
			{count > 0 && !stale && (
				<Button
					variant="ghost"
					onClick={() => useDiscardDraft.getState().open({ project, name })}
				>
					{t`Discard`}
				</Button>
			)}
			{canUndo && (
				<UndoButton
					onUndo={() => {
						undo();
						trackUndone("undo_button");
					}}
				/>
			)}
		</>
	);
}

function UndoButton({ onUndo }: { onUndo: () => void }) {
	const { t } = useLingui();
	const ref = useRef<HTMLButtonElement>(null);
	// A layout cleanup runs before the button leaves the page, while it still holds focus.
	useLayoutEffect(() => {
		const button = ref.current;
		return () => {
			if (button === null || button !== document.activeElement) return;
			// The chip is absent while the version cannot be read. Full view draws its own.
			const chip = (
				button.closest("[role=dialog]") ?? document
			).querySelector<HTMLElement>(`#${VERSION_CHIP_ID}`);
			if (chip !== null) {
				chip.focus();
				return;
			}
			// After the commit: the undo that empties the draft also swaps Save version
			// for Solve, so a control picked now can leave the page with the focus.
			const row = button.parentElement;
			queueMicrotask(() => {
				const active = document.activeElement;
				if (active !== null && active !== document.body) return;
				[...(row?.querySelectorAll("button") ?? [])]
					.find((each) => each.isConnected && !each.disabled)
					?.focus();
			});
		};
	}, []);
	return (
		<Tooltip>
			<TooltipTrigger
				ref={ref}
				render={
					<Button
						variant="ghost"
						size="icon"
						aria-label={t`Undo last edit`}
						onClick={onUndo}
					/>
				}
			>
				<Undo2Icon strokeWidth={1.75} />
			</TooltipTrigger>
			<TooltipContent side="bottom">
				{t`Undo last edit`}
				<Kbd>{ON_MAC ? t`⌘Z` : t`Ctrl+Z`}</Kbd>
			</TooltipContent>
		</Tooltip>
	);
}
