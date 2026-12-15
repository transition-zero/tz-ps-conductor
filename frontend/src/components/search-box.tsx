import { useLingui } from "@lingui/react/macro";
import { type Ref, useEffect, useEffectEvent, useState } from "react";
import { SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";

export function SearchBox({
	kind,
	search,
	onSearch,
	onType,
	ref,
}: {
	kind: "projects" | "networks" | "workflows";
	search: string | undefined;
	onSearch: (next: string | undefined) => void;
	onType?: () => void;
	ref?: Ref<HTMLInputElement>;
}) {
	const { t } = useLingui();
	const [typed, setTyped] = useState(search ?? "");
	const [shown, setShown] = useState(search);
	const [written, setWritten] = useState<string | null | undefined>(null);
	if (search !== shown) {
		setShown(search);
		if (search !== written) setTyped(search ?? "");
		else setWritten(null);
	}
	const write = useEffectEvent((next: string | undefined) => {
		setWritten(next);
		onSearch(next);
	});

	useEffect(() => {
		const next = typed.trim() || undefined;
		if (next === search) return;
		const timer = setTimeout(() => write(next), 150);
		return () => clearTimeout(timer);
	}, [typed, search]);

	const label = {
		projects: t`Search projects`,
		networks: t`Search networks`,
		workflows: t`Search workflows`,
	}[kind];
	return (
		<InputGroup
			variant="filled"
			className="h-10 min-w-0 flex-1 rounded-md sm:w-65 sm:flex-none"
		>
			<InputGroupAddon className="ps-3 pe-1 text-foreground-secondary">
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput
				ref={ref}
				type="search"
				value={typed}
				onChange={(event) => {
					setTyped(event.target.value);
					onType?.();
				}}
				placeholder={label}
				aria-label={label}
				className="text-sm"
			/>
		</InputGroup>
	);
}
