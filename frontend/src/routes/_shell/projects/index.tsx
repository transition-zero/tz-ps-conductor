import { createFileRoute } from "@tanstack/react-router";
import { ShellError } from "#/features/shell/shell-error";
import { ShellNotFound } from "#/features/shell/shell-not-found";
import { ShellPending } from "#/features/shell/shell-pending";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";

export const Route = createFileRoute("/_shell/projects/")({
	component: ProjectsPage,
	pendingComponent: ShellPending,
	errorComponent: ShellError,
	notFoundComponent: ShellNotFound,
});

function ProjectsPage() {
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Projects</PageHeaderTitle>
				</PageHeaderHeading>
			</PageHeader>
		</div>
	);
}
