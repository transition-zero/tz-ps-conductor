import { cn } from "cn";
import type { ComponentProps } from "react";
import { Textarea } from "#/ui/components/textarea";

// Three lines, plus the textarea's padding and border; longer text scrolls.
export function DescriptionTextarea({
	className,
	...props
}: ComponentProps<typeof Textarea>) {
	return (
		<Textarea
			className={cn("max-h-[calc(3lh+1rem+2px)]", className)}
			{...props}
		/>
	);
}
