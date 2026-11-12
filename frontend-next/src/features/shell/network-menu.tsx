import { useLingui } from "@lingui/react/macro";
import { ComingSoon } from "@/components/coming-soon";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CopyIcon,
	DownloadIcon,
	EllipsisIcon,
	FolderInputIcon,
} from "@/ui/icons";

export function NetworkMenu() {
	const { t } = useLingui();
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button variant="ghost" size="icon" aria-label={t`Network menu`} />
				}
			>
				<EllipsisIcon strokeWidth={1.75} />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-57.5">
				<ComingSoon>
					<DropdownMenuItem
						disabled
						className="data-disabled:pointer-events-auto"
					>
						<CopyIcon />
						{t`Make a copy…`}
					</DropdownMenuItem>
				</ComingSoon>
				<ComingSoon>
					<DropdownMenuItem
						disabled
						className="data-disabled:pointer-events-auto"
					>
						<FolderInputIcon />
						{t`Move to project…`}
					</DropdownMenuItem>
				</ComingSoon>
				<DropdownMenuSeparator />
				<ComingSoon>
					<DropdownMenuItem
						disabled
						className="data-disabled:pointer-events-auto"
					>
						<DownloadIcon />
						{t`Export netCDF`}
					</DropdownMenuItem>
				</ComingSoon>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
