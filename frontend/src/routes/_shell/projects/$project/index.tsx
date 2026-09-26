import { createFileRoute } from "@tanstack/react-router";
import { projectLabel } from "#/features/projects/reserved-project";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";

export const Route = createFileRoute("/_shell/projects/$project/")({
	component: ProjectPage,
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
