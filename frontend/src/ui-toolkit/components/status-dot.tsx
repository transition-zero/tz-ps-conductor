import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const statusDotVariants = cva("inline-block size-[7px] shrink-0 rounded-full", {
	variants: {
		tone: {
			neutral: "bg-foreground/70",
			success: "bg-success",
			warning: "bg-warning",
			destructive: "bg-destructive",
			idle: "border border-dashed border-foreground-faint",
		},
	},
	defaultVariants: { tone: "neutral" },
});

function StatusDot({
	className,
	tone,
	...props
}: React.ComponentProps<"span"> & VariantProps<typeof statusDotVariants>) {
	const labelled = props["aria-label"] !== undefined;
	return (
		<span
			data-slot="status-dot"
			role={labelled ? "img" : undefined}
			aria-hidden={labelled ? undefined : true}
			className={cn(statusDotVariants({ tone, className }))}
			{...props}
		/>
	);
}

export { StatusDot, statusDotVariants };
