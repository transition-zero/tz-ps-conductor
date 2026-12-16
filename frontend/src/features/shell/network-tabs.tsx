import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { TabLink } from "@/components/tab-link";
import { DraftHeaderControls } from "@/features/drafts/draft-header-controls";
import { ReaderBanner } from "@/features/drafts/reader-banner";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { RunControls } from "@/features/runs/run-controls";
import { useLandingToast } from "@/features/runs/use-landing-toast";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
import { NetworkDetails } from "@/features/shell/network-details";
import { NetworkMenu } from "@/features/shell/network-menu";
import { RestoreVersion } from "@/features/shell/restore-version";
import { tabLinks } from "@/features/shell/tab-links";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import {
	CustomGauge,
	CustomMap,
	CustomResults,
	CustomTable,
	History,
	Sigma,
} from "@/ui/icons";

export function NetworkTabs() {
	const { t } = useLingui();
	const { project = "", name = "" } = useParams({ strict: false });
	const readOnly = useReadOnlyVersion();
	const access = useDraftAccess();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const keepsHistory = keepsNetworkHistory(capabilities.data);
	const links = tabLinks(project, name, readOnly?.version_id ?? null);
	useLandingToast(project, name);
	const tabs = [
		{ label: t`Overview`, Icon: CustomGauge, link: links.overview },
		{ label: t`Map`, Icon: CustomMap, link: links.map },
		{ label: t`Components`, Icon: CustomTable, link: links.components },
		{ label: t`Statistics`, Icon: Sigma, link: links.statistics },
		{ label: t`Visualisation`, Icon: CustomResults, link: links.visualisation },
		...(keepsHistory
			? [
					{
						label: t`History`,
						Icon: History,
						link: {
							...links.history,
							state: { compareFrom: "history_tab" as const },
						},
					},
				]
			: []),
	];

	return (
		<div className="flex h-11.5 items-center gap-1 border-b border-border/55 bg-card px-3">
			<nav
				aria-label={t`Network`}
				className="@container no-scrollbar -ms-2 flex h-full min-w-0 flex-1 scroll-fade-x items-end gap-1 overflow-x-auto"
			>
				{tabs.map(({ label, Icon, link }) => (
					<TabLink key={label} {...link}>
						<Icon
							className="size-3.75 shrink-0 @max-xl:hidden"
							strokeWidth={1.75}
						/>
						{label}
					</TabLink>
				))}
			</nav>
			<div className="flex shrink-0 items-center gap-2">
				<NetworkDetails
					project={project}
					name={name}
					version={readOnly?.version_id}
				/>
				<span aria-hidden className="mx-1 h-5 w-px bg-border" />
				{/* Undo hands focus to the first control left in its parent once it goes. */}
				<div className="flex items-center gap-2">
					{access === "writer" && (
						<DraftHeaderControls project={project} name={name} />
					)}
					{access === "reader" && (
						<ReaderBanner project={project} name={name} />
					)}
					{!readOnly ? (
						<RunControls
							key={`${project}/${name}`}
							project={project}
							name={name}
						/>
					) : (
						keepsHistory && (
							<RestoreVersion
								// Its confirmation belongs to the version it was opened on.
								key={`${project}/${name}/${readOnly.version_id}`}
								project={project}
								name={name}
								version={readOnly.version_id}
							/>
						)
					)}
				</div>
				<NetworkMenu />
			</div>
		</div>
	);
}
