import { useLingui } from "@lingui/react/macro";

export const UNASSIGNED = "_unassigned";

export function ProjectName({ name }: { name: string }) {
	const { t } = useLingui();
	return name === UNASSIGNED ? t`Unassigned` : name;
}
