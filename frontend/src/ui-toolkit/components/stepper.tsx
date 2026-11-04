import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { CheckIcon, CircleAlertIcon } from "@transitionzero/ui/icons";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import * as React from "react";
import { Spinner } from "./spinner";

type StepStatus = "complete" | "current" | "upcoming" | "failed";

const stepperVariants = cva("", {
	variants: {
		variant: {
			numbered: "flex gap-1.5",
			boxed: "grid auto-cols-fr grid-flow-col gap-2",
		},
	},
	defaultVariants: { variant: "numbered" },
});

const stepperItemVariants = cva("group/stepper-item relative", {
	variants: {
		variant: {
			numbered: "flex min-w-0 flex-1 flex-col gap-[7px] text-sm",
			boxed:
				"grid grid-cols-[14px_1fr] items-center gap-x-2 rounded-lg border bg-background px-3 py-2.5 data-[status=current]:border-brand-line data-[status=current]:bg-brand-soft",
		},
	},
	defaultVariants: { variant: "numbered" },
});

const StepperContext = React.createContext<"numbered" | "boxed">("numbered");
const StepNumberContext = React.createContext(0);

function Stepper({
	className,
	variant = "numbered",
	children,
	...props
}: React.ComponentProps<"ol"> & VariantProps<typeof stepperVariants>) {
	const resolved = variant ?? "numbered";
	return (
		<StepperContext.Provider value={resolved}>
			<ol
				data-slot="stepper"
				data-variant={resolved}
				className={cn(stepperVariants({ variant: resolved }), className)}
				{...props}
			>
				{React.Children.map(children, (child, index) => (
					<StepNumberContext.Provider value={index + 1}>
						{child}
					</StepNumberContext.Provider>
				))}
			</ol>
		</StepperContext.Provider>
	);
}

const STATUS_LABEL: Record<StepStatus, string> = {
	complete: "Complete",
	current: "In progress",
	upcoming: "Not started",
	failed: "Failed",
};

function StepperIndicator({ status }: { status: StepStatus }) {
	const variant = React.useContext(StepperContext);
	if (variant === "numbered") {
		return (
			<span
				data-slot="stepper-indicator"
				aria-hidden="true"
				className={cn(
					"h-[3px] rounded-full bg-border-strong",
					(status === "complete" || status === "current") && "bg-brand",
					status === "failed" && "bg-destructive",
				)}
			/>
		);
	}
	const label = STATUS_LABEL[status];
	if (status === "current") {
		return (
			<Spinner
				data-slot="stepper-indicator"
				aria-label={label}
				className="size-3.5"
			/>
		);
	}
	if (status === "upcoming") {
		return (
			<span
				data-slot="stepper-indicator"
				role="img"
				aria-label={label}
				className="size-3.5 rounded-full border border-border-strong"
			/>
		);
	}
	const Icon = status === "complete" ? CheckIcon : CircleAlertIcon;
	return (
		<Icon
			data-slot="stepper-indicator"
			role="img"
			aria-label={label}
			aria-hidden={false}
			className={cn(
				"size-3.5",
				status === "complete" ? "text-success" : "text-destructive",
			)}
		/>
	);
}

function StepperItem({
	className,
	status = "upcoming",
	children,
	...props
}: React.ComponentProps<"li"> & { status?: StepStatus }) {
	const variant = React.useContext(StepperContext);
	return (
		<li
			data-slot="stepper-item"
			data-status={status}
			aria-current={status === "current" ? "step" : undefined}
			className={cn(stepperItemVariants({ variant }), className)}
			{...props}
		>
			<StepperIndicator status={status} />
			{children}
		</li>
	);
}

function StepperTitle({
	className,
	children,
	...props
}: React.ComponentProps<"span">) {
	const variant = React.useContext(StepperContext);
	const number = React.useContext(StepNumberContext);
	return (
		<span
			data-slot="stepper-title"
			className={cn(
				"text-sm text-foreground",
				variant === "numbered"
					? "flex gap-1.5 group-data-[status=current]/stepper-item:font-medium"
					: "col-span-2 row-start-2 pt-1.5",
				className,
			)}
			{...props}
		>
			{variant === "numbered" && <span>{number}</span>}
			{children}
		</span>
	);
}

function StepperDescription({
	className,
	...props
}: React.ComponentProps<"span">) {
	return (
		<span
			data-slot="stepper-description"
			className={cn(
				"col-start-2 row-start-1 text-end text-[13px] text-foreground tabular-nums",
				className,
			)}
			{...props}
		/>
	);
}

function StepperTrigger({
	className,
	render,
	...props
}: useRender.ComponentProps<"button">) {
	return useRender({
		defaultTagName: "button",
		props: mergeProps<"button">(
			{
				type: render ? undefined : "button",
				className: cn(
					"rounded-sm text-start outline-none after:absolute after:inset-0 after:rounded-sm focus-visible:after:ring-3 focus-visible:after:ring-ring/50 disabled:pointer-events-none",
					className,
				),
			},
			props,
		),
		render,
		state: { slot: "stepper-trigger" },
	});
}

export {
	Stepper,
	StepperDescription,
	StepperItem,
	StepperTitle,
	StepperTrigger,
	stepperVariants,
};
