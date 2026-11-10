import { createLink } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const TabLink = createLink(function TabAnchor({
	className,
	...props
}: ComponentProps<"a">) {
	return (
		<a
			{...props}
			className={cn(
				"relative flex h-10 items-center gap-2 px-3 text-sm whitespace-nowrap text-foreground-secondary transition-colors hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-2 aria-[current=page]:after:-bottom-px aria-[current=page]:after:h-0.5 aria-[current=page]:after:bg-brand aria-[current=page]:[&>svg]:text-brand",
				className,
			)}
		/>
	);
});
