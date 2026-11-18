import { createFileRoute } from "@tanstack/react-router";
import { Placeholder } from "@/features/shell/placeholder";

export const Route = createFileRoute("/_shell/projects/$project/")({
	component: ProjectPage,
});

function ProjectPage() {
	const { project } = Route.useParams();
	return <Placeholder page="projects" title={project} />;
}
