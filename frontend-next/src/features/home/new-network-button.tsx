import { useLingui } from "@lingui/react/macro";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, CopyIcon, PlusIcon, UploadIcon } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

type Select = () => void;

// Disabled until the New network epic passes every handler.
export function NewNetworkButton({
	onBlank,
	onImport,
	onCopy,
}: {
	onBlank?: Select;
	onImport?: Select;
	onCopy?: Select;
}) {
	const { t } = useLingui();
	const disabled = !onBlank || !onImport || !onCopy;
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<ComingSoon disabled={disabled}>
				<Button
					disabled={disabled}
					focusableWhenDisabled
					onClick={onBlank}
					className="rounded-e-none aria-disabled:opacity-50"
				>
					<PlusIcon />
					{t`New network`}
				</Button>
			</ComingSoon>
			<DropdownMenu>
				<ComingSoon disabled={disabled}>
					<DropdownMenuTrigger
						disabled={disabled}
						render={
							<Button
								focusableWhenDisabled
								size="icon"
								aria-label={t`More ways to make a network`}
								className="rounded-s-none border-s-primary-foreground/25 aria-disabled:opacity-50"
							/>
						}
					>
						<ChevronDownIcon />
					</DropdownMenuTrigger>
				</ComingSoon>
				<DropdownMenuContent align="end">
					<DropdownMenuItem onClick={onImport}>
						<UploadIcon />
						{t`Import a network…`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={onBlank}>
						<PlusIcon />
						{t`Blank network`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={onCopy}>
						<CopyIcon />
						{t`Copy a network…`}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}

export function ComingSoon({
	disabled,
	children,
}: {
	disabled: boolean;
	children: React.ReactElement;
}) {
	const { t } = useLingui();
	if (!disabled) return children;
	return (
		<Tooltip>
			<TooltipTrigger render={children} />
			<TooltipContent>{t`Coming soon`}</TooltipContent>
		</Tooltip>
	);
}
