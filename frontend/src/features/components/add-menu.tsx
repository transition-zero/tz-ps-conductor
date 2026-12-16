import { useLingui } from "@lingui/react/macro";
import { type Ref, useContext, useState } from "react";
import { PopupContainer } from "@/components/popup-container";
import { ADD_OUTLINE } from "@/features/components/constants";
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
	// Absent for a type that imports nothing.
	onImport?: () => void;
	ref?: Ref<HTMLButtonElement>;
}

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
	const [addedRow, setAddedRow] = useState(false);
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				ref={ref}
				variant="outline"
				disabled={disabled}
				onClick={onRepeat}
				title={t`Add ${one}`}
				className={cn(ADD_OUTLINE, "rounded-e-none")}
			>
				<PlusIcon />
				<span className="@max-3xl/toolbar:sr-only">{t`Add ${one}`}</span>
			</Button>
			<DropdownMenu onOpenChange={(open) => open && setAddedRow(false)}>
				<DropdownMenuTrigger
					disabled={disabled}
					render={
						<Button
							variant="outline"
							size="icon"
							aria-label={t`More ways to add ${other}`}
							className={cn(ADD_OUTLINE, "-ms-px w-7 rounded-s-none")}
						/>
					}
				>
					<ChevronDownIcon />
				</DropdownMenuTrigger>
				{/* Add a row hands focus to the new row's cell; anything else comes back here. */}
				<DropdownMenuContent
					container={container}
					align="end"
					className="w-58"
					// A boolean, not a function: a function makes Base UI pull focus back even
					// when the panel has taken it.
					finalFocus={!addedRow}
				>
					<DropdownMenuItem
						onClick={() => {
							setAddedRow(true);
							onAddRow();
						}}
					>
						<ListPlusIcon />
						{t`Add a row`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={onAddInPanel}>
						<PanelRightIcon />
						{t`Add in a panel…`}
					</DropdownMenuItem>
					{onImport !== undefined && (
						<DropdownMenuItem onClick={onImport}>
							<UploadIcon />
							{t`Import CSV…`}
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}
