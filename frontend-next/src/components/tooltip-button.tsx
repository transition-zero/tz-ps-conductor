import type { ComponentProps } from "react";
import { Button } from "@/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export function TooltipButton({
	label,
	side,
	container,
	children,
	...props
}: ComponentProps<typeof Button> &
	Pick<ComponentProps<typeof TooltipContent>, "side" | "container"> & {
		label: string;
	}) {
	return (
		<Tooltip
			onOpenChange={(_, details) => {
				if (details.reason === "escape-key") details.allowPropagation();
			}}
		>
			<TooltipTrigger render={<Button aria-label={label} {...props} />}>
				{children}
			</TooltipTrigger>
			<TooltipContent side={side} container={container}>
				{label}
			</TooltipContent>
		</Tooltip>
	);
}
