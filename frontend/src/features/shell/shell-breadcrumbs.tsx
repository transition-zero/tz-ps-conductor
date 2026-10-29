import { useQuery } from "@tanstack/react-query";
import {
	Link,
	useLocation,
	useMatchRoute,
	useParams,
} from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { FrameworkPicker } from "#/features/frameworks/framework-picker";
import { projectLabel } from "#/features/projects/reserved-project";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "#/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/ui/components/breadcrumb";
import { NetworkPicker, TypePicker } from "./network-picker";
import { ProjectPicker } from "./project-picker";
import { SECTIONS, sectionOf } from "./section";
import { SectionSwitcher } from "./section-switcher";

export function ShellBreadcrumbs() {
	const { project, name, framework, type, attribute, id, version } = useParams({
		strict: false,
	});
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
	const seriesSet = matchRoute({
		to: "/projects/$project/networks/$name/components/$type/series",
	});
	const root =
		SECTIONS.find((entry) => entry.section === section) ?? SECTIONS[0];

	return (
		<Breadcrumb>
			<BreadcrumbList className="gap-1 font-medium text-base text-foreground/80">
				<BreadcrumbItem>
					{id !== undefined ? (
						<>
							<CrumbPage>Runs</CrumbPage>
							<SectionSwitcher current={section} />
						</>
					) : (
						<PickerCrumb
							label={root.label}
							link={pathname === root.to ? undefined : <Link to={root.to} />}
							picker={(label) => (
								<SectionSwitcher current={section} label={label} />
							)}
						/>
					)}
				</BreadcrumbItem>
				{id !== undefined && (
					<Crumb>
						<CrumbPage>{id}</CrumbPage>
					</Crumb>
				)}
				{framework !== undefined && (
					<Crumb>
						<PickerCrumb
							label={framework}
							link={
								type === undefined ? undefined : (
									<Link to="/frameworks/$framework" params={{ framework }} />
								)
							}
							picker={(label) => (
								<FrameworkPicker current={framework} label={label} />
							)}
						/>
					</Crumb>
				)}
				{framework !== undefined && type !== undefined && (
					<Crumb>
						<CrumbPage>
							<TypeLabel framework={framework} urlToken={type} />
						</CrumbPage>
					</Crumb>
				)}
				{project !== undefined && (
					<Crumb>
						<PickerCrumb
							label={projectLabel(project)}
							link={
								name === undefined ? undefined : (
									<Link to="/projects/$project" params={{ project }} />
								)
							}
							picker={(label) => (
								<ProjectPicker current={project} label={label} />
							)}
						/>
					</Crumb>
				)}
				{project !== undefined && name !== undefined && (
					<Crumb>
						<PickerCrumb
							label={name}
							link={
								type === undefined && !versions ? undefined : (
									<Link
										to="/projects/$project/networks/$name"
										params={{ project, name }}
									/>
								)
							}
							picker={(label) => (
								<NetworkPicker project={project} current={name} label={label} />
							)}
						/>
					</Crumb>
				)}
				{project !== undefined && name !== undefined && versions && (
					<Crumb>
						{comparing || version !== undefined ? (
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
							<CrumbPage>Versions</CrumbPage>
						)}
					</Crumb>
				)}
				{project !== undefined && name !== undefined && comparing && (
					<Crumb>
						<CrumbPage>Compare</CrumbPage>
					</Crumb>
				)}
				{project !== undefined &&
					name !== undefined &&
					version !== undefined && (
						<Crumb>
							<CrumbPage>
								<VersionNumber
									project={project}
									network={name}
									versionId={version}
								/>
							</CrumbPage>
						</Crumb>
					)}
				{project !== undefined && name !== undefined && type !== undefined && (
					<Crumb>
						<PickerCrumb
							label={
								<NetworkTypeLabel
									project={project}
									network={name}
									urlToken={type}
								/>
							}
							link={
								attribute === undefined && !seriesSet ? undefined : (
									<Link
										to="/projects/$project/networks/$name/components/$type"
										params={{ project, name, type }}
									/>
								)
							}
							picker={(label) => (
								<TypePicker
									project={project}
									network={name}
									current={type}
									label={label}
								/>
							)}
						/>
					</Crumb>
				)}
				{attribute !== undefined && (
					<Crumb>
						<CrumbPage>{attribute} series</CrumbPage>
					</Crumb>
				)}
				{seriesSet !== false && (
					<Crumb>
						<CrumbPage>Series</CrumbPage>
					</Crumb>
				)}
			</BreadcrumbList>
		</Breadcrumb>
	);
}

function Crumb({ children }: { children: ReactNode }) {
	return (
		<>
			<BreadcrumbSeparator>/</BreadcrumbSeparator>
			<BreadcrumbItem>{children}</BreadcrumbItem>
		</>
	);
}

function CrumbPage({ children }: { children: ReactNode }) {
	return (
		<BreadcrumbPage className="px-2 py-1 font-semibold">
			{children}
		</BreadcrumbPage>
	);
}

function PickerCrumb({
	label,
	link,
	picker,
}: {
	label: ReactNode;
	link: ReactElement | undefined;
	picker: (label?: ReactNode) => ReactNode;
}) {
	if (link === undefined) {
		return picker(label);
	}
	return (
		<>
			<BreadcrumbLink render={link}>{label}</BreadcrumbLink>
			{picker()}
		</>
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

function VersionNumber({
	project,
	network,
	versionId,
}: {
	project: string;
	network: string;
	versionId: string;
}) {
	const version = useQuery(
		getGetNetworkVersionQueryOptions(project, network, versionId),
	);
	return version.data === undefined
		? versionId
		: `v${version.data.version_number}`;
}
