import { useLingui } from "@lingui/react/macro";
import { ComingSoonItem } from "@/components/coming-soon-item";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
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
				<ComingSoonItem>
					<CopyIcon />
					{t`Make a copy…`}
				</ComingSoonItem>
				<ComingSoonItem>
					<FolderInputIcon />
					{t`Move to project…`}
				</ComingSoonItem>
				<DropdownMenuSeparator />
				<ComingSoonItem>
					<DownloadIcon />
					{t`Export netCDF`}
				</ComingSoonItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
