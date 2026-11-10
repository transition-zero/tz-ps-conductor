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
		<div className="flex h-11.5 items-center gap-1 border-b border-border/55 bg-card px-3">
			{/* The scroller clips the active tab's underline to the pixel above the border,
			    as the designs do. */}
			<nav
				aria-label={t`Network`}
				className="@container no-scrollbar -ms-2 flex h-full min-w-0 flex-1 scroll-fade-x items-end gap-1 overflow-x-auto"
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
