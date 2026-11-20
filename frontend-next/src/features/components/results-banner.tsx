import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
import { buttonVariants } from "@/ui/button";
import { InfoIcon } from "@/ui/icons";

export interface ResultsBannerProps {
	project: string;
	name: string;
	type: string;
	current: string | null | undefined;
	solved: boolean;
}

// Where this version holds no solve and an earlier one does, so the empty outputs say
// where the numbers are.
export function ResultsBanner({
	project,
	name,
	type,
	current,
	solved,
}: ResultsBannerProps) {
	const { t, i18n } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const looking = !solved && keepsNetworkHistory(capabilities.data);
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(project, name),
		enabled: looking,
	});
	const items = versions.data?.items ?? [];
	const solvedVersion = items
		.filter((each) => each.status === "succeeded")
		.at(-1);
	const currentVersion = items.find((each) => each.version_id === current);
	if (
		!looking ||
		solvedVersion === undefined ||
		currentVersion === undefined ||
		solvedVersion.version_id === current
	) {
		return null;
	}
	const solvedNumber = i18n.number(solvedVersion.version_number);
	const currentNumber = i18n.number(currentVersion.version_number);
	return (
		<div
			role="status"
			className="flex h-10 shrink-0 items-center gap-2.5 border-b bg-brand-soft px-4 text-sm"
		>
			<InfoIcon className="size-4 shrink-0 text-brand" />
			<span className="min-w-0 flex-1 truncate">
				{t`Results are for v${solvedNumber}, the last version solved. v${currentNumber} has not been solved.`}
			</span>
			<Link
				to="/projects/$project/networks/$name/versions/$version/components/$type"
				params={{ project, name, version: solvedVersion.version_id, type }}
				className={buttonVariants({ variant: "secondary", size: "sm" })}
			>
				{t`Open v${solvedNumber}`}
			</Link>
		</div>
	);
}
