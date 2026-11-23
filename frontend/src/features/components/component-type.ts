import { getGetFrameworkComponentTypeSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";

// Every reader here asks for descriptions, so they share one cache entry.
export const componentTypeQueryOptions = (framework: string, type: string) =>
	getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type, {
		descriptions: true,
	});
