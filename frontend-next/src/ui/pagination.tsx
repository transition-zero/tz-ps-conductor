import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { useLingui } from "@lingui/react/macro";
import type { VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/ui/button";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	MoreHorizontalIcon,
} from "@/ui/icons";

function Pagination({ className, ...props }: React.ComponentProps<"nav">) {
	const { t } = useLingui();
	return (
		<nav
			aria-label={t`Pagination`}
			data-slot="pagination"
			className={cn("mx-auto flex w-full justify-center", className)}
			{...props}
		/>
	);
}

function PaginationContent({
	className,
	...props
}: React.ComponentProps<"ul">) {
	return (
		<ul
			data-slot="pagination-content"
			className={cn("flex items-center gap-0.5", className)}
			{...props}
		/>
	);
}

function PaginationItem({ ...props }: React.ComponentProps<"li">) {
	return <li data-slot="pagination-item" {...props} />;
}

type PaginationLinkProps = useRender.ComponentProps<"a"> & {
	isActive?: boolean;
} & Pick<VariantProps<typeof buttonVariants>, "size">;

function PaginationLink({
	className,
	isActive,
	size = "icon",
	render,
	...props
}: PaginationLinkProps) {
	const own = {
		className: cn(
			buttonVariants({ variant: isActive ? "outline" : "ghost", size }),
			"aria-disabled:pointer-events-none aria-disabled:opacity-50",
			className,
		),
		"aria-current": isActive ? ("page" as const) : undefined,
		"data-slot": "pagination-link",
		"data-active": isActive,
	};
	return useRender({
		defaultTagName: "a",
		render,
		props: mergeProps<"a">(own, props),
	});
}

function PaginationPrevious({
	className,
	...props
}: React.ComponentProps<typeof PaginationLink>) {
	const { t } = useLingui();
	return (
		<PaginationLink
			aria-label={t`Go to previous page`}
			size="default"
			className={cn("ps-1.5!", className)}
			{...props}
		>
			<ChevronLeftIcon data-icon="inline-start" className="rtl:rotate-180" />
			<span className="hidden sm:block">{t`Previous`}</span>
		</PaginationLink>
	);
}

function PaginationNext({
	className,
	...props
}: React.ComponentProps<typeof PaginationLink>) {
	const { t } = useLingui();
	return (
		<PaginationLink
			aria-label={t`Go to next page`}
			size="default"
			className={cn("pe-1.5!", className)}
			{...props}
		>
			<span className="hidden sm:block">{t`Next`}</span>
			<ChevronRightIcon data-icon="inline-end" className="rtl:rotate-180" />
		</PaginationLink>
	);
}

function PaginationEllipsis({
	className,
	...props
}: React.ComponentProps<"span">) {
	const { t } = useLingui();
	return (
		<span
			aria-hidden
			data-slot="pagination-ellipsis"
			className={cn(
				"flex size-8 items-center justify-center [&_svg:not([class*='size-'])]:size-4",
				className,
			)}
			{...props}
		>
			<MoreHorizontalIcon />
			<span className="sr-only">{t`More pages`}</span>
		</span>
	);
}

export {
	Pagination,
	PaginationContent,
	PaginationEllipsis,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
};
