import { useQueries } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunMethod } from "@tz-ps-conductor/sdk/generated/model/runMethod";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkMethodsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";

// The framework comes from the project's network listing, so nothing is known of a run
// that reads a handover, or whose network the listing no longer holds under that name.
export function useRunMethods(
	runs: readonly Run[],
): (run: Run) => RunMethod | undefined {
	const projects = [
		...new Set(runs.flatMap(({ network }) => network?.project ?? [])),
	];
	const listings = useQueries({
		queries: projects.map((project) => getListNetworksQueryOptions(project)),
	});
	const frameworkOf = ({ network }: Run) =>
		network == null
			? undefined
			: listings[projects.indexOf(network.project)]?.data?.items.find(
					({ name }) => name === network.name,
				)?.framework;
	const frameworks = [
		...new Set(runs.flatMap((run) => frameworkOf(run) ?? [])),
	];
	const declared = useQueries({
		queries: frameworks.map((framework) =>
			getListFrameworkMethodsQueryOptions(framework),
		),
	});
	return (run) => {
		const framework = frameworkOf(run);
		return framework === undefined
			? undefined
			: declared[frameworks.indexOf(framework)]?.data?.items.find(
					({ name }) => name === run.method,
				);
	};
}

export function useRunMethod(run: Run): RunMethod | undefined {
	return useRunMethods([run])(run);
}

// A method not known, as while its framework is read, is taken to write results.
export function writesResults(method: RunMethod | undefined): boolean {
	return method?.writes !== "inputs";
}
