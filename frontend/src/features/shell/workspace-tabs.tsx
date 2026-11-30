import { useLingui } from "@lingui/react/macro";
import { TabLink } from "@/components/tab-link";
import { CustomFolder, CustomHome, CustomNetwork } from "@/ui/icons";

export function WorkspaceTabs() {
	const { t } = useLingui();
	return (
		<nav
			aria-label={t`Workspace`}
			className="flex h-11.5 items-end gap-1 border-b border-border/55 bg-card px-4"
		>
			<TabLink to="/" activeOptions={{ exact: true }} className="h-full">
				<CustomHome className="size-3.5 shrink-0" strokeWidth={1.75} />
				{t`Home`}
			</TabLink>
			<TabLink to="/projects" className="h-full">
				<CustomFolder className="size-3.5 shrink-0" strokeWidth={1.75} />
				{t`Projects`}
			</TabLink>
			<TabLink to="/networks" className="h-full">
				<CustomNetwork className="size-3.5 shrink-0" strokeWidth={1.75} />
				{t`Networks`}
			</TabLink>
		</nav>
	);
}
