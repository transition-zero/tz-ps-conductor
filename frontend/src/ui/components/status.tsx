// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. A status dot,
// alone or leading a pill, coloured by tone. `shadcn add` never touches it.
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import type { ComponentProps } from "react";

export type Tone =
	| "neutral"
	| "muted"
	| "active"
	| "success"
	| "info"
	| "halted"
	| "warning"
	| "danger";

const TONE: Record<Tone, string> = {
	neutral: "bg-muted-foreground",
	muted: "bg-muted-foreground/50",
	active: "bg-primary",
	success: "bg-success",
	info: "bg-info",
	halted: "bg-halted",
	warning: "bg-warning",
	danger: "bg-destructive",
};

export function StatusDot({
	tone,
	pulse = false,
	className,
	...props
}: ComponentProps<"span"> & { tone: Tone; pulse?: boolean }) {
	return (
		<span
			data-tone={tone}
			className={cn(
				"size-2 shrink-0 rounded-full",
				TONE[tone],
				pulse && "motion-safe:animate-pulse",
				className,
			)}
			{...props}
		/>
	);
}

export function StatusPill({
	tone,
	pulse,
	children,
	className,
	render,
	...props
}: useRender.ComponentProps<"span"> & { tone: Tone; pulse?: boolean }) {
	return useRender({
		defaultTagName: "span",
		props: mergeProps<"span">(
			{
				className: cn(
					"inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2 text-foreground text-xs",
					className,
				),
				children: (
					<>
						<StatusDot tone={tone} pulse={pulse} />
						{children}
					</>
				),
			},
			props,
		),
		render,
	});
}
