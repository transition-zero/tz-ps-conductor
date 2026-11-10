import { useLingui } from "@lingui/react/macro";
import { Link, linkOptions, useParams } from "@tanstack/react-router";
import {
	CustomGauge,
	CustomMap,
	CustomResults,
	CustomTable,
	History,
} from "@/ui/icons";
import { useReadOnlyVersion } from "./read-only-version";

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
	const links = tabLinks(project, name, readOnly?.version_id ?? null);
	const tabs = [
		{ label: t`Overview`, Icon: CustomGauge, link: links.overview },
		{ label: t`Map`, Icon: CustomMap, link: links.map },
		{ label: t`Components`, Icon: CustomTable, link: links.components },
		{ label: t`Visualisation`, Icon: CustomResults, link: links.visualisation },
		{ label: t`History`, Icon: History, link: links.history },
	];

	return (
		<nav
			aria-label={t`Network`}
			className="flex h-tab-row items-end gap-1 border-b px-3"
		>
			{tabs.map(({ label, Icon, link }) => (
				<Link
					key={label}
					{...link}
					className="relative flex h-10 items-center gap-2 px-3 text-sm whitespace-nowrap text-foreground-secondary transition-colors hover:text-foreground"
					activeProps={{
						className:
							"font-medium text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:bg-brand [&>svg]:text-brand",
					}}
				>
					<Icon className="size-4 shrink-0" strokeWidth={1.75} />
					{label}
				</Link>
			))}
		</nav>
	);
}
