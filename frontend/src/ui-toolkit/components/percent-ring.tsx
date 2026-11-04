import { cn } from "cn";

const RADIUS = 6.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function PercentRing({
	className,
	value,
	...props
}: Omit<React.ComponentProps<"span">, "children"> & { value: number }) {
	const percent = Math.round(Math.min(100, Math.max(0, value)));
	return (
		<span
			data-slot="percent-ring"
			className={cn(
				"inline-flex items-center gap-2 text-sm text-foreground-secondary tabular-nums",
				className,
			)}
			{...props}
		>
			<svg
				aria-hidden="true"
				viewBox="0 0 18 18"
				className="size-[18px] shrink-0 -rotate-90"
			>
				<circle
					cx="9"
					cy="9"
					r={RADIUS}
					fill="none"
					strokeWidth="3.2"
					className="stroke-border-strong"
				/>
				<circle
					data-slot="percent-ring-arc"
					cx="9"
					cy="9"
					r={RADIUS}
					fill="none"
					strokeWidth="3.2"
					strokeDasharray={`${(CIRCUMFERENCE * percent) / 100} ${CIRCUMFERENCE}`}
					className="stroke-brand"
				/>
			</svg>
			{percent}%
		</span>
	);
}

export { PercentRing };
