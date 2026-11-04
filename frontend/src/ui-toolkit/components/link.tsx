import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { ArrowRightIcon } from "@transitionzero/ui/icons";
import { cn } from "cn";

function Link({
	className,
	render,
	children,
	...props
}: useRender.ComponentProps<"a">) {
	return useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(
			{
				className: cn(
					"inline-flex h-control-sm items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-foreground-secondary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-[13px] [&_svg]:shrink-0",
					className,
				),
				children: (
					<>
						{children}
						<ArrowRightIcon aria-hidden="true" />
					</>
				),
			},
			props,
		),
		render,
		state: { slot: "link" },
	});
}

export { Link };
