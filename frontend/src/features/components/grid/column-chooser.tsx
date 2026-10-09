import { ColumnsIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { Button } from "#/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";

// A view keeps its own choice: the solved grid's fields include outputs.
const storageKey = (framework: string, type: string, view?: string) =>
	`composer.columns.${framework}/${type}${view === undefined ? "" : `#${view}`}`;

function readChoice(key: string): Set<string> | undefined {
	try {
		const stored = localStorage.getItem(key);
		if (stored === null) {
			return undefined;
		}
		const parsed: unknown = JSON.parse(stored);
		return Array.isArray(parsed)
			? new Set(parsed.filter((item) => typeof item === "string"))
			: undefined;
	} catch {
		return undefined;
	}
}

function writeChoice(key: string, visible: ReadonlySet<string> | undefined) {
	try {
		if (visible === undefined) {
			localStorage.removeItem(key);
		} else {
			localStorage.setItem(key, JSON.stringify([...visible]));
		}
	} catch {
		// Storage can be full or blocked; the choice then lasts only while this grid
		// shows this type.
	}
}

export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	view?: string,
) {
	const key = storageKey(framework, type, view);
	const [chosen, setChosen] = useState(() => ({
		key,
		visible: readChoice(key),
	}));
	let current = chosen.visible;
	if (chosen.key !== key) {
		current = readChoice(key);
		setChosen({ key, visible: current });
	}
	const choose = (visible: ReadonlySet<string> | undefined) => {
		writeChoice(key, visible);
		setChosen({
			key,
			visible: visible === undefined ? undefined : new Set(visible),
		});
	};
	return [current ?? defaults, choose] as const;
}

export function ColumnChooser({
	fields,
	visible,
	onChange,
}: {
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	onChange: (visible: ReadonlySet<string> | undefined) => void;
}) {
	const shown = fields.filter((field) => visible.has(field.name)).length;

	const toggle = (name: string, checked: boolean) => {
		const next = new Set(visible);
		if (checked) {
			next.add(name);
		} else {
			next.delete(name);
		}
		onChange(next);
	};

	const required = fields.filter((field) => field.required === true);
	const others = fields.filter((field) => field.required !== true);
	const item = (field: FieldDescription) => (
		<DropdownMenuCheckboxItem
			key={field.name}
			checked={visible.has(field.name)}
			onCheckedChange={(checked) => toggle(field.name, checked)}
		>
			{field.display_name}
		</DropdownMenuCheckboxItem>
	);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
				<ColumnsIcon data-icon="inline-start" />
				Columns {shown + 1} / {fields.length + 1}
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="max-h-96 min-w-56">
				<DropdownMenuItem onClick={() => onChange(undefined)}>
					Default columns
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				{required.length > 0 && (
					<>
						<DropdownMenuGroup>
							<DropdownMenuLabel>Required</DropdownMenuLabel>
							{required.map(item)}
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
					</>
				)}
				{others.map(item)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
