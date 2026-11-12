import type { ComponentProps } from "react";
import { UNCHOSEN } from "@/features/runs/solve-dialog/solve-options";
import { cn } from "@/lib/utils";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";

export function ItemsSelect({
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
