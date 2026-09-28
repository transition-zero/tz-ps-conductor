import { createFileRoute } from "@tanstack/react-router";
import { projectLabel } from "#/features/projects/reserved-project";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";

export const Route = createFileRoute("/_shell/projects/$project/")({
	component: ProjectPage,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function ProjectPage() {
	const { project } = Route.useParams();

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{projectLabel(project)}</PageHeaderTitle>
				</PageHeaderHeading>
			</PageHeader>
		</div>
	);
}
