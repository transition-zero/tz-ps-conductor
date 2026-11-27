import { useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import type {
	FilterField,
	SeriesSetSearch,
} from "@/features/series/series-set";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";

// Typing waits this long before the URL, and so the page's read, follows it.
const TYPING_MS = 250;

export interface SeriesPageFiltersProps {
	noun: string;
	filters: readonly FilterField[];
	search: SeriesSetSearch;
	// An output's page leaves the series filter out: every component holds one.
	seriesFilter: boolean;
	onChange: (change: Partial<SeriesSetSearch>, replace?: boolean) => void;
}

export function SeriesPageFilters({
	noun,
	filters,
	search,
	seriesFilter,
	onChange,
}: SeriesPageFiltersProps) {
	const { t } = useLingui();
	const nameId = useId();
	// A one-component page shows its component here, so its filter is seen and cleared.
	const name = search.name ?? search.component ?? "";
	const [typed, setTyped] = useState(name);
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
		if (typed === name) return;
		const timer = setTimeout(() => {
			sent.current = typed;
			latest.current({ name: typed || undefined, component: undefined }, true);
		}, TYPING_MS);
		return () => clearTimeout(timer);
	}, [typed, name]);
	const chosen = search.filter ?? {};
	const keyLabel = (field: FilterField["field"], key: string) =>
		key === ""
			? t`Not set`
			: field.value_type === "bool" && key === "true"
				? t`Yes`
				: field.value_type === "bool" && key === "false"
					? t`No`
					: key;
	const seriesItems = [
		{ value: "any", label: t`With or without` },
		{ value: "with", label: t`With a series` },
		{ value: "without", label: t`Without a series` },
	];

	return (
		<search
			aria-label={t`Filter ${noun}`}
			className="flex flex-wrap items-end gap-3"
		>
			<div className="flex flex-col gap-1">
				<Label
					htmlFor={nameId}
					className="font-medium text-foreground-secondary text-xs"
				>
					{t`Name`}
				</Label>
				<Input
					id={nameId}
					type="search"
					placeholder={t`Part of a name`}
					className="w-45"
					value={typed}
					onChange={(event) => setTyped(event.target.value)}
				/>
			</div>
			{filters.map(({ field, keys }) => {
				const values = chosen[field.name] ?? [];
				return (
					<div key={field.name} className="flex flex-col gap-1">
						<span
							aria-hidden="true"
							className="font-medium text-foreground-secondary text-xs"
						>
							{field.name}
						</span>
						<Select
							multiple
							value={values}
							items={keys.map((key) => ({
								value: key,
								label: keyLabel(field, key),
							}))}
							onValueChange={(next: string[]) => {
								const { [field.name]: _left, ...others } = chosen;
								onChange({
									filter:
										next.length === 0
											? others
											: { ...others, [field.name]: next },
								});
							}}
						>
							<SelectTrigger aria-label={field.name} className="min-w-35">
								<SelectValue>
									{(shown: string[]) =>
										shown.length === 0
											? t`Any`
											: shown.map((key) => keyLabel(field, key)).join(", ")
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
			{seriesFilter && (
				<div className="flex flex-col gap-1">
					<span
						aria-hidden="true"
						className="font-medium text-foreground-secondary text-xs"
					>
						{t`Series`}
					</span>
					<Select
						value={search.series ?? "any"}
						items={seriesItems}
						onValueChange={(next) =>
							onChange({
								series:
									next === "with" || next === "without" ? next : undefined,
							})
						}
					>
						<SelectTrigger aria-label={t`Series`} className="min-w-42.5">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{seriesItems.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			)}
			<Button
				variant="link"
				className="px-0"
				onClick={() => {
					setTyped("");
					sent.current = "";
					onChange({
						name: undefined,
						component: undefined,
						series: undefined,
						filter: undefined,
					});
				}}
			>
				{t`Clear filters`}
			</Button>
		</search>
	);
}
