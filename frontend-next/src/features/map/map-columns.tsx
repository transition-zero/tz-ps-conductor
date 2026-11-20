import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { type RefObject, useId, useState } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { GROUPS } from "@/features/inspector/constants";
import { useGroupNames } from "@/features/inspector/use-group-names";
import { Checkbox } from "@/ui/checkbox";
import { Columns3Icon, SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

export function MapColumns({
	fields,
	hidden,
	container,
	onHiddenChange,
}: {
	fields: FieldDescription[];
	hidden: ReadonlySet<string>;
	container: RefObject<HTMLElement | null>;
	onHiddenChange: (hidden: ReadonlySet<string>) => void;
}) {
	const { t, i18n } = useLingui();
	const id = useId();
	const groupName = useGroupNames();
	const [query, setQuery] = useState("");
	const q = query.trim().toLowerCase();
	const showing = (names: string[], shown: boolean) => {
		const next = new Set(hidden);
		for (const name of names) {
			if (shown) next.delete(name);
			else next.add(name);
		}
		onHiddenChange(next);
	};
	const sections = GROUPS.map((group) => ({
		group,
		fields: fields.filter(
			(field) =>
				field.group === group &&
				(q === "" ||
					field.name.toLowerCase().includes(q) ||
					field.display_name.toLowerCase().includes(q)),
		),
	})).filter((section) => section.fields.length > 0);
	const shownCount = fields.filter((field) => !hidden.has(field.name)).length;
	return (
		<Popover>
			<PopoverTrigger
				render={
					<TooltipButton
						variant="ghost"
						size="sm"
						label={t`Columns`}
						aria-label={undefined}
						side="top"
						container={container}
					/>
				}
			>
				<Columns3Icon />
				{t`Columns`}
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="end"
				side="top"
				className="w-80 gap-1.5"
			>
				<div className="flex items-baseline justify-between px-1">
					<PopoverTitle>{t`Columns`}</PopoverTitle>
					<span className="text-xs text-muted-foreground tabular-nums">
						{t`${i18n.number(shownCount)} of ${i18n.number(fields.length)} shown`}
					</span>
				</div>
				<InputGroup>
					<InputGroupAddon>
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t`Search columns`}
						aria-label={t`Search columns`}
					/>
				</InputGroup>
				<ScrollArea className="flex max-h-105 min-h-0 flex-col">
					{sections.length === 0 && (
						<p className="px-2 py-3 text-sm text-muted-foreground">
							{t`No column matches "${query.trim()}".`}
						</p>
					)}
					{sections.map(({ group, fields: listed }) => {
						const names = listed.map((field) => field.name);
						const shown = names.filter((name) => !hidden.has(name)).length;
						const label = group === null ? t`Other` : groupName[group];
						return (
							<section
								key={group ?? ""}
								className="border-t py-1 first:border-t-0"
							>
								<label
									htmlFor={`${id}-${group ?? ""}`}
									className="flex h-8 items-center gap-2.5 rounded-md px-2 text-sm font-medium hover:bg-accent"
								>
									<Checkbox
										id={`${id}-${group ?? ""}`}
										aria-label={t`Show all ${label} columns`}
										checked={shown === names.length}
										onCheckedChange={(next) => showing(names, next)}
									/>
									<span className="flex-1">{label}</span>
									<span className="text-xs font-normal text-muted-foreground tabular-nums">
										{t`${i18n.number(shown)} of ${i18n.number(names.length)}`}
									</span>
								</label>
								{listed.map((field) => (
									<label
										key={field.name}
										htmlFor={`${id}-${field.name}`}
										className="flex h-8 items-center gap-2.5 rounded-md ps-7 pe-2 text-sm hover:bg-accent"
									>
										<Checkbox
											id={`${id}-${field.name}`}
											aria-label={t`Show ${field.display_name}`}
											checked={!hidden.has(field.name)}
											onCheckedChange={(next) => showing([field.name], next)}
										/>
										<span className="min-w-0 flex-1 truncate">
											{field.display_name}
										</span>
										<span className="shrink-0 text-xs text-foreground-faint">
											{field.name}
										</span>
									</label>
								))}
							</section>
						);
					})}
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
