import { cn } from "cn";

export function DraftDot({ className }: { className?: string }) {
	return (
		<>
			<span
				aria-hidden
				className={cn("size-1.5 shrink-0 rounded-full bg-warning", className)}
			/>
			<span className="sr-only">, unsaved changes</span>
		</>
	);
}
