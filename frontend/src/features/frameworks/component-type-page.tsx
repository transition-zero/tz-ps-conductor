import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useMemo } from "react";
import { typeMaps } from "#/features/components/type-label";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "#/lib/data-grid";
import type { CurveSupport } from "#/sdk/generated/model/curveSupport";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { PortFamily } from "#/sdk/generated/model/portFamily";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import { referencesColumn, WRAPPED } from "./columns";
import { TypeLink, type TypeTokens } from "./type-link";

export async function loadComponentTypePage(
	queryClient: QueryClient,
	framework: string,
	type: string,
): Promise<void> {
	try {
		await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				getListFrameworkComponentTypesSuspenseQueryOptions(framework),
			),
		]);
	} catch (error) {
		throw notFoundFrom(error, { framework, componentType: type });
	}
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
	const tokens = useMemo<TypeTokens>(
		() => ({
			framework,
			byType: typeMaps(types.items).tokens,
		}),
		[framework, types],
	);
	const fieldColumns = useMemo(() => fieldColumnsFor(tokens), [tokens]);
	const familyColumns = useMemo(() => familyColumnsFor(tokens), [tokens]);

	return (
		<PageBody className="gap-6">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{described.component_type}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<Link
							to="/frameworks/$framework"
							params={{ framework }}
							className="text-link"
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
				<PageSection title="Port families">
					<DataGrid
						columns={familyColumns}
						rows={described.port_families}
						rowId={familyId}
						fitRows
					/>
				</PageSection>
			)}

			{described.referenced_by.length > 0 && (
				<PageSection title="Referenced by">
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
				</PageSection>
			)}
			<PageSection title="Fields" className="min-h-96 flex-1">
				<DataGrid
					columns={fieldColumns}
					rows={described.fields}
					rowId={fieldId}
					filterPlaceholder="Filter fields…"
					exportFileName={`${framework}-${described.url_token}-fields.csv`}
					empty={<p className="text-muted-foreground text-sm">No fields.</p>}
				/>
			</PageSection>
		</PageBody>
	);
}

const fieldId = (field: FieldDescription) => field.name;
const familyId = (family: PortFamily) => family.name;

function OrDash({ value }: DataGridCellProps<unknown>) {
	return value === null || value === undefined ? "—" : String(value);
}

function fieldColumnsFor(
	tokens: TypeTokens,
): DataGridColumn<FieldDescription>[] {
	return [
		{
			colId: "name",
			headerName: "Field",
			field: "name",
			wrapText: true,
			autoHeight: true,
			cellClass: cn(WRAPPED, "font-medium font-mono"),
			width: 160,
		},
		{
			colId: "display_name",
			headerName: "Display name",
			field: "display_name",
			wrapText: true,
			autoHeight: true,
			cellClass: WRAPPED,
			width: 140,
		},
		{
			colId: "description",
			headerName: "Description",
			field: "description",
			wrapText: true,
			autoHeight: true,
			cellClass: cn(WRAPPED, "text-muted-foreground"),
			sortable: false,
			flex: 2,
			minWidth: 200,
		},
		{
			colId: "value_type",
			headerName: "Value",
			field: "value_type",
			cellClass: cn(WRAPPED, "font-mono"),
			width: 90,
		},
		{
			colId: "unit",
			headerName: "Unit",
			field: "unit",
			cellRenderer: OrDash,
			cellClass: WRAPPED,
			width: 90,
		},
		{
			colId: "default",
			headerName: "Default",
			valueGetter: ({ data }) =>
				data === undefined || data.default === null
					? null
					: String(data.default),
			cellRenderer: OrDash,
			cellClass: cn(WRAPPED, "font-mono"),
			width: 90,
		},
		{
			colId: "facts",
			headerName: "Facts",
			valueGetter: ({ data }) =>
				data === undefined ? null : factLabels(data).join(", "),
			cellRenderer: FactsCell,
			autoHeight: true,
			cellClass: WRAPPED,
			sortable: false,
			flex: 1,
			minWidth: 170,
		},
		{
			...referencesColumn<FieldDescription>(tokens),
			autoHeight: true,
			cellClass: WRAPPED,
			minWidth: 170,
		},
	];
}

function familyColumnsFor(tokens: TypeTokens): DataGridColumn<PortFamily>[] {
	return [
		{
			colId: "name",
			headerName: "Family",
			field: "name",
			cellClass: "font-medium font-mono",
			width: 150,
		},
		{
			colId: "base",
			headerName: "Base",
			field: "base",
			cellClass: "font-mono",
			width: 150,
		},
		{
			colId: "pattern",
			headerName: "Member pattern",
			field: "pattern",
			wrapText: true,
			autoHeight: true,
			cellClass: cn(WRAPPED, "font-mono"),
			flex: 1,
			minWidth: 220,
		},
		{
			colId: "role",
			headerName: "Role",
			valueGetter: ({ data }) => (data?.input ? "Input" : "Output"),
			cellRenderer: ({ value }: DataGridCellProps<PortFamily>) => (
				<Badge variant="outline">{String(value)}</Badge>
			),
			width: 120,
		},
		referencesColumn<PortFamily>(tokens),
	];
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

function factLabels(field: FieldDescription): string[] {
	const series = SERIES_LABELS[field.series_support];
	return [
		field.is_output ? "Output" : "Input",
		!field.is_output && field.required !== null
			? field.required
				? "Required"
				: "Optional"
			: undefined,
		series,
		field.curve === null ? undefined : curveLabel(field.curve),
	].filter((label) => label !== undefined);
}

function FactsCell({ data }: DataGridCellProps<FieldDescription>) {
	if (data === undefined) {
		return null;
	}
	return (
		<div className="flex flex-wrap gap-1">
			{factLabels(data).map((label, index) => (
				<Badge
					key={label}
					variant={index === 0 && data.is_output ? "secondary" : "outline"}
				>
					{label}
				</Badge>
			))}
		</div>
	);
}
