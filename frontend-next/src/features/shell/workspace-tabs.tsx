import { useLingui } from "@lingui/react/macro";
import { TabLink } from "@/components/tab-link";
import { CustomFolder, CustomHome } from "@/ui/icons";

export function WorkspaceTabs() {
	const { t } = useLingui();
	return (
		<nav
			aria-label={t`Workspace`}
			className="flex h-11.5 items-end gap-1 border-b bg-card px-3"
		>
			<TabLink to="/" activeOptions={{ exact: true }}>
				<CustomHome className="size-4 shrink-0" strokeWidth={1.75} />
				{t`Home`}
			</TabLink>
			<TabLink to="/projects">
				<CustomFolder className="size-4 shrink-0" strokeWidth={1.75} />
				{t`Projects`}
			</TabLink>
		</nav>
	);
}
