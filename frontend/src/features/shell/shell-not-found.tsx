import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/ui/button";
import {
	Empty,
	EmptyContent,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { CustomBrokenBulb } from "@/ui/icons";

/** `title` names what is missing, for a route that throws `notFound({ data: { title } })`. */
export function ShellNotFound({ title }: { title?: string }) {
	const { t } = useLingui();
	return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia>
					<span className="p-2 text-foreground-faint transition-colors hover:text-foreground-secondary">
						<CustomBrokenBulb />
					</span>
				</EmptyMedia>
				<EmptyTitle className="text-3xl font-semibold">
					<h1>{title ?? t`Page not found`}</h1>
				</EmptyTitle>
			</EmptyHeader>
			<EmptyContent>
				<Link
					to="/"
					className={cn(
						buttonVariants({ variant: "outline", size: "lg" }),
						"bg-card",
					)}
				>
					{t`Go to Home`}
				</Link>
			</EmptyContent>
		</Empty>
	);
}
