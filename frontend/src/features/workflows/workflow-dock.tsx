import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { DOCK_TABS } from "@/features/workflows/constants";
import type { DockTab } from "@/features/workflows/utils";
import { WorkflowFunctionPane } from "@/features/workflows/workflow-function-pane";
import { ScrollArea } from "@/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const isDockTab = (value: unknown): value is DockTab =>
	DOCK_TABS.some((tab) => tab === value);

export function WorkflowDock({
	defaultTab,
	output,
	step,
	code,
	runs,
}: {
	defaultTab: DockTab;
	output: ReactNode;
	step: ReactNode;
	code: ReactNode;
	runs: ReactNode;
}) {
	const { t } = useLingui();
	const { tab = defaultTab, function: selectedFunction } = routeApi.useSearch();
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
						tab: next === defaultTab ? undefined : next,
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
			<TabsContent value="output" className="min-h-0">
				<ScrollArea className="size-full">{output}</ScrollArea>
			</TabsContent>
			<TabsContent value="step" className="min-h-0">
				<ScrollArea className="size-full">
					{selectedFunction === undefined ? (
						step
					) : (
						<WorkflowFunctionPane name={selectedFunction} />
					)}
				</ScrollArea>
			</TabsContent>
			<TabsContent value="code" className="min-h-0">
				{code}
			</TabsContent>
			<TabsContent value="runs" className="min-h-0">
				<ScrollArea className="size-full">{runs}</ScrollArea>
			</TabsContent>
		</Tabs>
	);
}
