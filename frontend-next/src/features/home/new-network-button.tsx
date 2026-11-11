import { useLingui } from "@lingui/react/macro";
import type { ReactElement } from "react";
import { ComingSoon } from "@/components/coming-soon";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, CopyIcon, PlusIcon, UploadIcon } from "@/ui/icons";

type Select = () => void;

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
			<Soon when={disabled}>
				<Button
					disabled={disabled}
					focusableWhenDisabled
					onClick={onBlank}
					className="rounded-e-none aria-disabled:opacity-50"
				>
					<PlusIcon />
					{t`New network`}
				</Button>
			</Soon>
			<DropdownMenu>
				<Soon when={disabled}>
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
				</Soon>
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

function Soon({ when, children }: { when: boolean; children: ReactElement }) {
	return when ? <ComingSoon>{children}</ComingSoon> : children;
}
