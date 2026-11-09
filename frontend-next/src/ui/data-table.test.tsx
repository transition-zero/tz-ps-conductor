import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ColDef } from "ag-grid-community";
import axe from "axe-core";
import { afterEach, expect, test, vi } from "vitest";
import { render, screen, userEvent } from "@/test/render";
import { DataTable } from "./data-table";

// AG Grid injects no theme CSS where `document.fonts` is missing, as in jsdom,
// taking it for server rendering. It reads this when its module is first imported.
vi.hoisted(() => {
	Object.defineProperty(document, "fonts", { value: { forEach() {} } });
});

interface Plant {
	name: string;
	capacity: number;
}

const PLANTS: Plant[] = [
	{ name: "Alqueva", capacity: 520 },
	{ name: "Cestas", capacity: 300 },
	{ name: "Tarifa", capacity: 90 },
];

const COLUMNS: ColDef<Plant>[] = [
	{ field: "name", headerName: "Name" },
	{ field: "capacity", headerName: "Capacity" },
];

afterEach(() => {
	window.location.hash = "";
});

test("shows each row's cells and hands a clicked row to the handler", async () => {
	// Arrange
	const onRowClick = vi.fn();
	render(
		<DataTable
			aria-label="Plants"
			columns={COLUMNS}
			rows={PLANTS}
			onRowClick={onRowClick}
		/>,
	);

	// Act
	await userEvent.click(await screen.findByText("Cestas"));

	// Assert
	expect(screen.getByText("Alqueva")).toBeInTheDocument();
	expect(screen.getByText("90")).toBeInTheDocument();
	expect(screen.getByText("Capacity")).toBeInTheDocument();
	expect(onRowClick).toHaveBeenCalledExactlyOnceWith(PLANTS[1]);
});

test("a link in a cell is followed without also clicking its row", async () => {
	// Arrange
	const onRowClick = vi.fn();
	const linked: ColDef<Plant>[] = [
		{
			field: "name",
			headerName: "Name",
			cellRenderer: ({ value }: { value: string }) => (
				<a href={`#${value}`}>{value}</a>
			),
		},
	];
	render(
		<DataTable
			aria-label="Plants"
			columns={linked}
			rows={PLANTS}
			onRowClick={onRowClick}
		/>,
	);

	// Act
	await userEvent.click(await screen.findByRole("link", { name: "Tarifa" }));

	// Assert
	expect(window.location.hash).toBe("#Tarifa");
	expect(onRowClick).not.toHaveBeenCalled();
});

test("under .dark the header and rows take the dark tokens", async () => {
	// Arrange
	const style = document.createElement("style");
	style.textContent = readFileSync(
		resolve(import.meta.dirname, "../styles.css"),
		"utf8",
	);
	document.head.append(style);
	document.documentElement.classList.add("dark");
	const token = (name: string) => {
		const probe = document.createElement("i");
		probe.style.color = `var(${name})`;
		document.body.append(probe);
		const color = getComputedStyle(probe).color;
		probe.remove();
		return color;
	};

	// Act
	render(<DataTable aria-label="Plants" columns={COLUMNS} rows={PLANTS} />);
	await screen.findByText("Alqueva");

	// Assert
	const header = screen.getByText("Name").closest(".ag-header-cell");
	const row = screen.getByText("Alqueva").closest(".ag-row");
	expect(header).not.toBeNull();
	expect(row).not.toBeNull();
	expect(getComputedStyle(header as Element).color).toBe(
		token("--muted-foreground"),
	);
	expect(getComputedStyle(row as Element).backgroundColor).toBe(
		token("--card"),
	);
	style.remove();
});

test("passes an axe check", async () => {
	// Arrange
	const { container } = render(
		<DataTable aria-label="Plants" columns={COLUMNS} rows={PLANTS} />,
	);
	await screen.findByText("Alqueva");

	// Act
	const { violations } = await axe.run(container);

	// Assert
	expect(violations).toEqual([]);
});
