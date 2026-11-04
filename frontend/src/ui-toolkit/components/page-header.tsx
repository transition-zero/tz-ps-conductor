import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import { type ComponentProps, type ReactNode, useId } from "react";

function PageBody({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-body"
			className={cn(
				"mx-auto flex w-full max-w-310 flex-col px-4 pt-8 pb-10",
				className,
			)}
			{...props}
		/>
	);
}

function PageHeader({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-header"
			className={cn(
				"flex min-h-control items-start justify-between gap-4 px-2",
				className,
			)}
			{...props}
		/>
	);
}

function PageHeaderHeading({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-header-heading"
			className={cn("flex min-w-0 flex-col gap-1", className)}
			{...props}
		/>
	);
}

function PageHeaderTitle({ className, ...props }: ComponentProps<"h1">) {
	return (
		<h1
			data-slot="page-header-title"
			className={cn(
				"truncate text-[26px] leading-[1.45] font-semibold tracking-[-0.01em] text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function PageHeaderDescription({ className, ...props }: ComponentProps<"p">) {
	return (
		<p
			data-slot="page-header-description"
			className={cn("max-w-3xl text-sm text-foreground-secondary", className)}
			{...props}
		/>
	);
}

function PageHeaderActions({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-header-actions"
			className={cn("flex shrink-0 items-center gap-3", className)}
			{...props}
		/>
	);
}

function SectionLabel({
	className,
	render,
	...props
}: useRender.ComponentProps<"h2">) {
	return useRender({
		defaultTagName: "h2",
		props: mergeProps<"h2">(
			{
				className: cn(
					"text-[15px] leading-[1.3] font-semibold text-foreground",
					className,
				),
			},
			props,
		),
		render,
		state: { slot: "section-label" },
	});
}

function PageSection({
	title,
	actions,
	className,
	children,
	...props
}: Omit<ComponentProps<"section">, "title"> & {
	title: ReactNode;
	actions?: ReactNode;
}) {
	const heading = useId();
	return (
		<section
			data-slot="page-section"
			aria-labelledby={heading}
			className={cn("flex flex-col gap-3 pt-10", className)}
			{...props}
		>
			<div className="flex min-h-control-sm items-center justify-between gap-3">
				<SectionLabel id={heading}>{title}</SectionLabel>
				{actions}
			</div>
			{children}
		</section>
	);
}

export {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderDescription,
	PageHeaderHeading,
	PageHeaderTitle,
	PageSection,
	SectionLabel,
};
