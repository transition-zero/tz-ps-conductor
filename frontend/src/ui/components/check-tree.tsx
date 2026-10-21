// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. A tree of
// rows with check boxes, which the registry does not offer. `shadcn add` never touches it.
import { FolderIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import type { ReactNode } from "react";
import { Checkbox } from "@/ui/components/checkbox";

interface CheckTreeProps<T> {
	items: readonly T[];
	id: (item: T) => string;
	// The folders above the item, outermost first.
	folders: (item: T) => readonly string[];
	// The accessible name of the item's box.
	label: (item: T) => string;
	disabled?: (item: T) => boolean;
	selected: ReadonlySet<string>;
	onSelectedChange: (selected: Set<string>) => void;
	header?: ReactNode;
	className?: string;
	children: (item: T) => ReactNode;
}

interface Folder<T> {
	name: string;
	path: string;
	items: T[];
	folders: Folder<T>[];
}

function folderOf<T>(name: string, path: string): Folder<T> {
	return { name, path, items: [], folders: [] };
}

function buildTree<T>(
	items: readonly T[],
	folders: (item: T) => readonly string[],
): Folder<T> {
	const root = folderOf<T>("", "");
	for (const item of items) {
		let at = root;
		for (const name of folders(item)) {
			let next = at.folders.find((folder) => folder.name === name);
			if (next === undefined) {
				next = folderOf<T>(name, `${at.path}${name}/`);
				at.folders.push(next);
			}
			at = next;
		}
		at.items.push(item);
	}
	return root;
}

function itemsBelow<T>(folder: Folder<T>): T[] {
	return [...folder.items, ...folder.folders.flatMap(itemsBelow)];
}

const INDENT_REM = 1.25;

// A folder's items come before its subfolders, each in the order given.
export function CheckTree<T>({
	items,
	id,
	folders,
	label,
	disabled = () => false,
	selected,
	onSelectedChange,
	header,
	className,
	children,
}: CheckTreeProps<T>) {
	const root = buildTree(items, folders);

	const groupBox = (below: readonly T[], name: string) => {
		const open = below.filter((item) => !disabled(item)).map(id);
		const count = open.filter((key) => selected.has(key)).length;
		return (
			<Checkbox
				aria-label={name}
				disabled={open.length === 0}
				checked={open.length > 0 && count === open.length}
				indeterminate={count > 0 && count < open.length}
				onCheckedChange={() => {
					const next = new Set(selected);
					for (const key of open) {
						if (count === open.length) {
							next.delete(key);
						} else {
							next.add(key);
						}
					}
					onSelectedChange(next);
				}}
			/>
		);
	};

	const renderFolder = (folder: Folder<T>, depth: number): ReactNode => (
		<>
			{folder.items.map((item) => (
				<li
					key={id(item)}
					className="flex items-start gap-3 border-b py-2 pe-3 last:border-b-0"
					style={{ paddingInlineStart: `${0.75 + depth * INDENT_REM}rem` }}
				>
					<span className="flex min-h-8 items-center">
						<Checkbox
							aria-label={label(item)}
							disabled={disabled(item)}
							checked={selected.has(id(item))}
							onCheckedChange={(checked) => {
								const next = new Set(selected);
								if (checked) {
									next.add(id(item));
								} else {
									next.delete(id(item));
								}
								onSelectedChange(next);
							}}
						/>
					</span>
					<div className="min-w-0 flex-1">{children(item)}</div>
				</li>
			))}
			{folder.folders.map((sub) => (
				<li key={sub.path} className="border-b last:border-b-0">
					<div
						className="flex items-center gap-3 border-b py-2 pe-3"
						style={{ paddingInlineStart: `${0.75 + depth * INDENT_REM}rem` }}
					>
						{groupBox(itemsBelow(sub), sub.path)}
						<FolderIcon aria-hidden className="size-4 text-muted-foreground" />
						<span className="truncate">{sub.name}/</span>
					</div>
					<ul aria-label={sub.path}>{renderFolder(sub, depth + 1)}</ul>
				</li>
			))}
		</>
	);

	const open = items.filter((item) => !disabled(item));
	const count = open.filter((item) => selected.has(id(item))).length;

	return (
		<div className="grid gap-2">
			<div className="flex items-center gap-2 px-3">
				{groupBox(items, "Select all")}
				<span aria-hidden className="flex-1">
					Select all
				</span>
				<span className="text-muted-foreground text-xs">
					{count} of {items.length} selected
				</span>
			</div>
			<div className={cn("overflow-y-auto rounded-lg border", className)}>
				{header}
				<ul>{renderFolder(root, 0)}</ul>
			</div>
		</div>
	);
}
