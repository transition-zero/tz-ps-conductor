import { useLingui } from "@lingui/react/macro";
import { UNASSIGNED } from "@/features/projects/constants";

export function ProjectName({ name }: { name: string }) {
	const { t } = useLingui();
	return name === UNASSIGNED ? t`Unassigned` : name;
}
