import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { ProjectPicker } from "#/features/explorer/project-picker";
import { FrameworkPicker } from "#/features/frameworks/framework-picker";
import { projectLabel } from "#/features/projects/reserved-project";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/ui/components/breadcrumb";
import { SECTIONS, sectionOf } from "./section";
import { SectionSwitcher } from "./section-switcher";

const CRUMB_LINK = "rounded-md px-2 py-1 text-primary dark:text-foreground";

export function ShellBreadcrumbs() {
	const { project, name, framework, type } = useParams({ strict: false });
	const section = sectionOf(useLocation({ select: (l) => l.pathname }));
	const root =
		SECTIONS.find((entry) => entry.section === section) ?? SECTIONS[0];

	return (
		<Breadcrumb>
			<BreadcrumbList className="gap-1 text-sm">
				<BreadcrumbItem>
					<BreadcrumbLink className={CRUMB_LINK} render={<Link to={root.to} />}>
						{root.label}
					</BreadcrumbLink>
					<SectionSwitcher current={section} />
				</BreadcrumbItem>
				{framework !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							{type === undefined ? (
								<BreadcrumbPage className="px-2 py-1">
									{framework}
								</BreadcrumbPage>
							) : (
								<BreadcrumbLink
									className={CRUMB_LINK}
									render={
										<Link to="/frameworks/$framework" params={{ framework }} />
									}
								>
									{framework}
								</BreadcrumbLink>
							)}
							<FrameworkPicker current={framework} />
						</BreadcrumbItem>
					</>
				)}
				{framework !== undefined && type !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							<BreadcrumbPage className="px-2 py-1">
								<TypeLabel framework={framework} urlToken={type} />
							</BreadcrumbPage>
						</BreadcrumbItem>
					</>
				)}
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
									className={CRUMB_LINK}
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

function TypeLabel({
	framework,
	urlToken,
}: {
	framework: string;
	urlToken: string;
}) {
	const { data } = useQuery(
		getListFrameworkComponentTypesQueryOptions(framework),
	);
	return (
		data?.items.find((item) => item.url_token === urlToken)?.component_type ??
		urlToken
	);
}
