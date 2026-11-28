import { useLingui } from "@lingui/react/macro";
import { useExportNetwork } from "@/features/networks/use-export-network";
import { useExportableFormats } from "@/features/networks/use-exportable-formats";
import { cn } from "@/lib/utils";
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
} from "@/ui/dropdown-menu";
import { DownloadIcon, Loader2Icon } from "@/ui/icons";

/**
 * `framework` is undefined while it is read and null when it could not be. `drafted`
 * says the draft has changes the file will not hold. `separated` draws a separator
 * before the items, only when there are items.
 */
export function ExportMenuItems({
	project,
	name,
	framework,
	version,
	drafted,
	separated = false,
}: {
	project: string;
	name: string;
	framework: string | null | undefined;
	version?: string;
	drafted: boolean;
	separated?: boolean;
}) {
	const { t } = useLingui();
	const formats = useExportableFormats(framework);
	const start = useExportNetwork();

	if (Array.isArray(formats) && formats.length === 0) return null;
	const separator = separated && <DropdownMenuSeparator />;
	if (formats === "unavailable")
		return (
			<>
				{separator}
				<DropdownMenuItem disabled>
					<DownloadIcon />
					{t`Export`}
					<DropdownMenuShortcut className="tracking-normal">
						{t`Unavailable`}
					</DropdownMenuShortcut>
				</DropdownMenuItem>
			</>
		);
	if (formats === "loading")
		return (
			<>
				{separator}
				<DropdownMenuItem disabled>
					<Loader2Icon className="animate-spin" />
					{t`Export`}
				</DropdownMenuItem>
			</>
		);

	return (
		<>
			{separator}
			{formats.map(({ format, title, file_extension }) => (
				<DropdownMenuItem
					key={format}
					onClick={() => void start({ project, name, format, title, version })}
				>
					<DownloadIcon />
					{t`Export as ${title}`}
					<DropdownMenuShortcut
						className={cn(
							"tracking-normal whitespace-nowrap",
							// The item's focus style recolours every descendant; the note keeps the draft colour.
							drafted && "text-warning-text!",
						)}
					>
						{drafted ? t`Saved version` : file_extension}
					</DropdownMenuShortcut>
				</DropdownMenuItem>
			))}
		</>
	);
}
