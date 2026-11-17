import { useLingui } from "@lingui/react/macro";
import { UNASSIGNED } from "@/features/projects/constants";

export function useProjectLabel() {
	const { t } = useLingui();
	return (name: string) => (name === UNASSIGNED ? t`Unassigned` : name);
}
