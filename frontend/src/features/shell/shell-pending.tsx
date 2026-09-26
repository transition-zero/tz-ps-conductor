import { AppMark } from "#/ui/components/app-mark";

export function ShellPending() {
	return (
		<div className="absolute inset-0 grid place-items-center">
			<AppMark
				role="status"
				aria-label="Loading"
				className="size-10 animate-pulse text-primary dark:text-foreground"
			/>
		</div>
	);
}
