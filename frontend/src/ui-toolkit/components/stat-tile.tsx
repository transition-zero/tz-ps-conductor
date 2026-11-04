import { cn } from "cn";

function StatGroup({ className, ...props }: React.ComponentProps<"dl">) {
	return (
		<dl
			data-slot="stat-group"
			className={cn(
				"grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-x-8 gap-y-6 rounded-panel bg-card p-5 text-card-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function StatTile({
	className,
	label,
	value,
	unit,
	note,
	...props
}: Omit<React.ComponentProps<"div">, "children"> & {
	label: React.ReactNode;
	value: React.ReactNode;
	unit?: React.ReactNode;
	note?: React.ReactNode;
}) {
	return (
		<div
			data-slot="stat-tile"
			className={cn("flex flex-col", className)}
			{...props}
		>
			<dt className="text-sm leading-[1.3] font-medium">{label}</dt>
			<dd className="flex flex-col">
				<span className="flex items-baseline gap-2 pt-2">
					<span className="text-2xl leading-[1.45] font-bold tracking-[-0.03em] tabular-nums">
						{value}
					</span>
					{unit && <span className="text-[13px]">{unit}</span>}
				</span>
				{note && <span className="pt-1.5 text-[13px]">{note}</span>}
			</dd>
		</div>
	);
}

export { StatGroup, StatTile };
