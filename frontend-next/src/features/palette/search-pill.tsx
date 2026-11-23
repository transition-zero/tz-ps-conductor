import { useLingui } from "@lingui/react/macro";
import { useFormatForDisplay, useHotkey } from "@tanstack/react-hotkeys";
import { useRef, useState } from "react";
import {
	CommandPalette,
	CommandPaletteKbd,
} from "@/features/palette/command-palette";
import { Button } from "@/ui/button";
import { SearchIcon } from "@/ui/icons";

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
		() => {
			if (open) setOpen(false);
			else if (!behindModal()) {
				returnFocus.current =
					document.activeElement instanceof HTMLElement
						? document.activeElement
						: null;
				setOpen(true);
			}
		},
		{ ignoreInputs: false },
	);

	return (
		<>
			<Button
				ref={pill}
				variant="outline"
				size="lg"
				aria-label={t`Search`}
				onClick={() => {
					returnFocus.current = pill.current;
					setOpen(true);
				}}
				className="w-50 justify-start gap-2.5 rounded-md ps-3 pe-3.5 font-normal text-muted-foreground @max-3xl/bar:w-35 @max-lg/bar:w-10 @max-lg/bar:justify-center @max-lg/bar:px-0"
			>
				<SearchIcon className="text-foreground-secondary" />
				<span className="flex-1 truncate text-start @max-lg/bar:hidden">
					{t`Search`}
				</span>
				<CommandPaletteKbd className="@max-3xl/bar:hidden">
					{formatForDisplay("Mod+K")}
				</CommandPaletteKbd>
			</Button>
			<CommandPalette
				open={open}
				onOpenChange={setOpen}
				returnFocus={returnFocus}
			/>
		</>
	);
}
