import {
	type ComponentProps,
	createContext,
	type ReactElement,
	type ReactNode,
	use,
} from "react";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuRadioGroup,
	ContextMenuRadioItem,
	ContextMenuSeparator,
	ContextMenuSub,
	ContextMenuSubContent,
	ContextMenuSubTrigger,
	ContextMenuTrigger,
} from "@/ui/context-menu";
import {
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from "@/ui/dropdown-menu";

// A card's menu items are written once and drawn in its ⋯ menu or its right-click menu,
// each in that menu's own look; the two share base-ui's menu parts.
const InContextMenu = createContext(false);

export function CardMenuItem(props: ComponentProps<typeof DropdownMenuItem>) {
	return use(InContextMenu) ? (
		<ContextMenuItem {...props} />
	) : (
		<DropdownMenuItem {...props} />
	);
}

export function CardMenuSeparator() {
	return use(InContextMenu) ? (
		<ContextMenuSeparator />
	) : (
		<DropdownMenuSeparator />
	);
}

export function CardMenuSub({
	label,
	disabled,
	children,
}: {
	label: ReactNode;
	disabled?: boolean;
	children: ReactNode;
}) {
	return use(InContextMenu) ? (
		<ContextMenuSub>
			<ContextMenuSubTrigger disabled={disabled}>{label}</ContextMenuSubTrigger>
			<ContextMenuSubContent>{children}</ContextMenuSubContent>
		</ContextMenuSub>
	) : (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger disabled={disabled}>
				{label}
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent>{children}</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}

export function CardMenuRadioGroup(
	props: ComponentProps<typeof DropdownMenuRadioGroup>,
) {
	return use(InContextMenu) ? (
		<ContextMenuRadioGroup {...props} />
	) : (
		<DropdownMenuRadioGroup {...props} />
	);
}

export function CardMenuRadioItem(
	props: ComponentProps<typeof DropdownMenuRadioItem>,
) {
	return use(InContextMenu) ? (
		<ContextMenuRadioItem {...props} />
	) : (
		<DropdownMenuRadioItem {...props} />
	);
}

/**
 * Opens `items` at the pointer on a right-click anywhere on `render`, and from the
 * keyboard's context menu key on it. A text field keeps the browser's menu, and an
 * element with a right-click menu of its own keeps that one.
 */
export function CardContextMenu({
	items,
	render,
}: {
	items: ReactNode;
	render: ReactElement;
}) {
	return (
		<ContextMenu
			onOpenChange={(open, details) => {
				const target = details.event?.target;
				if (
					open &&
					target instanceof Element &&
					target.closest(
						"input, textarea, [contenteditable='true'], [data-slot='context-menu-trigger']:not([data-card-menu])",
					)
				)
					details.cancel();
			}}
		>
			<ContextMenuTrigger
				data-card-menu
				className="select-auto"
				render={render}
				// Not every system turns these keys into a right-click, macOS among them.
				onKeyDown={(event) => {
					if (
						event.key !== "ContextMenu" &&
						!(event.shiftKey && event.key === "F10")
					)
						return;
					const target = event.target;
					if (!(target instanceof Element)) return;
					event.preventDefault();
					const box = target.getBoundingClientRect();
					target.dispatchEvent(
						new MouseEvent("contextmenu", {
							bubbles: true,
							cancelable: true,
							clientX: box.left,
							clientY: box.bottom,
						}),
					);
				}}
			/>
			<ContextMenuContent className="min-w-50">
				<InContextMenu value>{items}</InContextMenu>
			</ContextMenuContent>
		</ContextMenu>
	);
}
