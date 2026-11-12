import { useEffect, useId, useRef, useState } from "react";
import { formatCount } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import type { FilterField, SeriesSetSearch } from "./series-set";

// Typing waits this long before the URL, and so the page's read, follows it.
const TYPING_MS = 250;

const SERIES_ITEMS = [
	{ value: "any", label: "With or without" },
	{ value: "with", label: "With a series" },
	{ value: "without", label: "Without a series" },
];

function keyLabel(field: FilterField["field"], key: string): string {
	if (key === "") {
		return "Not set";
	}
	if (field.value_type === "bool") {
		return key === "true" ? "Yes" : "No";
	}
	return key;
}

export function SeriesSetFilters({
	noun,
	filters,
	search,
	matched,
	total,
	onChange,
}: {
	noun: string;
	filters: readonly FilterField[];
	search: SeriesSetSearch;
	matched: number;
	total: number;
	onChange: (change: Partial<SeriesSetSearch>, replace?: boolean) => void;
}) {
	const nameId = useId();
	const [typed, setTyped] = useState(search.name ?? "");
	const name = search.name ?? "";
	const sent = useRef(name);
	const latest = useRef(onChange);
	latest.current = onChange;
	// The URL echoing what this input sent must not overwrite what was typed since.
	useEffect(() => {
		if (name !== sent.current) {
			sent.current = name;
			setTyped(name);
		}
	}, [name]);
	useEffect(() => {
		if (typed === name) {
			return;
		}
		const timer = setTimeout(() => {
			sent.current = typed;
			latest.current({ name: typed || undefined }, true);
		}, TYPING_MS);
		return () => clearTimeout(timer);
	}, [typed, name]);
	const chosen = search.filter ?? {};
	const filtered =
		name !== "" ||
		search.series !== undefined ||
		Object.keys(chosen).length > 0;

	return (
		<search
			aria-label={`Filter ${noun}`}
			className="flex flex-1 flex-wrap items-end gap-3"
		>
			<div className="flex flex-col gap-1">
				<Label htmlFor={nameId}>Name</Label>
				<Input
					id={nameId}
					type="search"
					placeholder="Part of a name"
					className="w-52"
					value={typed}
					onChange={(event) => setTyped(event.target.value)}
				/>
			</div>
			{filters.map((filter) => {
				const { field, keys } = filter;
				const values = chosen[field.name] ?? [];
				return (
					<div key={field.name} className="flex flex-col gap-1">
						<span aria-hidden="true" className="font-medium text-sm">
							{field.display_name}
						</span>
						<Select
							multiple
							value={values}
							items={keys.map((key) => ({
								value: key,
								label: keyLabel(field, key),
							}))}
							onValueChange={(next) => {
								const { [field.name]: _left, ...others } = chosen;
								onChange({
									filter:
										next.length === 0
											? others
											: { ...others, [field.name]: next },
								});
							}}
						>
							<SelectTrigger
								aria-label={field.display_name}
								className="min-w-36"
							>
								<SelectValue>
									{(shown: string[]) =>
										shown.length === 0
											? `Any ${field.display_name.toLowerCase()}`
											: shown.length === 1
												? keyLabel(field, shown[0] ?? "")
												: `${formatCount(shown.length)} chosen`
									}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{keys.map((key) => (
									<SelectItem key={key} value={key}>
										{keyLabel(field, key)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				);
			})}
			<div className="flex flex-col gap-1">
				<span aria-hidden="true" className="font-medium text-sm">
					Series
				</span>
				<Select
					value={search.series ?? "any"}
					items={SERIES_ITEMS}
					onValueChange={(next) =>
						onChange({
							series: next === "with" || next === "without" ? next : undefined,
						})
					}
				>
					<SelectTrigger aria-label="Series" className="min-w-40">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{SERIES_ITEMS.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			{filtered && (
				<Button
					variant="ghost"
					size="sm"
					onClick={() => {
						setTyped("");
						sent.current = "";
						onChange({ name: undefined, series: undefined, filter: undefined });
					}}
				>
					Clear filters
				</Button>
			)}
			<span className="ms-auto self-center text-muted-foreground text-sm">
				{formatCount(matched)} of {formatCount(total)} {noun}{" "}
				{matched === 1 ? "matches" : "match"}
			</span>
		</search>
	);
}
