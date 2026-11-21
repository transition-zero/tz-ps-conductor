import { useLingui } from "@lingui/react/macro";
import { useCallback, useLayoutEffect, useRef } from "react";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useCanUndo, useDraftUndo } from "@/features/drafts/use-draft-undo";
import { useUndoShortcut } from "@/features/drafts/use-undo-shortcut";
import { changeCount } from "@/features/drafts/utils";
import { VERSION_CHIP_ID } from "@/features/shell/constants";
import { Button } from "@/ui/button";
import { Undo2Icon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const ON_MAC =
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad/.test(navigator.userAgent);

export function DraftHeaderControls({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const count = changeCount(useDraftRecord(project, name));
	const canUndo = useCanUndo(project, name);
	const undo = useCallback(
		() => useDraftUndo.getState().undo(project, name),
		[project, name],
	);
	useUndoShortcut(undo, canUndo);
	return (
		<>
			{count > 0 && (
				<Button
					variant="ghost"
					onClick={() => useDiscardDraft.getState().open({ project, name })}
				>
					{t`Discard`}
				</Button>
			)}
			{canUndo && <UndoButton onUndo={undo} />}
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
			// The chip is absent while the version cannot be read.
			const next =
				document.getElementById(VERSION_CHIP_ID) ??
				[...(button.parentElement?.querySelectorAll("button") ?? [])].find(
					(each) => each !== button && !each.disabled,
				);
			next?.focus();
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
