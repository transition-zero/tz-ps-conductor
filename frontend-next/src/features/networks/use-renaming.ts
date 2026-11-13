import { useIsMutating } from "@tanstack/react-query";
import { getUpdateNetworkMutationKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import { getUpdateProjectMutationKey } from "@tz-ps-composer/sdk/generated/projects/projects";

export function useRenaming() {
	return (
		useIsMutating({
			predicate: ({ options: { mutationKey: [key] = [] } }) =>
				key === getUpdateNetworkMutationKey()[0] ||
				key === getUpdateProjectMutationKey()[0],
		}) > 0
	);
}
