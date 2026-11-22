import { useLingui } from "@lingui/react/macro";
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
	onAddRow: () => void;
	// Absent until the panel can open.
	onAddInPanel?: () => void;
}

const OUTLINE =
	"border-primary/30 text-primary hover:bg-primary/5 hover:text-primary aria-expanded:bg-primary/5 aria-expanded:text-primary dark:bg-background dark:hover:bg-primary/10";

export function AddMenu({
	noun,
	disabled,
	onAddRow,
	onAddInPanel,
}: AddMenuProps) {
	const { t } = useLingui();
	const { one, other } = noun;
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				variant="outline"
				disabled={disabled}
				onClick={onAddRow}
				className={cn(OUTLINE, "rounded-e-none")}
			>
				<PlusIcon />
				{t`Add ${one}`}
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
				<DropdownMenuContent align="end" className="w-58">
					<DropdownMenuItem onClick={onAddRow}>
						<ListPlusIcon />
						{t`Add a row`}
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={onAddInPanel === undefined}
						onClick={onAddInPanel}
					>
						<PanelRightIcon />
						{t`Add in a panel…`}
					</DropdownMenuItem>
					<DropdownMenuItem disabled>
						<UploadIcon />
						{t`Import CSV…`}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}
