import { useLingui } from "@lingui/react/macro";
import { useFormatForDisplay, useHotkey } from "@tanstack/react-hotkeys";
import { useRef, useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { CommandPalette } from "@/features/palette/command-palette";
import { track } from "@/features/product-tips/track";
import { Button } from "@/ui/button";
import { SearchIcon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";

export function SearchPill() {
	const { t } = useLingui();
	const formatForDisplay = useFormatForDisplay();
	const [open, setOpen] = useState(false);
	const pill = useRef<HTMLButtonElement>(null);
	const returnFocus = useRef<HTMLElement | null>(null);

	// Base UI hides the app under aria-hidden while one of its modals is open; the
	// map's Full view is a modal of its own. ⌘K stacks no dialog over either.
	const behindModal = () =>
		pill.current?.closest('[aria-hidden="true"]') != null ||
		document.querySelector('[aria-modal="true"]') !== null;

	useHotkey(
		"Mod+K",
		(event) => {
			if (!open && behindModal()) return;
			event.preventDefault();
			event.stopPropagation();
			if (open) setOpen(false);
			else {
				returnFocus.current =
					document.activeElement instanceof HTMLElement
						? document.activeElement
						: null;
				setOpen(true);
				track("search_opened", { via: "shortcut" });
			}
		},
		{
			ignoreInputs: false,
			requireReset: true,
			preventDefault: false,
			stopPropagation: false,
		},
	);

	return (
		<>
			{/* The hint sits beside the button, not in it: the accessibility audit
			    counts aria-hidden text as visible, and then wants "K" in the name. */}
			<div className="relative me-2 shrink-0">
				<Button
					ref={pill}
					variant="ghost"
					aria-label={t`Search`}
					aria-haspopup="dialog"
					aria-expanded={open}
					aria-keyshortcuts={ON_MAC ? "Meta+K" : "Control+K"}
					onClick={() => {
						returnFocus.current = pill.current;
						setOpen(true);
						track("search_opened", { via: "search_pill" });
					}}
					className="h-9 w-50 justify-start gap-2.5 rounded-lg bg-foreground/7 ps-3 pe-3.5 font-normal text-muted-foreground hover:bg-foreground/10 hover:text-muted-foreground aria-expanded:bg-foreground/10 @max-3xl/bar:w-35 @max-lg/bar:w-9 @max-lg/bar:justify-center @max-lg/bar:px-0"
				>
					<SearchIcon className="text-foreground-secondary" />
					<span className="flex-1 truncate text-start @max-lg/bar:hidden">
						{t`Search`}
					</span>
				</Button>
				<Kbd
					aria-hidden
					className="absolute end-3.5 top-1/2 -translate-y-1/2 @max-3xl/bar:hidden"
				>
					{formatForDisplay("Mod+K", {
						separatorToken: ON_MAC ? "" : null,
					})}
				</Kbd>
			</div>
			<CommandPalette
				open={open}
				onOpenChange={setOpen}
				returnFocus={returnFocus}
			/>
		</>
	);
}
