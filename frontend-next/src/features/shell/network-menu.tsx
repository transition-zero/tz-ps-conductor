import { useLingui } from "@lingui/react/macro";
import { useParams } from "@tanstack/react-router";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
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
	const { project = "", name = "" } = useParams({ strict: false });
	const readOnly = useReadOnlyVersion();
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
				<DropdownMenuItem
					onClick={() =>
						useMakeCopy
							.getState()
							.open({ project, name, versionId: readOnly?.version_id })
					}
				>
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
