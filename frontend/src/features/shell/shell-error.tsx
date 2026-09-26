import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import {
	type ErrorComponentProps,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { readProblem } from "#/features/projects/problem";
import { ApiError } from "#/sdk/client";
import { Button, buttonVariants } from "#/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";

function describe(error: unknown) {
	const problem = readProblem(error);
	if (problem) {
		return problem.detail;
	}
	// A fetch that never reached the server rejects with a TypeError.
	if (error instanceof ApiError || error instanceof TypeError) {
		return "The server could not be reached.";
	}
	return "Try again, or go back to Projects.";
}

export function ShellError({ error }: ErrorComponentProps) {
	const router = useRouter();
	const queryErrorResetBoundary = useQueryErrorResetBoundary();

	return (
		<Empty className="absolute inset-0">
			<EmptyHeader>
				<EmptyTitle className="text-2xl">Something went wrong</EmptyTitle>
				<EmptyDescription>{describe(error)}</EmptyDescription>
			</EmptyHeader>
			{import.meta.env.DEV && (
				<pre className="max-w-full overflow-auto text-start text-muted-foreground text-xs">
					{error instanceof Error ? error.message : String(error)}
				</pre>
			)}
			<EmptyContent className="flex-row justify-center">
				<Button
					variant="outline"
					onClick={() => {
						queryErrorResetBoundary.reset();
						void router.invalidate();
					}}
				>
					Try again
				</Button>
				<Link to="/projects" className={buttonVariants()}>
					Go to Projects
				</Link>
			</EmptyContent>
		</Empty>
	);
}
