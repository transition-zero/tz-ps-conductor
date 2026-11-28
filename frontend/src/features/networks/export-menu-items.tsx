import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { useExportNetwork } from "@/features/networks/use-export-network";
import { exportableFormats } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { DropdownMenuItem, DropdownMenuShortcut } from "@/ui/dropdown-menu";
import { DownloadIcon, Loader2Icon } from "@/ui/icons";

/**
 * `framework` is undefined while it is read and null when it could not be. `drafted`
 * says the draft has changes the file will not hold.
 */
export function ExportMenuItems({
	project,
	name,
	framework,
	version,
	drafted,
}: {
	project: string;
	name: string;
	framework: string | null | undefined;
	version?: string;
	drafted: boolean;
}) {
	const { t } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const start = useExportNetwork();

	if (
		framework === null ||
		(capabilities.data === undefined && capabilities.isError)
	)
		return (
			<DropdownMenuItem disabled>
				<DownloadIcon />
				{t`Export`}
				<DropdownMenuShortcut className="tracking-normal">
					{t`Unavailable`}
				</DropdownMenuShortcut>
			</DropdownMenuItem>
		);
	if (capabilities.data === undefined || framework === undefined)
		return (
			<DropdownMenuItem disabled>
				<Loader2Icon className="animate-spin" />
				{t`Export`}
			</DropdownMenuItem>
		);

	return exportableFormats(capabilities.data, framework).map(
		({ format, title, file_extension }) => (
			<DropdownMenuItem
				key={format}
				onClick={() => void start({ project, name, format, title, version })}
			>
				<DownloadIcon />
				{t`Export as ${title}`}
				<DropdownMenuShortcut
					className={cn(
						"tracking-normal",
						drafted &&
							"text-warning-text group-focus/dropdown-menu-item:text-warning-text",
					)}
				>
					{drafted ? t`Saved version` : file_extension}
				</DropdownMenuShortcut>
			</DropdownMenuItem>
		),
	);
}
