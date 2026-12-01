import { useLingui } from "@lingui/react/macro";
import { type Ref, useContext } from "react";
import { PopupContainer } from "@/components/popup-container";
import type { TypeNoun } from "@/features/components/use-range-writes";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ChevronDownIcon,
	ListPlusIcon,
	PanelRightIcon,
	PlusIcon,
	UploadIcon,
} from "@/ui/icons";

export interface AddMenuProps {
	noun: TypeNoun;
	disabled: boolean;
	// The main click, which repeats the way this browser last added.
	onRepeat: () => void;
	onAddRow: () => void;
	onAddInPanel: () => void;
	onImport: () => void;
	ref?: Ref<HTMLButtonElement>;
}

const OUTLINE =
	"border-primary/30 text-primary hover:bg-primary/5 hover:text-primary aria-expanded:bg-primary/5 aria-expanded:text-primary dark:bg-background dark:hover:bg-primary/10";

export function AddMenu({
	noun,
	disabled,
	onRepeat,
	onAddRow,
	onAddInPanel,
	onImport,
	ref,
}: AddMenuProps) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const { one, other } = noun;
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				ref={ref}
				variant="outline"
				disabled={disabled}
				onClick={onRepeat}
				title={t`Add ${one}`}
				className={cn(OUTLINE, "rounded-e-none")}
			>
				<PlusIcon />
				<span className="@max-3xl/toolbar:sr-only">{t`Add ${one}`}</span>
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger
					disabled={disabled}
					render={
						<Button
							variant="outline"
							size="icon"
							aria-label={t`More ways to add ${other}`}
							className={cn(OUTLINE, "-ms-px rounded-s-none")}
						/>
					}
				>
					<ChevronDownIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent container={container} align="end" className="w-58">
					<DropdownMenuItem onClick={onAddRow}>
						<ListPlusIcon />
						{t`Add a row`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={onAddInPanel}>
						<PanelRightIcon />
						{t`Add in a panel…`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={onImport}>
						<UploadIcon />
						{t`Import CSV…`}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}
