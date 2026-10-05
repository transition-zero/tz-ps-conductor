// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. The
// app's icon as an inline SVG: the lines take currentColor and the load dot keeps the
// brand yellow. `shadcn add` never touches it.
import { cn } from "cn";
import type { ComponentProps } from "react";

export function AppMark({ className, ...props }: ComponentProps<"svg">) {
	return (
		<svg
			viewBox="0 0 64 64"
			aria-hidden="true"
			className={cn("text-primary dark:text-foreground", className)}
			{...props}
		>
			<g
				stroke="currentColor"
				strokeWidth="3"
				strokeLinecap="round"
				fill="none"
			>
				<path d="M22 32 V17 M42 32 V17 M32 32 V47" />
			</g>
			<g fill="currentColor">
				<circle cx="22" cy="15" r="5.5" />
				<circle cx="42" cy="15" r="5.5" />
			</g>
			<rect x="10" y="29" width="44" height="6" rx="3" fill="currentColor" />
			<circle cx="32" cy="48" r="7" className="fill-tz-yellow" />
		</svg>
	);
}
