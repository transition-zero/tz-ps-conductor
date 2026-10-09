import { useQuery } from "@tanstack/react-query";
import {
	Link,
	useLocation,
	useMatchRoute,
	useParams,
} from "@tanstack/react-router";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { ProjectPicker } from "#/features/explorer/project-picker";
import { FrameworkPicker } from "#/features/frameworks/framework-picker";
import { projectLabel } from "#/features/projects/reserved-project";
import { getGetNetworkQueryOptions } from "#/sdk/generated/networks/networks";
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

export function ShellBreadcrumbs() {
	const { project, name, framework, type, id } = useParams({ strict: false });
	const pathname = useLocation({ select: (l) => l.pathname });
	const section = sectionOf(pathname);
	const matchRoute = useMatchRoute();
	const versions = matchRoute({
		to: "/projects/$project/networks/$name/versions",
		fuzzy: true,
	});
	const comparing = matchRoute({
		to: "/projects/$project/networks/$name/versions/compare",
	});
	const root =
		SECTIONS.find((entry) => entry.section === section) ?? SECTIONS[0];

	return (
		<Breadcrumb>
			<BreadcrumbList className="gap-1 text-sm">
				<BreadcrumbItem>
					{id !== undefined ? (
						<>
							<BreadcrumbPage className="px-2 py-1">Runs</BreadcrumbPage>
							<SectionSwitcher current={section} />
						</>
					) : pathname === root.to ? (
						<SectionSwitcher current={section} label={root.label} />
					) : (
						<>
							<BreadcrumbLink render={<Link to={root.to} />}>
								{root.label}
							</BreadcrumbLink>
							<SectionSwitcher current={section} />
						</>
					)}
				</BreadcrumbItem>
				{id !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							<BreadcrumbPage className="px-2 py-1">{id}</BreadcrumbPage>
						</BreadcrumbItem>
					</>
				)}
				{framework !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							{type === undefined ? (
								<FrameworkPicker current={framework} label={framework} />
							) : (
								<>
									<BreadcrumbLink
										render={
											<Link
												to="/frameworks/$framework"
												params={{ framework }}
											/>
										}
									>
										{framework}
									</BreadcrumbLink>
									<FrameworkPicker current={framework} />
								</>
							)}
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
								<ProjectPicker
									current={project}
									label={projectLabel(project)}
								/>
							) : (
								<>
									<BreadcrumbLink
										render={
											<Link to="/projects/$project" params={{ project }} />
										}
									>
										{projectLabel(project)}
									</BreadcrumbLink>
									<ProjectPicker current={project} />
								</>
							)}
						</BreadcrumbItem>
					</>
				)}
				{project !== undefined && name !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							{type === undefined && !versions ? (
								<BreadcrumbPage className="px-2 py-1">{name}</BreadcrumbPage>
							) : (
								<BreadcrumbLink
									render={
										<Link
											to="/projects/$project/networks/$name"
											params={{ project, name }}
										/>
									}
								>
									{name}
								</BreadcrumbLink>
							)}
						</BreadcrumbItem>
					</>
				)}
				{project !== undefined && name !== undefined && versions && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							{comparing ? (
								<BreadcrumbLink
									render={
										<Link
											to="/projects/$project/networks/$name/versions"
											params={{ project, name }}
										/>
									}
								>
									Versions
								</BreadcrumbLink>
							) : (
								<BreadcrumbPage className="px-2 py-1">Versions</BreadcrumbPage>
							)}
						</BreadcrumbItem>
					</>
				)}
				{project !== undefined && name !== undefined && comparing && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							<BreadcrumbPage className="px-2 py-1">Compare</BreadcrumbPage>
						</BreadcrumbItem>
					</>
				)}
				{project !== undefined && name !== undefined && type !== undefined && (
					<>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							<BreadcrumbPage className="px-2 py-1">
								<NetworkTypeLabel
									project={project}
									network={name}
									urlToken={type}
								/>
							</BreadcrumbPage>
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
	return typeNameOf(typeMaps(data?.items ?? []).names, urlToken);
}

function NetworkTypeLabel({
	project,
	network,
	urlToken,
}: {
	project: string;
	network: string;
	urlToken: string;
}) {
	const { data } = useQuery(getGetNetworkQueryOptions(project, network));
	return data === undefined ? (
		urlToken
	) : (
		<TypeLabel framework={data.framework} urlToken={urlToken} />
	);
}
