import { ChevronDownIcon } from "@transitionzero/ui/icons";
import { cn } from "cn";
import { Button } from "./button";

function SplitButton({ className, ...props }: React.ComponentProps<"div">) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset groups form fields, not two buttons.
		<div
			role="group"
			data-slot="split-button"
			className={cn(
				"inline-flex *:data-[slot=button]:first:rounded-e-none",
				className,
			)}
			{...props}
		/>
	);
}

function SplitButtonTrigger({
	className,
	children,
	...props
}: React.ComponentProps<typeof Button> & { "aria-label": string }) {
	return (
		<Button
			data-slot="split-button-trigger"
			className={cn(
				"w-8 rounded-s-none border-s-primary-foreground/25 px-0",
				className,
			)}
			{...props}
		>
			{children ?? <ChevronDownIcon />}
		</Button>
	);
}

export { SplitButton, SplitButtonTrigger };
