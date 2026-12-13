import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** A step preview's tables, each opening its rows in the dock's Output tab. */
export function WorkflowOutputTablesMenu({
	id,
	preview,
}: {
	id: string;
	preview: StepPreview;
}) {
	const { t, i18n } = useLingui();
	const navigate = routeApi.useNavigate();
	const openTableOf = useWorkflowPasses((state) => state.openTableOf);
	const count = i18n.number(preview.tables.length);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="xs"
						className="font-normal text-foreground-secondary"
					/>
				}
			>
				{t`Tables · ${count}`}
				<ChevronDownIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-56">
				{preview.tables.map((table) => {
					const rows = i18n.number(table.row_count);
					const columns = i18n.number(table.columns.length);
					return (
						<DropdownMenuItem
							key={table.name}
							onClick={() => {
								openTableOf(id, table.name);
								void navigate({
									search: (prev) => ({
										...prev,
										tab: "output",
										step: id,
										function: undefined,
									}),
									replace: true,
								});
							}}
						>
							{table.name.replaceAll(".", " · ")}
							<span className="ms-auto ps-4 text-muted-foreground tabular-nums">
								{t`${rows} × ${columns}`}
							</span>
						</DropdownMenuItem>
					);
				})}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
