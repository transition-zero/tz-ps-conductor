import { cn } from "cn";
import type { ComponentProps } from "react";

function AppShell({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="app-shell"
			className={cn(
				"flex h-svh flex-col overflow-hidden bg-background text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function AppShellTopBar({ className, ...props }: ComponentProps<"header">) {
	return (
		<header
			data-slot="app-shell-top-bar"
			className={cn(
				"flex h-shell-top shrink-0 items-center justify-between gap-4 bg-card px-3",
				className,
			)}
			{...props}
		/>
	);
}

function AppShellTabRow({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="app-shell-tab-row"
			className={cn(
				"flex h-tab-row shrink-0 items-center justify-between gap-4 bg-card px-4 *:data-[slot=tabs]:self-end",
				className,
			)}
			{...props}
		/>
	);
}

function AppShellContent({ className, ...props }: ComponentProps<"main">) {
	return (
		<main
			data-slot="app-shell-content"
			className={cn(
				"relative flex min-h-0 flex-1 flex-col overflow-auto bg-background",
				className,
			)}
			{...props}
		/>
	);
}

export { AppShell, AppShellContent, AppShellTabRow, AppShellTopBar };
