import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@transitionzero/ui/components/dialog";
import {
	CheckIcon,
	CornerDownLeftIcon,
	SearchIcon,
} from "@transitionzero/ui/icons";
import { Command as CommandPrimitive, useCommandState } from "cmdk";
import { cn } from "cn";
import type * as React from "react";

function Command({
	className,
	size = "sm",
	...props
}: React.ComponentProps<typeof CommandPrimitive> & { size?: "sm" | "md" }) {
	return (
		<CommandPrimitive
			data-slot="command"
			data-size={size}
			className={cn(
				"group/command flex size-full flex-col overflow-hidden bg-popover text-popover-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function CommandDialog({
	title = "Command palette",
	description = "Search for a command to run.",
	children,
	className,
	showCloseButton = false,
	...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
	title?: string;
	description?: string;
	className?: string;
	showCloseButton?: boolean;
	children: React.ReactNode;
}) {
	return (
		<Dialog {...props}>
			<DialogHeader className="sr-only">
				<DialogTitle>{title}</DialogTitle>
				<DialogDescription>{description}</DialogDescription>
			</DialogHeader>
			<DialogContent
				className={cn("top-[14vh] translate-y-0 sm:max-w-[720px]", className)}
				showCloseButton={showCloseButton}
			>
				{children}
			</DialogContent>
		</Dialog>
	);
}

function CommandInput({
	className,
	children,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
	children?: React.ReactNode;
}) {
	return (
		<div
			data-slot="command-input-wrapper"
			className="group-data-[size=md]/command:px-2.5 group-data-[size=md]/command:pt-2.5 group-data-[size=md]/command:pb-1"
		>
			<div
				data-slot="command-input-box"
				className="flex h-10 items-center gap-2 rounded-[10px] bg-background px-3.5 group-data-[size=md]/command:h-12 group-data-[size=md]/command:gap-3 group-data-[size=md]/command:rounded-xl group-data-[size=md]/command:px-4"
			>
				<SearchIcon className="size-[15px] shrink-0 text-muted-foreground group-data-[size=md]/command:size-5" />
				<CommandPrimitive.Input
					data-slot="command-input"
					className={cn(
						"min-w-0 flex-1 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 group-data-[size=md]/command:text-[17px]",
						className,
					)}
					{...props}
				/>
				{children}
			</div>
		</div>
	);
}

function CommandList({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
	// A listbox with no options fails axe, so an empty result hides it and leaves
	// CommandEmpty, which sits beside the list, not in it.
	const empty = useCommandState((state) => state.filtered.count === 0);
	return (
		<CommandPrimitive.List
			data-slot="command-list"
			hidden={empty}
			className={cn(
				"no-scrollbar max-h-96 scroll-py-1 overflow-x-hidden overflow-y-auto pt-1.5 outline-none group-data-[size=md]/command:max-h-[520px] group-data-[size=md]/command:px-3 group-data-[size=md]/command:pt-0 group-data-[size=md]/command:pb-3",
				className,
			)}
			{...props}
		/>
	);
}

function CommandEmpty({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
	return (
		<CommandPrimitive.Empty
			data-slot="command-empty"
			className={cn("py-6 text-center text-sm", className)}
			{...props}
		/>
	);
}

function CommandGroup({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
	return (
		<CommandPrimitive.Group
			data-slot="command-group"
			className={cn(
				"overflow-hidden text-foreground **:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:pb-1.5 **:[[cmdk-group-heading]]:text-sm **:[[cmdk-group-heading]]:font-semibold **:[[cmdk-group-heading]]:text-foreground-secondary group-data-[size=md]/command:**:[[cmdk-group-heading]]:px-2 group-data-[size=md]/command:**:[[cmdk-group-heading]]:pt-3.5 group-data-[size=md]/command:**:[[cmdk-group-heading]]:text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function CommandSeparator({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
	return (
		<CommandPrimitive.Separator
			data-slot="command-separator"
			aria-hidden
			className={cn("-mx-2 my-1.5 h-px w-auto bg-border", className)}
			{...props}
		/>
	);
}

// cmdk matches on the item's text, which would take in the hidden "current"; an item
// whose children are not a plain string passes its own `value`.
function CommandItem({
	className,
	children,
	value = typeof children === "string" ? children : undefined,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Item> & {
	"data-checked"?: boolean;
}) {
	return (
		<CommandPrimitive.Item
			data-slot="command-item"
			value={value}
			className={cn(
				"group/command-item relative flex h-10 cursor-default items-center gap-3 rounded-xl px-3 text-sm font-medium outline-hidden select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent data-selected:text-foreground group-data-[size=md]/command:text-[15px] group-data-[size=md]/command:font-normal [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 group-data-[size=md]/command:[&_svg:not([class*='size-'])]:size-[17px] data-selected:**:[svg]:text-foreground",
				className,
			)}
			{...props}
		>
			{children}
			{props["data-checked"] && <span className="sr-only">current</span>}
			<CheckIcon className="ms-auto size-4! opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100 group-data-[size=md]/command:hidden" />
			<CornerDownLeftIcon
				data-slot="command-enter"
				className="ms-auto hidden size-[15px]! group-data-[size=md]/command:group-data-selected/command-item:block"
			/>
		</CommandPrimitive.Item>
	);
}

function CommandShortcut({
	className,
	...props
}: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="command-shortcut"
			className={cn(
				"ms-auto text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function CommandMeta({ className, ...props }: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="command-meta"
			className={cn("text-sm text-foreground", className)}
			{...props}
		/>
	);
}

function CommandFooter({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="command-footer"
			className={cn(
				"flex h-11 shrink-0 items-center gap-5 border-t border-border px-6 text-sm *:flex *:items-center *:gap-1.5",
				className,
			)}
			{...props}
		/>
	);
}

export {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandFooter,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandMeta,
	CommandSeparator,
	CommandShortcut,
};
