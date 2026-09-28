import { Link, type NotFoundRouteProps } from "@tanstack/react-router";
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
	kind: "project" | "network";
	name: string;
}

function isMissingRecord(data: unknown): data is MissingRecord {
	return (
		typeof data === "object" &&
		data !== null &&
		"kind" in data &&
		(data.kind === "project" || data.kind === "network") &&
		"name" in data &&
		typeof data.name === "string"
	);
}

const TITLES = {
	project: "Project not found",
	network: "Network not found",
} as const;

export function ShellNotFound({ data }: NotFoundRouteProps) {
	const missing = isMissingRecord(data) ? data : undefined;

	return (
		<Empty className="absolute inset-0">
			<EmptyHeader>
				<EmptyTitle className="text-2xl">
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
