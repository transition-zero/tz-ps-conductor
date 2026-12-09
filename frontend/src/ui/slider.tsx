import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { cn } from "@/lib/utils";

// By place: the start of the range, then its end.
const THUMBS = [0, 1] as const;

function RangeSlider({
	className,
	value,
	getAriaLabel,
	getAriaValueText,
	...props
}: Omit<SliderPrimitive.Root.Props<readonly number[]>, "defaultValue"> & {
	value: readonly [number, number];
} & Pick<SliderPrimitive.Thumb.Props, "getAriaLabel" | "getAriaValueText">) {
	return (
		<SliderPrimitive.Root
			data-slot="slider"
			className={cn("w-full data-disabled:opacity-50", className)}
			value={value}
			{...props}
		>
			<SliderPrimitive.Control className="flex h-5 w-full touch-none items-center select-none">
				<SliderPrimitive.Track
					data-slot="slider-track"
					className="h-0.5 w-full rounded-full bg-border-strong"
				>
					{THUMBS.map((index) => (
						<SliderPrimitive.Thumb
							key={index}
							index={index}
							data-slot="slider-thumb"
							getAriaLabel={getAriaLabel}
							getAriaValueText={getAriaValueText}
							className="size-4 rounded-full border-2 border-brand bg-popover outline-none has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
						/>
					))}
				</SliderPrimitive.Track>
			</SliderPrimitive.Control>
		</SliderPrimitive.Root>
	);
}

export { RangeSlider };
