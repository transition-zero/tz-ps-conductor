import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import { DOCK_TABS } from "@/features/workflows/constants";
import type { DockTab } from "@/features/workflows/utils";
import { Skeleton } from "@/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const isDockTab = (value: unknown): value is DockTab =>
	DOCK_TABS.some((tab) => tab === value);

export function WorkflowDock() {
	const { t } = useLingui();
	const { tab = "output" } = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const labels: Record<DockTab, string> = {
		output: t`Output`,
		step: t`Step`,
		code: t`Code`,
		runs: t`Runs`,
	};
	return (
		<Tabs
			value={tab}
			onValueChange={(next) => {
				if (!isDockTab(next)) return;
				void navigate({
					search: (prev) => ({
						...prev,
						tab: next === "output" ? undefined : next,
					}),
					replace: true,
				});
			}}
			className="min-h-0 min-w-0 flex-1 gap-0 bg-card"
		>
			<TabsList variant="line" className="h-11.5 w-full justify-start px-3">
				{DOCK_TABS.map((value) => (
					<TabsTrigger key={value} value={value} className="flex-none px-3">
						{labels[value]}
					</TabsTrigger>
				))}
			</TabsList>
			<TabsContent value="output" className="p-4 text-sm text-muted-foreground">
				{t`Select a step to see what it gave in the run.`}
			</TabsContent>
			<TabsContent value="step" className="p-4 text-sm text-muted-foreground">
				{t`Select a step.`}
			</TabsContent>
			<TabsContent value="code" className="grid gap-2 p-4">
				<Skeleton className="h-4 w-2/3" />
				<Skeleton className="h-4 w-full" />
				<Skeleton className="h-4 w-1/2" />
			</TabsContent>
			<TabsContent value="runs" className="p-4 text-center">
				<p className="font-medium">{t`No runs yet`}</p>
			</TabsContent>
		</Tabs>
	);
}
