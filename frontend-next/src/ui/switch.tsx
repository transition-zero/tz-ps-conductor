import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "@/lib/utils";

function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
	return (
		<SwitchPrimitive.Root
			data-slot="switch"
			className={cn(
				"group/switch relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full border transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary data-checked:bg-primary data-unchecked:border-border-strong data-unchecked:bg-popover data-disabled:cursor-not-allowed data-disabled:opacity-60",
				className,
			)}
			{...props}
		>
			<SwitchPrimitive.Thumb
				data-slot="switch-thumb"
				className="pointer-events-none block size-4 translate-x-[2px] rounded-full transition-transform data-checked:translate-x-[18px] data-checked:bg-background data-unchecked:bg-foreground-faint rtl:-translate-x-[2px] rtl:data-checked:-translate-x-[18px]"
			/>
		</SwitchPrimitive.Root>
	);
}

export { Switch };
