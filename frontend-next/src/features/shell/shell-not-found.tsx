import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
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

// Clicking the bulb lights it for as long as its splutter in icons.css runs.
const LIT_MS = 1400;

export function ShellNotFound() {
	const { t } = useLingui();
	const [lit, setLit] = useState(false);
	useEffect(() => {
		if (!lit) return;
		const timer = setTimeout(() => setLit(false), LIT_MS);
		return () => clearTimeout(timer);
	}, [lit]);
	return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia>
					<button
						type="button"
						aria-label={t`Broken light bulb`}
						title={lit ? undefined : t`Try the switch`}
						data-lit={lit || undefined}
						onClick={() => setLit(true)}
						className="rounded-full p-2 text-foreground-faint transition-colors hover:text-foreground-secondary"
					>
						<CustomBrokenBulb />
					</button>
				</EmptyMedia>
				<EmptyTitle className="text-3xl font-semibold">
					<h1>{t`Page not found`}</h1>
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
