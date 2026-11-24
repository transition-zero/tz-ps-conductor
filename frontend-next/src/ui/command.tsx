import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useLingui } from "@lingui/react/macro";
import { Command as CommandPrimitive, useCommandState } from "cmdk";
import * as React from "react";
import { cn } from "@/lib/utils";
import { DialogOverlay, DialogPortal } from "@/ui/dialog";
import { CornerDownLeftIcon, Loader2Icon, SearchIcon } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

function Command({
	className,
	...props
}: Omit<React.ComponentProps<typeof CommandPrimitive>, "label">) {
	const { t } = useLingui();
	return (
		<CommandPrimitive
			data-slot="command"
			className={cn(
				"flex size-full flex-col overflow-hidden text-foreground",
				className,
			)}
			{...props}
			label={t`Search`}
		/>
	);
}

function CommandDialog({
	children,
	className,
	finalFocus,
	...props
}: Omit<DialogPrimitive.Root.Props, "children"> &
	Pick<DialogPrimitive.Popup.Props, "finalFocus"> & {
		className?: string;
		children: React.ReactNode;
	}) {
	const { t } = useLingui();
	return (
		<DialogPrimitive.Root data-slot="dialog" {...props}>
			<DialogPortal>
				<DialogOverlay />
				<DialogPrimitive.Viewport
					data-slot="command-dialog-viewport"
					className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto px-4 pt-[14vh] pb-10"
				>
					<DialogPrimitive.Popup
						data-slot="command-dialog"
						className={cn(
							"w-[720px] max-w-full overflow-hidden rounded-[20px] bg-card text-card-foreground shadow-menu duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
							className,
						)}
						finalFocus={finalFocus}
					>
						<DialogPrimitive.Title className="sr-only">
							{t`Command palette`}
						</DialogPrimitive.Title>
						<DialogPrimitive.Description className="sr-only">
							{t`Type to search.`}
						</DialogPrimitive.Description>
						<DialogPrimitive.Close className="sr-only" tabIndex={-1}>
							{t`Close`}
						</DialogPrimitive.Close>
						{children}
					</DialogPrimitive.Popup>
				</DialogPrimitive.Viewport>
			</DialogPortal>
		</DialogPrimitive.Root>
	);
}

function CommandInput({
	className,
	children,
	pending = false,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
	children?: React.ReactNode;
	pending?: boolean;
}) {
	const input = React.useRef<HTMLInputElement>(null);
	useCommandState((state) => state.value);
	// cmdk points aria-activedescendant only at a selection it made itself, never at
	// one a controlled `value` made.
	React.useLayoutEffect(() => {
		const box = input.current;
		const list = document.getElementById(
			box?.getAttribute("aria-controls") ?? "",
		);
		const id = list?.querySelector('[cmdk-item][aria-selected="true"]')?.id;
		for (const element of [box, list])
			if (id) element?.setAttribute("aria-activedescendant", id);
			else element?.removeAttribute("aria-activedescendant");
	});
	return (
		<div data-slot="command-input-wrapper" className="p-2.5 pb-1">
			<div className="flex h-12 items-center gap-3 rounded-[12px] bg-background px-4">
				{pending ? (
					<Loader2Icon className="size-5 shrink-0 animate-spin text-foreground-secondary" />
				) : (
					<SearchIcon className="size-5 shrink-0 text-foreground-secondary" />
				)}
				<CommandPrimitive.Input
					ref={input}
					data-slot="command-input"
					className={cn(
						"h-full min-w-0 flex-1 bg-transparent text-[17px] outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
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
}: Omit<React.ComponentProps<typeof CommandPrimitive.List>, "label">) {
	const { t } = useLingui();
	return (
		<ScrollArea
			className="flex max-h-[min(520px,62vh)] min-h-0 flex-col"
			viewportClassName="scroll-py-3"
		>
			<CommandPrimitive.List
				data-slot="command-list"
				className={cn("px-3 pb-3 outline-none", className)}
				{...props}
				label={t`Results`}
			/>
		</ScrollArea>
	);
}

function CommandEmpty({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
	return (
		<CommandPrimitive.Empty
			data-slot="command-empty"
			className={cn(
				"px-3 py-8 text-center text-[15px] text-muted-foreground",
				className,
			)}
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
				"mb-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pt-3.5 **:[[cmdk-group-heading]]:pb-1.5 **:[[cmdk-group-heading]]:text-[13px] **:[[cmdk-group-heading]]:font-semibold **:[[cmdk-group-heading]]:text-foreground",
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
			className={cn("-mx-3 h-px bg-border", className)}
			{...props}
		/>
	);
}

function CommandItem({
	className,
	children,
	...props
}: Omit<React.ComponentProps<typeof CommandPrimitive.Item>, "asChild">) {
	return (
		<CommandPrimitive.Item
			data-slot="command-item"
			className={cn(
				"group/command-item relative flex h-10 cursor-default items-center gap-3 rounded-[12px] px-3 text-[15px] outline-hidden select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent data-selected:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[17px] [&_svg:not([class*='text-'])]:text-muted-foreground [&_svg]:stroke-[1.75]",
				className,
			)}
			{...props}
		>
			{children}
			<CornerDownLeftIcon className="ms-auto hidden size-[15px] text-foreground-faint group-data-selected/command-item:block group-has-data-[slot=command-shortcut]/command-item:hidden" />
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

export {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
	CommandShortcut,
};
