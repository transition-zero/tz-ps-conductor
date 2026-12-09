import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";

export function Choice<T extends string>({
	value,
	items,
	onChange,
	className,
	...trigger
}: {
	value: T;
	items: readonly { value: T; label: string }[];
	onChange: (next: T) => void;
	className: string;
	id?: string;
	"aria-label"?: string;
}) {
	return (
		<Select
			value={value}
			items={items}
			onValueChange={(next: T | null) => {
				if (next !== null) onChange(next);
			}}
		>
			<SelectTrigger className={`bg-card ${className}`} {...trigger}>
				<SelectValue />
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
