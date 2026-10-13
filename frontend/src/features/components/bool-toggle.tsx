import { EraserIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { Checkbox } from "#/ui/components/checkbox";

/** `value` null or undefined is unset: the checkbox shows `fallback`, muted. */
export function BoolToggle({
	id,
	name,
	value,
	fallback,
	resettable,
	disabled = false,
	onChange,
}: {
	id?: string;
	name: string;
	value: unknown;
	fallback: unknown;
	resettable: boolean;
	disabled?: boolean;
	onChange: (value: boolean | null) => void;
}) {
	const unset = value === null || value === undefined;
	return (
		<span className="inline-flex items-center gap-1.5 align-middle">
			<Checkbox
				id={id}
				checked={unset ? fallback === true : value === true}
				disabled={disabled}
				aria-label={unset ? `${name}, default` : name}
				className={cn(unset && "opacity-50")}
				onCheckedChange={(checked) => onChange(checked)}
			/>
			{unset ? (
				<span className="text-muted-foreground text-xs">default</span>
			) : (
				resettable &&
				!disabled && (
					<button
						type="button"
						aria-label={`Reset ${name} to default`}
						title="Reset to default"
						onClick={(event) => {
							event.stopPropagation();
							onChange(null);
						}}
						className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
					>
						<EraserIcon className="size-3.5" />
					</button>
				)
			)}
		</span>
	);
}
