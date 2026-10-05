import type { Framework } from "#/sdk/generated/model/framework";
import type { FrameworkPage } from "#/sdk/generated/model/frameworkPage";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkPage } from "#/sdk/generated/model/networkPage";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { Project } from "#/sdk/generated/model/project";
import type { ProjectPage } from "#/sdk/generated/model/projectPage";

export function project(
	name: string,
	overrides: Partial<Project> = {},
): Project {
	return {
		name,
		description: "",
		created_at: "2026-08-11T09:00:00Z",
		updated_at: "2026-09-26T09:00:00Z",
		...overrides,
	};
}

export function projectPage(
	items: Project[],
	{
		total = items.length,
		offset = 0,
	}: { total?: number; offset?: number } = {},
): ProjectPage {
	return { items, total, limit: 200, offset };
}

export function network(
	projectName: string,
	name: string,
	overrides: Partial<Network> = {},
): Network {
	return {
		project: projectName,
		name,
		framework: "PyPSA",
		created_at: "2026-08-11T09:00:00Z",
		version_id: `${name}-v1`,
		status: "not_run",
		metadata: {},
		...overrides,
	};
}

export function networkPage(items: Network[]): NetworkPage {
	return { items };
}

export function framework(
	name: string,
	overrides: Partial<Framework> = {},
): Framework {
	return {
		name,
		version: "1.3.0",
		revision: `sha256:${name.toLowerCase()}`,
		component_type_count: 15,
		...overrides,
	};
}

export function frameworkPage(items: Framework[]): FrameworkPage {
	return { items };
}

export function version(
	versionNumber: number,
	title: string,
	overrides: Partial<NetworkVersion> = {},
): NetworkVersion {
	return {
		version_id: `v-${versionNumber}`,
		version_number: versionNumber,
		title,
		created_at: "2026-08-11T09:00:00Z",
		...overrides,
	};
}
