import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { UNCHOSEN } from "./solve-options";

export function Choice({
	value,
	items,
	placeholder,
	disabled,
	className,
	onChange,
	...trigger
}: {
	value: string;
	items: { value: string; label: string }[];
	placeholder?: string;
	disabled?: boolean;
	onChange: (value: string) => void;
} & Omit<ComponentProps<typeof SelectTrigger>, "onChange">) {
	const empty = placeholder !== undefined && value === UNCHOSEN;
	return (
		<Select
			// Base UI shows the placeholder only for null.
			value={empty ? null : value}
			items={items}
			disabled={disabled}
			onValueChange={(next) => onChange(String(next ?? UNCHOSEN))}
		>
			<SelectTrigger
				className={cn(className, empty && "text-foreground-faint")}
				{...trigger}
			>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
