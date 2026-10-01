import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	getGetFrameworkSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/ui/components/table";

export async function loadFrameworkPage(
	queryClient: QueryClient,
	framework: string,
): Promise<void> {
	await Promise.all([
		queryClient.ensureQueryData(getGetFrameworkSuspenseQueryOptions(framework)),
		queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		),
	]);
}

export function FrameworkPage({ framework }: { framework: string }) {
	const { data: described } = useSuspenseQuery(
		getGetFrameworkSuspenseQueryOptions(framework),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{described.name}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex items-center gap-2">
						{described.version !== null && (
							<Badge variant="outline">{described.version}</Badge>
						)}
						<span>Component types</span>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
			</PageHeader>
			<Table aria-label="Component types">
				<TableHeader>
					<TableRow>
						<TableHead>Type</TableHead>
						<TableHead>Description</TableHead>
						<TableHead className="text-end">Fields</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{types.items.map((type) => (
						<TableRow key={type.url_token}>
							<TableCell>
								<Link
									to="/frameworks/$framework/component-types/$type"
									params={{ framework, type: type.url_token }}
									className="font-medium hover:underline"
								>
									{type.component_type}
								</Link>
							</TableCell>
							<TableCell className="whitespace-normal text-muted-foreground">
								{type.description}
							</TableCell>
							<TableCell className="text-end tabular-nums">
								{type.field_count}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
