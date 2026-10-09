import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useId, useMemo } from "react";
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
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import {
	FieldReferenceText,
	referenceText,
	TypeLink,
	type TypeTokens,
} from "./type-link";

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
	const familiesHeading = useId();
	const fieldsHeading = useId();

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
				<section
					aria-labelledby={familiesHeading}
					className="flex flex-col gap-2"
				>
					<h2 id={familiesHeading} className="font-medium">
						Port families
					</h2>
					<DataGrid
						columns={familyColumns}
						rows={described.port_families}
						rowId={familyId}
						fitRows
					/>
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
			<section
				aria-labelledby={fieldsHeading}
				className="flex min-h-96 flex-1 flex-col gap-2"
			>
				<h2 id={fieldsHeading} className="font-medium">
					Fields
				</h2>
				<DataGrid
					columns={fieldColumns}
					rows={described.fields}
					rowId={fieldId}
					filterPlaceholder="Filter fields…"
					exportFileName={`${framework}-${described.url_token}-fields.csv`}
					empty={<p className="text-muted-foreground text-sm">No fields.</p>}
				/>
			</section>
		</div>
	);
}

// ag-grid sets each cell's line height to the row height; a wrapped line needs its
// own, and every cell takes the same padding so the row's first lines align.
const WRAPPED = "py-2 leading-5!";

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
			colId: "references",
			headerName: "References",
			valueGetter: ({ data }) =>
				data?.references == null ? null : referenceText(data.references),
			cellRenderer: ({ data }: DataGridCellProps<FieldDescription>) =>
				data?.references == null ? (
					"—"
				) : (
					<FieldReferenceText reference={data.references} tokens={tokens} />
				),
			autoHeight: true,
			cellClass: WRAPPED,
			sortable: false,
			flex: 1,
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
			colId: "role",
			headerName: "Role",
			valueGetter: ({ data }) => (data?.input ? "Input" : "Output"),
			cellRenderer: ({ value }: DataGridCellProps<PortFamily>) => (
				<Badge variant="outline">{String(value)}</Badge>
			),
			width: 120,
		},
		{
			colId: "references",
			headerName: "References",
			valueGetter: ({ data }) =>
				data?.references == null ? null : referenceText(data.references),
			cellRenderer: ({ data }: DataGridCellProps<PortFamily>) =>
				data?.references == null ? (
					"—"
				) : (
					<FieldReferenceText reference={data.references} tokens={tokens} />
				),
			sortable: false,
			flex: 1,
		},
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
