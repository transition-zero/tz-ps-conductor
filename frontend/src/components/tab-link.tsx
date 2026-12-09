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
				"relative flex h-10 items-center gap-2 px-3 text-sm whitespace-nowrap text-foreground-secondary transition-colors hover:text-foreground",
				"after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:scale-x-0 after:bg-border-strong hover:after:scale-x-100 motion-safe:after:transition-transform motion-safe:after:duration-220 motion-safe:after:ease-out-quint",
				"aria-[current=page]:font-emphasis aria-[current=page]:text-foreground aria-[current=page]:after:scale-x-100 aria-[current=page]:after:bg-brand motion-safe:aria-[current=page]:after:animate-underline-in aria-[current=page]:[&>svg]:text-brand",
				className,
			)}
		/>
	);
});
