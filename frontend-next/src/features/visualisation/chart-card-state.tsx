import type { ReactNode } from "react";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { ChartColumn } from "@/ui/icons";

export function ChartCardState({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<Empty className="min-h-64">
			<EmptyHeader>
				<EmptyMedia>
					<ChartColumn className="size-5 text-muted-foreground" />
				</EmptyMedia>
				<EmptyTitle>{title}</EmptyTitle>
				<EmptyDescription>{children}</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}
