import { useLingui } from "@lingui/react/macro";
import { type RefObject, useRef } from "react";
import type { DraftRow } from "@/features/drafts/draft";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CopyPlusIcon,
	EllipsisIcon,
	PencilIcon,
	RotateCcwIcon,
	Trash2Icon,
} from "@/ui/icons";

export interface RowMenuActions {
	onEdit: (row: DraftRow) => void;
	onDuplicate: (row: DraftRow) => void;
	// Absent while a delete cannot start.
	onDelete?: (row: DraftRow) => void;
	onRestore: (row: DraftRow) => void;
}

const focusMovedOn = () => {
	const active = document.activeElement;
	return (
		active instanceof HTMLElement &&
		active !== document.body &&
		active.closest('[role="menu"]') === null
	);
};

// Read when an item is chosen, so a cell the grid has not redrawn calls the page's
// current handlers.
export function RowMenu({
	row,
	actions,
}: {
	row: DraftRow;
	actions: RefObject<RowMenuActions | undefined>;
}) {
	const { t } = useLingui();
	const name = row.body.name;
	const deleted = row.status === "deleted";
	const trigger = useRef<HTMLButtonElement>(null);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				ref={trigger}
				aria-label={t`${name} row actions`}
				// Out of the tab order: focus coming back to the cell would land here, and
				// Enter would open this menu in place of the name's editor. Shift+F10 or
				// the menu key on the cell opens it.
				tabIndex={-1}
				// The cell would take the press as the start of a range.
				onPointerDown={(event) => event.stopPropagation()}
				onMouseDown={(event) => event.stopPropagation()}
				className="flex size-6 shrink-0 items-center justify-center rounded-md bg-card text-muted-foreground opacity-0 ring-1 ring-border outline-none hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:opacity-100 in-[.ag-row-hover]:opacity-100"
			>
				<EllipsisIcon className="size-3.5" />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="w-50"
				// Closed from the keyboard: back to the cell, where Enter edits the name. An
				// item that moved focus on, as into a panel it opened, keeps it there.
				finalFocus={(closeType) =>
					focusMovedOn()
						? false
						: (closeType === "keyboard" &&
								trigger.current?.closest<HTMLElement>('[role="gridcell"]')) ||
							true
				}
			>
				{deleted ? (
					<DropdownMenuItem onClick={() => actions.current?.onRestore(row)}>
						<RotateCcwIcon />
						{t`Restore row`}
					</DropdownMenuItem>
				) : (
					<>
						<DropdownMenuItem onClick={() => actions.current?.onEdit(row)}>
							<PencilIcon />
							{t`Edit…`}
						</DropdownMenuItem>
						<DropdownMenuItem onClick={() => actions.current?.onDuplicate(row)}>
							<CopyPlusIcon />
							{t`Duplicate…`}
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<RowMenuDelete row={row} actions={actions} />
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// Drawn only while the menu is open, so it reads the handlers as they are then.
function RowMenuDelete({
	row,
	actions,
}: {
	row: DraftRow;
	actions: RefObject<RowMenuActions | undefined>;
}) {
	const { t } = useLingui();
	return (
		<DropdownMenuItem
			variant="destructive"
			disabled={actions.current?.onDelete === undefined}
			onClick={() => actions.current?.onDelete?.(row)}
		>
			<Trash2Icon />
			{t`Delete`}
		</DropdownMenuItem>
	);
}
