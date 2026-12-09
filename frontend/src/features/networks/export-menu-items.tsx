import { useLingui } from "@lingui/react/macro";
import { useExportNetwork } from "@/features/networks/use-export-network";
import { useExportableFormats } from "@/features/networks/use-exportable-formats";
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
} from "@/ui/dropdown-menu";
import { DownloadIcon, Loader2Icon } from "@/ui/icons";

/**
 * `framework` is undefined while it is read and null when it could not be. `drafted`
 * says the draft has changes the file will not hold. `separated` draws a separator
 * before the items, only when there are items. `extension` shows each format's file
 * extension beside it.
 */
export function ExportMenuItems({
	project,
	name,
	framework,
	version,
	drafted,
	separated = false,
	extension = true,
}: {
	project: string;
	name: string;
	framework: string | null | undefined;
	version?: string;
	drafted: boolean;
	separated?: boolean;
	extension?: boolean;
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
					{(drafted || extension) && (
						<DropdownMenuShortcut
							className="tracking-normal whitespace-nowrap"
							tone={drafted ? "warning" : undefined}
						>
							{drafted ? t`Saved version` : file_extension}
						</DropdownMenuShortcut>
					)}
				</DropdownMenuItem>
			))}
		</>
	);
}
