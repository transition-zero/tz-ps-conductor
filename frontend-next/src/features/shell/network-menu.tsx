import { useLingui } from "@lingui/react/macro";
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
				<DropdownMenuItem disabled>
					<CopyIcon />
					{t`Make a copy…`}
				</DropdownMenuItem>
				<DropdownMenuItem disabled>
					<FolderInputIcon />
					{t`Move to project…`}
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem disabled>
					<DownloadIcon />
					{t`Export netCDF`}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
