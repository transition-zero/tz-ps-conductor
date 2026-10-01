import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { CurveSupport } from "#/sdk/generated/model/curveSupport";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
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
import { FieldReferenceText, TypeLink, type TypeTokens } from "./type-link";

export async function loadComponentTypePage(
	queryClient: QueryClient,
	framework: string,
	type: string,
): Promise<void> {
	await Promise.all([
		queryClient.ensureQueryData(
			getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
		),
		queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		),
	]);
}

export function ComponentTypePage({
	framework,
	type,
}: {
	framework: string;
	type: string;
}) {
	const { data: described } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const tokens: TypeTokens = {
		framework,
		byType: new Map(
			types.items.map((item) => [item.component_type, item.url_token]),
		),
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{described.component_type}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<Link
							to="/frameworks/$framework"
							params={{ framework }}
							className="text-primary hover:underline dark:text-foreground"
						>
							{framework}
						</Link>
						<Badge variant="outline" className="font-mono">
							{described.url_token}
						</Badge>
						<span>{described.description}</span>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
			</PageHeader>

			{described.port_families.length > 0 && (
				<section className="flex flex-col gap-2">
					<h2 className="font-medium">Port families</h2>
					<Table aria-label="Port families">
						<TableHeader>
							<TableRow>
								<TableHead>Family</TableHead>
								<TableHead>Base</TableHead>
								<TableHead>Role</TableHead>
								<TableHead>References</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{described.port_families.map((family) => (
								<TableRow key={family.name}>
									<TableCell className="font-medium font-mono">
										{family.name}
									</TableCell>
									<TableCell className="font-mono">{family.base}</TableCell>
									<TableCell>
										<Badge variant="outline">
											{family.input ? "Input" : "Output"}
										</Badge>
									</TableCell>
									<TableCell>
										{family.references === null ? (
											"—"
										) : (
											<FieldReferenceText
												reference={family.references}
												tokens={tokens}
											/>
										)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</section>
			)}

			{described.referenced_by.length > 0 && (
				<section className="flex flex-col gap-2">
					<h2 className="font-medium">Referenced by</h2>
					<ul
						aria-label="Referenced by"
						className="flex flex-wrap gap-x-4 gap-y-1 text-sm"
					>
						{described.referenced_by.map((incoming) => (
							<li
								key={`${incoming.component_type}.${incoming.field}`}
								className="font-mono"
							>
								<TypeLink
									componentType={incoming.component_type}
									tokens={tokens}
								>
									{incoming.component_type}.{incoming.field}
								</TypeLink>
							</li>
						))}
					</ul>
				</section>
			)}
			<section className="flex flex-col gap-2">
				<h2 className="font-medium">Fields</h2>
				<Table aria-label="Fields">
					<TableHeader>
						<TableRow>
							<TableHead>Field</TableHead>
							<TableHead>Description</TableHead>
							<TableHead>Value</TableHead>
							<TableHead>Unit</TableHead>
							<TableHead>Default</TableHead>
							<TableHead>Facts</TableHead>
							<TableHead>References</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{described.fields.map((field) => (
							<TableRow key={field.name} className="align-top">
								<TableCell className="align-top">
									<div className="font-medium font-mono">{field.name}</div>
									<div className="text-muted-foreground text-xs">
										{field.display_name}
									</div>
								</TableCell>
								<TableCell className="min-w-64 whitespace-normal align-top text-muted-foreground">
									{field.description}
								</TableCell>
								<TableCell className="align-top font-mono">
									{field.value_type}
								</TableCell>
								<TableCell className="align-top">{field.unit ?? "—"}</TableCell>
								<TableCell className="align-top font-mono">
									{field.default === null ? "—" : String(field.default)}
								</TableCell>
								<TableCell className="align-top">
									<FieldFacts field={field} />
								</TableCell>
								<TableCell className="align-top">
									{field.references === null ? (
										"—"
									) : (
										<FieldReferenceText
											reference={field.references}
											tokens={tokens}
										/>
									)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</section>
		</div>
	);
}

function curveLabel({ x, scaled_by, one_sign }: CurveSupport): string {
	const axis = scaled_by === null ? x : `${x} × ${scaled_by}`;
	return `Curve over ${axis}${one_sign ? ", one sign" : ""}`;
}

const SERIES_LABELS = {
	none: undefined,
	optional: "Series optional",
	required: "Series required",
} as const;

function FieldFacts({ field }: { field: FieldDescription }) {
	const series = SERIES_LABELS[field.series_support];

	return (
		<div className="flex flex-wrap gap-1">
			<Badge variant={field.is_output ? "secondary" : "outline"}>
				{field.is_output ? "Output" : "Input"}
			</Badge>
			{!field.is_output && field.required !== null && (
				<Badge variant="outline">
					{field.required ? "Required" : "Optional"}
				</Badge>
			)}
			{series !== undefined && <Badge variant="outline">{series}</Badge>}
			{field.curve !== null && (
				<Badge variant="outline">{curveLabel(field.curve)}</Badge>
			)}
		</div>
	);
}
