import { cn } from "cn";

function Chip({ className, ...props }: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="chip"
			className={cn(
				"inline-flex h-[22px] w-fit shrink-0 items-center gap-1 rounded-badge border border-border px-2 text-xs whitespace-nowrap text-foreground-secondary [&>svg]:size-3 [&>svg]:shrink-0",
				className,
			)}
			{...props}
		/>
	);
}

export { Chip };
