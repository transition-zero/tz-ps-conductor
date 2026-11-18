import {
	Link,
	type NotFoundRouteProps,
	notFound,
} from "@tanstack/react-router";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { NewProjectButton } from "#/features/projects/new-project-dialog";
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
	kind: keyof typeof TITLES;
	name: string;
	// A missing version names its network, so the page can lead back to its versions.
	network?: { project: string; name: string };
}

function isMissingRecord(data: unknown): data is MissingRecord {
	return (
		typeof data === "object" &&
		data !== null &&
		"kind" in data &&
		typeof data.kind === "string" &&
		Object.hasOwn(TITLES, data.kind) &&
		"name" in data &&
		typeof data.name === "string"
	);
}

type RecordNames =
	| {
			project: string;
			network?: string;
			componentType?: string;
			version?: string;
	  }
	| { run: string }
	| { workflowRun: string }
	| { project: string; workflow: string };

export function notFoundFrom(error: unknown, names: RecordNames): unknown {
	const problem = readProblem(error);
	if (problem?.status !== 404) {
		return error;
	}
	const missing = missingFrom(problemSlug(problem), names);
	return missing === undefined ? error : notFound({ data: missing });
}

function missingFrom(
	slug: string,
	names: RecordNames,
): MissingRecord | undefined {
	if ("run" in names) {
		return slug === "run-not-found"
			? { kind: "run", name: names.run }
			: undefined;
	}
	if ("workflowRun" in names) {
		return slug === "workflow-run-not-found"
			? { kind: "workflow-run", name: names.workflowRun }
			: undefined;
	}
	if ("workflow" in names) {
		return slug === "workflow-not-found"
			? { kind: "workflow", name: names.workflow }
			: missingFrom(slug, { project: names.project });
	}
	if (
		slug === "version-not-found" &&
		names.network !== undefined &&
		names.version !== undefined
	) {
		return {
			kind: "version",
			name: names.version,
			network: { project: names.project, name: names.network },
		};
	}
	if (slug === "network-not-found" && names.network !== undefined) {
		return { kind: "network", name: names.network };
	}
	if (
		slug === "component-type-not-found" &&
		names.componentType !== undefined
	) {
		return { kind: "component-type", name: names.componentType };
	}
	return slug === "project-not-found"
		? { kind: "project", name: names.project }
		: undefined;
}

const TITLES = {
	project: "Project not found",
	network: "Network not found",
	run: "Run not found",
	"workflow-run": "Workflow run not found",
	workflow: "Workflow not found",
	"component-type": "Component type not found",
	version: "Version not found",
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
				{missing?.network === undefined ? (
					<>
						<Link
							to="/projects"
							className={buttonVariants({ variant: "outline" })}
						>
							Go to Projects
						</Link>
						<NewProjectButton size="default" />
					</>
				) : (
					<Link
						to="/projects/$project/networks/$name/versions"
						params={{
							project: missing.network.project,
							name: missing.network.name,
						}}
						className={buttonVariants({ variant: "outline" })}
					>
						Go to Versions
					</Link>
				)}
			</EmptyContent>
		</Empty>
	);
}
