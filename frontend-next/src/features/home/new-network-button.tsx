import { useLingui } from "@lingui/react/macro";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, CopyIcon, FileUpIcon, PlusIcon } from "@/ui/icons";

type Select = () => void;

export function NewNetworkButton({
	onBlank,
	onImport,
	onCopy,
	size = "default",
}: {
	onBlank?: Select;
	onImport?: Select;
	onCopy?: Select;
	size?: "default" | "lg";
}) {
	const { t } = useLingui();
	const disabled = !onBlank && !onImport && !onCopy;
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				size={size}
				disabled={!onBlank}
				onClick={onBlank}
				className="rounded-e-none"
			>
				<PlusIcon />
				{t`New network`}
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger
					disabled={disabled}
					render={
						<Button
							size={size === "lg" ? "icon-lg" : "icon"}
							aria-label={t`More ways to make a network`}
							className="rounded-s-none border-s-primary-foreground/25"
						/>
					}
				>
					<ChevronDownIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-70">
					<DropdownMenuItem disabled={!onImport} onClick={onImport}>
						<FileUpIcon />
						{t`Import a network…`}
					</DropdownMenuItem>
					<DropdownMenuItem disabled={!onBlank} onClick={onBlank}>
						<PlusIcon />
						{t`Blank network`}
					</DropdownMenuItem>
					{onCopy && (
						<DropdownMenuItem onClick={onCopy}>
							<CopyIcon />
							{t`Copy a network…`}
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}
