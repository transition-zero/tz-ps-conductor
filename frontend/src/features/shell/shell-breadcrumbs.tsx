import { Link, useParams } from "@tanstack/react-router";
import { ProjectPicker } from "#/features/explorer/project-picker";
import { projectLabel } from "#/features/projects/reserved-project";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/ui/components/breadcrumb";

export function ShellBreadcrumbs() {
	const { project, name } = useParams({ strict: false });

	return (
		<Breadcrumb>
			<BreadcrumbList className="gap-1 text-sm">
				<BreadcrumbItem>
					<BreadcrumbLink
						className="rounded-md px-2 py-1 text-primary dark:text-foreground"
						render={<Link to="/projects" />}
					>
						Projects
					</BreadcrumbLink>
				</BreadcrumbItem>
				{project !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							{name === undefined ? (
								<BreadcrumbPage className="px-2 py-1">
									{projectLabel(project)}
								</BreadcrumbPage>
							) : (
								<BreadcrumbLink
									className="rounded-md px-2 py-1 text-primary dark:text-foreground"
									render={<Link to="/projects/$project" params={{ project }} />}
								>
									{projectLabel(project)}
								</BreadcrumbLink>
							)}
							<ProjectPicker current={project} />
						</BreadcrumbItem>
					</>
				)}
				{project !== undefined && name !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							<BreadcrumbPage className="px-2 py-1">{name}</BreadcrumbPage>
						</BreadcrumbItem>
					</>
				)}
			</BreadcrumbList>
		</Breadcrumb>
	);
}
