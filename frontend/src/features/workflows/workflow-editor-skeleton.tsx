import { Skeleton } from "@/ui/skeleton";

export function WorkflowEditorSkeleton() {
	return (
		<div className="flex flex-1 flex-col">
			<div className="flex h-11.5 items-center justify-between border-b border-border/55 bg-card px-3">
				<Skeleton className="h-4 w-28" />
				<Skeleton className="h-8 w-52" />
			</div>
			<div className="flex flex-1 flex-col gap-4 bg-background p-6">
				<Skeleton className="h-14 w-1/3 rounded-full" />
				<Skeleton className="h-14 w-1/3 rounded-full" />
				<Skeleton className="h-14 w-1/3 rounded-full" />
			</div>
		</div>
	);
}
