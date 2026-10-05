// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. The page
// title row with a subtitle and an actions slot. `shadcn add` never touches it.
import { cn } from "cn";
import type { ComponentProps } from "react";

function PageBody({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-body"
			className={cn(
				"flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5",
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
				"flex min-h-9 flex-col gap-2 @xl/main:flex-row @xl/main:items-center @xl/main:justify-between",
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
				"truncate font-medium text-xl @md/main:text-2xl",
				className,
			)}
			{...props}
		/>
	);
}

function PageHeaderSubtitle({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-header-subtitle"
			className={cn("text-muted-foreground text-sm", className)}
			{...props}
		/>
	);
}

function PageHeaderActions({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-header-actions"
			className={cn("flex shrink-0 items-center gap-2", className)}
			{...props}
		/>
	);
}

export {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
};
