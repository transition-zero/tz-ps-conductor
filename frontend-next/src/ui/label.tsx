import type * as React from "react";
import { cn } from "@/lib/utils";

function Label({
	className,
	htmlFor,
	children,
	...props
}: React.ComponentProps<"label">) {
	return (
		<label
			data-slot="label"
			htmlFor={htmlFor}
			className={cn(
				"text-sm font-medium text-foreground-secondary select-none",
				className,
			)}
			{...props}
		>
			{children}
		</label>
	);
}

export { Label };
