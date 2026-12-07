import { useLingui } from "@lingui/react/macro";
import type { ComponentProps, CSSProperties, ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { Separator } from "@/ui/separator";

export function SelectionBar({
	count,
	onClear,
	className,
	style,
	ref,
	children,
}: {
	count: number;
	onClear: () => void;
	className?: string;
	style?: CSSProperties;
	ref?: Ref<HTMLDivElement>;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	if (count === 0) return null;
	const selected = i18n.number(count);
	return (
		<div
			ref={ref}
			role="toolbar"
			data-slot="selection-bar"
			style={{ maxWidth: "calc(100vw - 2rem)", ...style }}
			aria-label={t`Selected`}
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				onClear();
			}}
			className={cn(
				"dark fixed inset-x-0 bottom-8 z-30 mx-auto flex w-max animate-in items-center gap-1 rounded-xl bg-popover p-1 ps-2 text-foreground shadow-float ring-1 ring-border-strong fade-in slide-in-from-bottom-2 motion-reduce:animate-none",
				className,
			)}
		>
			<span className="me-1 flex h-9 shrink-0 items-center whitespace-nowrap rounded-lg bg-secondary px-3 text-sm font-medium tabular-nums">
				{t`${selected} selected`}
			</span>
			<ScrollArea orientation="horizontal" className="-m-1 min-w-0">
				<div className="flex items-center gap-1 p-1">{children}</div>
			</ScrollArea>
			<Separator orientation="vertical" className="mx-1 h-5 shrink-0" />
			<Button
				variant="ghost"
				size="icon-lg"
				className="shrink-0 rounded-lg"
				aria-label={t`Clear selection`}
				title={t`Clear selection`}
				onClick={onClear}
			>
				<XIcon />
			</Button>
		</div>
	);
}

export function SelectionBarAction({
	variant = "default",
	className,
	...props
}: Omit<ComponentProps<typeof Button>, "variant" | "size"> & {
	variant?: "default" | "destructive";
}) {
	return (
		<Button
			variant="ghost"
			size="lg"
			className={cn(
				"rounded-lg",
				variant === "destructive" && "text-destructive hover:text-destructive",
				className,
			)}
			{...props}
		/>
	);
}
