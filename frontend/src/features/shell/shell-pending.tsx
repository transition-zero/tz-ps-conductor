import { AppMark } from "#/ui/components/app-mark";

export function ShellPending() {
	return (
		<output
			aria-label="Loading"
			className="absolute inset-0 grid place-items-center"
		>
			<AppMark className="size-10 animate-pulse text-primary dark:text-foreground" />
		</output>
	);
}
