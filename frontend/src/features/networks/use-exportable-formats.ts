import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { exportableFormats } from "@/features/networks/utils";

/** `framework` is undefined while it is read and null when it could not be. */
export function useExportableFormats(framework: string | null | undefined) {
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	if (
		framework === null ||
		(capabilities.data === undefined && capabilities.isError)
	)
		return "unavailable";
	if (capabilities.data === undefined || framework === undefined)
		return "loading";
	return exportableFormats(capabilities.data, framework);
}
