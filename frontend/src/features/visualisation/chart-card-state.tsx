import type { ReactNode } from "react";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { ChartColumn } from "@/ui/icons";

export function ChartCardState({
	title,
	children,
	action,
	role,
}: {
	title?: string;
	children?: ReactNode;
	action?: ReactNode;
	role?: "alert";
}) {
	return (
		<Empty className="min-h-64" role={role}>
			<EmptyHeader>
				<EmptyMedia>
					<ChartColumn className="size-5 text-muted-foreground" />
				</EmptyMedia>
				{title && <EmptyTitle>{title}</EmptyTitle>}
				{children && <EmptyDescription>{children}</EmptyDescription>}
			</EmptyHeader>
			{action && <EmptyContent>{action}</EmptyContent>}
		</Empty>
	);
}
