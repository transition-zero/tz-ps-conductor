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

const ITEM = "h-10 gap-3 rounded-menu-row px-3 font-medium";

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
			<DropdownMenuContent
				align="end"
				className="w-60 rounded-menu border-0 p-2 shadow-menu"
			>
				<ComingSoonItem className={ITEM}>
					<CopyIcon />
					{t`Make a copy…`}
				</ComingSoonItem>
				<ComingSoonItem className={ITEM}>
					<FolderInputIcon />
					{t`Move to project…`}
				</ComingSoonItem>
				<DropdownMenuSeparator className="-mx-2 my-1.5" />
				<ComingSoonItem className={ITEM}>
					<DownloadIcon />
					{t`Export netCDF`}
				</ComingSoonItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
