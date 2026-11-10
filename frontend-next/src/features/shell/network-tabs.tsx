import { useLingui } from "@lingui/react/macro";
import { linkOptions, useParams } from "@tanstack/react-router";
import { TabLink } from "@/components/tab-link";
import {
	CustomGauge,
	CustomMap,
	CustomResults,
	CustomTable,
	History,
} from "@/ui/icons";
import { useKeepsHistory } from "./keeps-history";
import { useReadOnlyVersion } from "./read-only-version";
import { RestoreVersion } from "./restore-version";

function tabLinks(project: string, name: string, version: string | null) {
	const params = { project, name };
	const exact = { activeOptions: { exact: true } };
	const history = linkOptions({
		to: "/projects/$project/networks/$name/versions",
		params,
		...exact,
	});
	if (version === null) {
		return {
			overview: linkOptions({
				to: "/projects/$project/networks/$name",
				params,
				...exact,
			}),
			map: linkOptions({ to: "/projects/$project/networks/$name/map", params }),
			components: linkOptions({
				to: "/projects/$project/networks/$name/components",
				params,
			}),
			visualisation: linkOptions({
				to: "/projects/$project/networks/$name/visualisation",
				params,
			}),
			history,
		};
	}
	const at = { ...params, version };
	return {
		overview: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version",
			params: at,
			...exact,
		}),
		map: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/map",
			params: at,
		}),
		components: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/components",
			params: at,
		}),
		visualisation: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/visualisation",
			params: at,
		}),
		history,
	};
}

export function NetworkTabs() {
	const { t } = useLingui();
	const { project = "", name = "" } = useParams({ strict: false });
	const readOnly = useReadOnlyVersion();
	const keepsHistory = useKeepsHistory();
	const links = tabLinks(project, name, readOnly?.version_id ?? null);
	const tabs = [
		{ label: t`Overview`, Icon: CustomGauge, link: links.overview },
		{ label: t`Map`, Icon: CustomMap, link: links.map },
		{ label: t`Components`, Icon: CustomTable, link: links.components },
		{ label: t`Visualisation`, Icon: CustomResults, link: links.visualisation },
		...(keepsHistory
			? [{ label: t`History`, Icon: History, link: links.history }]
			: []),
	];

	return (
		<div className="flex h-11.5 items-center gap-1 border-b bg-card px-3">
			{/* Shifted down a pixel so the scroller doesn't clip the active tab's underline,
			    which overlaps the row's border. */}
			<nav
				aria-label={t`Network`}
				className="@container no-scrollbar relative top-px flex h-full min-w-0 flex-1 scroll-fade-x items-end gap-1 overflow-x-auto pb-px"
			>
				{tabs.map(({ label, Icon, link }) => (
					<TabLink key={label} {...link}>
						<Icon
							className="size-4 shrink-0 @max-xl:hidden"
							strokeWidth={1.75}
						/>
						{label}
					</TabLink>
				))}
			</nav>
			{readOnly && keepsHistory && (
				<div className="shrink-0">
					<RestoreVersion
						project={project}
						name={name}
						version={readOnly.version_id}
					/>
				</div>
			)}
		</div>
	);
}
