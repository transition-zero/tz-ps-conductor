import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { cn } from "@/lib/utils";

function Slider<Value extends number | readonly number[]>({
	className,
	defaultValue,
	value,
	min = 0,
	max = 100,
	getAriaLabel,
	getAriaValueText,
	...props
}: SliderPrimitive.Root.Props<Value> &
	Pick<SliderPrimitive.Thumb.Props, "getAriaLabel" | "getAriaValueText">) {
	const held = Array.isArray(value)
		? value
		: Array.isArray(defaultValue)
			? defaultValue
			: [min, max];
	const places = Array.from({ length: held.length }, (_, place) => place);

	return (
		<SliderPrimitive.Root
			className={cn(
				"data-horizontal:w-full data-vertical:h-full data-disabled:opacity-50",
				className,
			)}
			data-slot="slider"
			defaultValue={defaultValue}
			value={value}
			min={min}
			max={max}
			{...props}
		>
			<SliderPrimitive.Control className="relative flex h-5 w-full touch-none items-center select-none data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col">
				<SliderPrimitive.Track
					data-slot="slider-track"
					className="relative grow rounded-full bg-border-strong select-none data-horizontal:h-0.5 data-horizontal:w-full data-vertical:h-full data-vertical:w-0.5"
				/>
				{places.map((index) => (
					<SliderPrimitive.Thumb
						key={index}
						index={index}
						data-slot="slider-thumb"
						getAriaLabel={getAriaLabel}
						getAriaValueText={getAriaValueText}
						className="size-4 rounded-full border-2 border-brand bg-popover outline-none has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
					/>
				))}
			</SliderPrimitive.Control>
		</SliderPrimitive.Root>
	);
}

function RangeSlider({
	value,
	...props
}: Omit<
	SliderPrimitive.Root.Props<readonly number[]> &
		Pick<SliderPrimitive.Thumb.Props, "getAriaLabel" | "getAriaValueText">,
	"defaultValue" | "value"
> & {
	value: readonly [number, number];
}) {
	return <Slider value={value} {...props} />;
}

export { RangeSlider, Slider };
