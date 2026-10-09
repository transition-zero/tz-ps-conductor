import {
	Link,
	type NotFoundRouteProps,
	notFound,
} from "@tanstack/react-router";
import { NewProjectButton } from "#/features/projects/new-project-dialog";
import { problemSlug, readProblem } from "#/features/projects/problem";
import { projectLabel } from "#/features/projects/reserved-project";
import { buttonVariants } from "#/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";

export interface MissingRecord {
	kind: "project" | "network" | "run";
	name: string;
}

function isMissingRecord(data: unknown): data is MissingRecord {
	return (
		typeof data === "object" &&
		data !== null &&
		"kind" in data &&
		(data.kind === "project" ||
			data.kind === "network" ||
			data.kind === "run") &&
		"name" in data &&
		typeof data.name === "string"
	);
}

export function notFoundFrom(
	error: unknown,
	names: { project: string; network?: string },
): unknown {
	const problem = readProblem(error);
	if (problem?.status !== 404) {
		return error;
	}
	const missing: MissingRecord =
		problemSlug(problem) === "network-not-found" && names.network !== undefined
			? { kind: "network", name: names.network }
			: { kind: "project", name: names.project };
	return notFound({ data: missing });
}

const TITLES = {
	project: "Project not found",
	network: "Network not found",
	run: "Run not found",
} as const;

export function ShellNotFound({ data }: NotFoundRouteProps) {
	const missing = isMissingRecord(data) ? data : undefined;

	return (
		<Empty className="absolute inset-0">
			<EmptyHeader>
				<EmptyTitle>
					{missing ? TITLES[missing.kind] : "Page not found"}
				</EmptyTitle>
				{missing && (
					<EmptyDescription>
						{missing.kind === "project"
							? projectLabel(missing.name)
							: missing.name}
					</EmptyDescription>
				)}
			</EmptyHeader>
			<EmptyContent className="flex-row justify-center">
				<Link to="/projects" className={buttonVariants({ variant: "outline" })}>
					Go to Projects
				</Link>
				<NewProjectButton size="default" />
			</EmptyContent>
		</Empty>
	);
}
