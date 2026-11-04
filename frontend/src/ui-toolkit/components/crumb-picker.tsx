import { ChevronDownIcon } from "@transitionzero/ui/icons";
import { cn } from "cn";
import type * as React from "react";
import { Command, CommandEmpty, CommandInput, CommandList } from "./command";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

function CrumbPicker(props: React.ComponentProps<typeof Popover>) {
	return <Popover data-slot="crumb-picker" {...props} />;
}

function CrumbPickerTrigger({
	className,
	children,
	...props
}: React.ComponentProps<typeof PopoverTrigger>) {
	return (
		<PopoverTrigger
			data-slot="crumb-picker-trigger"
			className={cn(
				"inline-flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-base whitespace-nowrap text-foreground outline-none select-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-accent",
				className,
			)}
			{...props}
		>
			{children}
			<ChevronDownIcon className="size-4 shrink-0" />
		</PopoverTrigger>
	);
}

function CrumbPickerContent({
	className,
	placeholder,
	empty,
	children,
	...props
}: React.ComponentProps<typeof PopoverContent> & {
	placeholder: string;
	empty: React.ReactNode;
}) {
	return (
		<PopoverContent
			data-slot="crumb-picker-content"
			align="start"
			aria-label={placeholder}
			className={cn(
				"w-80 gap-0 rounded-[16px] p-2 shadow-float ring-0 border border-border-strong",
				className,
			)}
			{...props}
		>
			<Command label={placeholder} className="bg-transparent">
				<CommandInput placeholder={placeholder} />
				<CommandList>
					<CommandEmpty>{empty}</CommandEmpty>
					{children}
				</CommandList>
			</Command>
		</PopoverContent>
	);
}

export { CrumbPicker, CrumbPickerContent, CrumbPickerTrigger };
