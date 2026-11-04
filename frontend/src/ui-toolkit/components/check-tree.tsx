import { FolderIcon } from "@transitionzero/ui/icons";
import { cn } from "cn";
import type * as React from "react";
import { Checkbox } from "./checkbox";

interface Folder<T> {
	name: string;
	path: string;
	items: T[];
	folders: Folder<T>[];
}

function buildTree<T>(
	items: readonly T[],
	folders: (item: T) => readonly string[],
): Folder<T> {
	const root: Folder<T> = { name: "", path: "", items: [], folders: [] };
	for (const item of items) {
		let at = root;
		for (const name of folders(item)) {
			let next = at.folders.find((folder) => folder.name === name);
			if (next === undefined) {
				next = { name, path: `${at.path}${name}/`, items: [], folders: [] };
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

function moveFocus(event: React.KeyboardEvent<HTMLElement>) {
	const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
	if (step === undefined) {
		return;
	}
	const boxes = [
		...event.currentTarget.querySelectorAll<HTMLElement>(
			"[role=checkbox]:not([aria-disabled=true])",
		),
	];
	const at = boxes.indexOf(document.activeElement as HTMLElement);
	const next = boxes[at + step];
	if (at !== -1 && next !== undefined) {
		event.preventDefault();
		next.focus();
	}
}

// A folder's items come before its subfolders, each in the order given.
function CheckTree<T>({
	items,
	id,
	folders,
	label,
	disabled = () => false,
	selected,
	onSelectedChange,
	className,
	children,
}: {
	items: readonly T[];
	id: (item: T) => string;
	// The folders above the item, outermost first.
	folders: (item: T) => readonly string[];
	// The accessible name of the item's box.
	label: (item: T) => string;
	disabled?: (item: T) => boolean;
	selected: ReadonlySet<string>;
	onSelectedChange: (selected: Set<string>) => void;
	className?: string;
	children: (item: T) => React.ReactNode;
}) {
	const root = buildTree(items, folders);
	const indent = (depth: number) => ({
		paddingInlineStart: `${0.75 + depth * 1.25}rem`,
	});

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

	const renderFolder = (folder: Folder<T>, depth: number): React.ReactNode => (
		<>
			{folder.items.map((item) => (
				<li
					key={id(item)}
					className="flex items-center gap-3 border-b py-2 pe-3 last:border-b-0"
					style={indent(depth)}
				>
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
					<div className="min-w-0 flex-1">{children(item)}</div>
				</li>
			))}
			{folder.folders.map((sub) => (
				<li key={sub.path} className="border-b last:border-b-0">
					<div
						className="flex items-center gap-3 border-b py-2 pe-3 text-sm"
						style={indent(depth)}
					>
						{groupBox(itemsBelow(sub), sub.path)}
						<FolderIcon
							aria-hidden="true"
							className="size-4 text-muted-foreground"
						/>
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
		// biome-ignore lint/a11y/noStaticElementInteractions: arrows move focus between the boxes inside.
		<div
			data-slot="check-tree"
			className={cn("grid gap-2", className)}
			onKeyDown={moveFocus}
		>
			<div className="flex items-center gap-3 px-3 text-sm">
				{groupBox(items, "Select all")}
				<span aria-hidden="true" className="flex-1">
					Select all
				</span>
				<span className="text-xs text-muted-foreground">
					{count} of {open.length} selected
				</span>
			</div>
			<ul className="overflow-y-auto rounded-lg border bg-card">
				{renderFolder(root, 0)}
			</ul>
		</div>
	);
}

export { CheckTree };
