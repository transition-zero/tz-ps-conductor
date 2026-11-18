import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import {
	type ErrorComponentProps,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import { readProblem } from "#/features/forms/problem";
import { Button, buttonVariants } from "#/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";

function describeError(error: unknown) {
	const problem = readProblem(error);
	if (problem) {
		return problem.detail;
	}
	// A fetch that never reached the server rejects with a TypeError; a gateway
	// status is the dev proxy or a load balancer answering for an API that is down.
	if (
		error instanceof TypeError ||
		(error instanceof ApiError && [502, 503, 504].includes(error.status))
	) {
		return "The server could not be reached.";
	}
	if (error instanceof ApiError) {
		return `The server answered ${error.status}.`;
	}
	return "Try again, or go back to Projects.";
}

export function ShellError({ error }: ErrorComponentProps) {
	const router = useRouter();
	const queryErrorResetBoundary = useQueryErrorResetBoundary();

	return (
		<Empty className="absolute inset-0">
			<EmptyHeader>
				<EmptyTitle>Something went wrong</EmptyTitle>
				<EmptyDescription>{describeError(error)}</EmptyDescription>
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
