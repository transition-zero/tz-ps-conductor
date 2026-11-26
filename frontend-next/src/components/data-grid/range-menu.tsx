import { useLingui } from "@lingui/react/macro";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { onMac } from "@/components/data-grid/cell-range";
import type { PasteTarget } from "@/components/data-grid/paste";
import type { CellRange } from "@/components/data-grid/use-cell-range";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuTrigger,
} from "@/ui/context-menu";
import { ScrollArea } from "@/ui/scroll-area";
import { toast } from "@/ui/toast";

export interface DataGridMenuItem {
	label: string;
	shortcut?: string;
	variant?: "destructive";
	disabled?: boolean;
	onSelect: () => void;
}

// The grid's own items, each present only where the grid has the write behind it.
export interface DataGridOwnMenuItems {
	copy: DataGridMenuItem;
	paste?: DataGridMenuItem;
	clear?: DataGridMenuItem;
	fillDown?: DataGridMenuItem;
}

const MAC = onMac();
const COMMAND = MAC ? "⌘" : "Ctrl+";

interface Held {
	range: CellRange;
	target: PasteTarget | undefined;
	// What a write reaches of `range`.
	writes: CellRange | undefined;
}

export function RangeMenu({
	area,
	current,
	writableCurrent,
	press,
	pasteTarget,
	onCopy,
	onPaste,
	onClear,
	onFillDown,
	groups,
	layout,
}: {
	area: ReactElement;
	current: () => CellRange | undefined;
	writableCurrent: () => CellRange | undefined;
	press: (event: Event) => boolean;
	pasteTarget: () => PasteTarget | undefined;
	onCopy: () => void;
	onPaste: ((text: string, target: PasteTarget) => void) | undefined;
	onClear: ((range: CellRange) => void) | undefined;
	onFillDown: ((range: CellRange) => void) | undefined;
	groups: ((range: CellRange) => DataGridMenuItem[][]) | undefined;
	layout:
		| ((
				own: DataGridOwnMenuItems,
				range: CellRange | undefined,
		  ) => DataGridMenuItem[][])
		| undefined;
}) {
	const { t } = useLingui();
	// Held from the menu's opening until it has closed, so its items keep their state
	// through its exit, and the page's groups are built only while it is open.
	const [held, setHeld] = useState<Held>();
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const paste = async (target: PasteTarget) => {
		let text: string;
		try {
			text = await navigator.clipboard.readText();
		} catch {
			toast.add({
				title: t`Couldn't read the clipboard. Use Ctrl/⌘V to paste.`,
				type: "error",
			});
			return;
		}
		if (mounted.current) onPaste?.(text, target);
	};
	const own: DataGridOwnMenuItems = {
		copy: {
			label: t`Copy`,
			shortcut: `${COMMAND}C`,
			disabled: held === undefined,
			onSelect: onCopy,
		},
		...(onPaste !== undefined && {
			paste: {
				label: t`Paste`,
				shortcut: `${COMMAND}V`,
				disabled: held?.target === undefined,
				onSelect: () => {
					if (held?.target !== undefined) void paste(held.target);
				},
			},
		}),
		...(onClear !== undefined && {
			clear: {
				label: t`Clear`,
				shortcut: MAC ? "⌫" : t`Delete`,
				disabled: held?.writes === undefined,
				onSelect: () => held?.writes && onClear(held.writes),
			},
		}),
		...(onFillDown !== undefined && {
			fillDown: {
				label: t`Fill down`,
				shortcut: `${COMMAND}D`,
				disabled: held?.writes === undefined || held.writes.rowIds.length < 2,
				onSelect: () => held?.writes && onFillDown(held.writes),
			},
		}),
	};
	const shown =
		layout !== undefined
			? layout(own, held?.writes)
			: [
					[own.copy, own.paste, own.clear, own.fillDown].filter(
						(item) => item !== undefined,
					),
					...(held?.writes === undefined || groups === undefined
						? []
						: groups(held.writes)),
				];
	return (
		<ContextMenu
			onOpenChange={(open, details) => {
				if (!open) return;
				if (!press(details.event)) {
					details.cancel();
					return;
				}
				const range = current();
				setHeld(
					range === undefined
						? undefined
						: { range, writes: writableCurrent(), target: pasteTarget() },
				);
			}}
			onOpenChangeComplete={(open) => {
				if (!open) setHeld(undefined);
			}}
		>
			<ContextMenuTrigger render={area} />
			<ContextMenuContent className="min-w-56" side="inline-end" sideOffset={0}>
				<ScrollArea className="min-h-0">
					{shown
						.filter((group) => group.length > 0)
						.map((group, index) => [
							...(index === 0
								? []
								: [
										<ContextMenuSeparator
											key={`${group[0]?.label}/separator`}
										/>,
									]),
							...group.map((item) => (
								<ContextMenuItem
									key={item.label}
									variant={item.variant}
									disabled={item.disabled}
									onClick={item.onSelect}
								>
									{item.label}
									{item.shortcut !== undefined && (
										<ContextMenuShortcut>{item.shortcut}</ContextMenuShortcut>
									)}
								</ContextMenuItem>
							)),
						])}
				</ScrollArea>
			</ContextMenuContent>
		</ContextMenu>
	);
}
