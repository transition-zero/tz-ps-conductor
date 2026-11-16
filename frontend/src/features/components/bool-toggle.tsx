import { EraserIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { Checkbox } from "#/ui/components/checkbox";

/** `value` null is unset: the checkbox shows `fallback`, muted. */
export function BoolToggle({
	id,
	name,
	value,
	fallback,
	resettable,
	changed = false,
	disabled = false,
	required,
	invalid,
	describedBy,
	onChange,
}: {
	id?: string;
	name: string;
	value: boolean | null;
	fallback: boolean | null;
	resettable: boolean;
	changed?: boolean;
	disabled?: boolean;
	required?: boolean;
	invalid?: boolean;
	describedBy?: string;
	onChange: (value: boolean | null) => void;
}) {
	const unset = value === null;
	return (
		<span className="inline-flex items-center gap-1.5 align-middle">
			<Checkbox
				id={id}
				checked={unset ? fallback === true : value}
				disabled={disabled}
				aria-label={unset ? `${name}, default` : name}
				aria-required={required || undefined}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				className={cn(unset && "opacity-50", changed && "border-foreground/50")}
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
						className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
					>
						<EraserIcon className="size-3.5" />
					</button>
				)
			)}
		</span>
	);
}
