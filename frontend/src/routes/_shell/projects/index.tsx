import { createFileRoute } from "@tanstack/react-router";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";

export const Route = createFileRoute("/_shell/projects/")({
	component: ProjectsPage,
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
