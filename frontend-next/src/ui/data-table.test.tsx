import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ColDef } from "ag-grid-community";
import axe from "axe-core";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { renderWithQuery as render, screen, userEvent } from "@/test/render";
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

test.each([
	{
		name: "select",
		control: () => (
			<select aria-label="Pick">
				<option>act</option>
			</select>
		),
	},
	{
		name: "textarea",
		control: () => <textarea aria-label="Note" defaultValue="act" />,
	},
])(
	"a click on a $name in a cell does not click its row",
	async ({ name, control }) => {
		// Arrange
		const onRowClick = vi.fn();
		const withControl: ColDef<Plant>[] = [
			{ field: "name", headerName: "Name" },
			{ headerName: "Control", cellRenderer: control },
		];
		render(
			<DataTable
				aria-label="Plants"
				columns={withControl}
				rows={PLANTS.slice(0, 1)}
				onRowClick={onRowClick}
			/>,
		);
		await screen.findByText("Alqueva");

		// Act
		await userEvent.click(
			document.querySelector(`.ag-cell ${name}`) as Element,
		);

		// Assert
		expect(onRowClick).not.toHaveBeenCalled();
	},
);

test("Enter on a cell opens its row", async () => {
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
	const cell = (await screen.findByText("Tarifa")).closest(".ag-cell");

	// Act
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(onRowClick).toHaveBeenCalledExactlyOnceWith(PLANTS[2]);
});

test("Enter on a cell holding a link follows the link, not the row", async () => {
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
	const cell = (await screen.findByRole("link", { name: "Cestas" })).closest(
		".ag-cell",
	);

	// Act
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(window.location.hash).toBe("#Cestas");
	expect(onRowClick).not.toHaveBeenCalled();
});

test("the grid is named by its label", async () => {
	// Act
	render(<DataTable aria-label="Plants" columns={COLUMNS} rows={PLANTS} />);

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Plants" }),
	).toBeInTheDocument();
});

test("a new label renames the grid", async () => {
	// Arrange
	const { rerender } = render(
		<DataTable aria-label="Before" columns={COLUMNS} rows={PLANTS} />,
	);
	await screen.findByRole("grid", { name: "Before" });

	// Act
	rerender(<DataTable aria-label="After" columns={COLUMNS} rows={PLANTS} />);

	// Assert
	expect(screen.getByRole("grid", { name: "After" })).toBeInTheDocument();
});

test("Enter on a cell holding a select moves focus into it", async () => {
	// Arrange
	const onRowClick = vi.fn();
	const withSelect: ColDef<Plant>[] = [
		{
			headerName: "Pick",
			cellRenderer: () => (
				<select aria-label="Pick">
					<option>act</option>
				</select>
			),
		},
	];
	render(
		<DataTable
			aria-label="Plants"
			columns={withSelect}
			rows={PLANTS.slice(0, 1)}
			onRowClick={onRowClick}
		/>,
	);
	const select = await screen.findByRole("combobox", { name: "Pick" });

	// Act
	(select.closest(".ag-cell") as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(select).toHaveFocus();
	expect(onRowClick).not.toHaveBeenCalled();
});

test("a sortable header announces its hint in Composer's words", async () => {
	// Arrange
	render(
		<DataTable
			aria-label="Plants"
			columns={[{ field: "name", headerName: "Name", sortable: true }]}
			rows={PLANTS}
		/>,
	);
	const header = await screen.findByRole("columnheader", { name: "Name" });

	// Act
	header.focus();

	// Assert
	expect(await screen.findByText(/Press Enter to sort/)).toBeInTheDocument();
});

test("an empty table says so in Composer's words", async () => {
	// Act
	render(<DataTable aria-label="Plants" columns={COLUMNS} rows={[]} />);

	// Assert
	expect(await screen.findByText("No rows to show")).toBeInTheDocument();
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
	onTestFinished(() => style.remove());
	const token = (name: string) => {
		const probe = document.createElement("i");
		probe.style.color = `var(${name})`;
		document.body.append(probe);
		const color = getComputedStyle(probe).color;
		probe.remove();
		return color;
	};
	const lightCard = token("--card");
	document.documentElement.classList.add("dark");

	// Act
	render(<DataTable aria-label="Plants" columns={COLUMNS} rows={PLANTS} />);
	await screen.findByText("Alqueva");

	// Assert
	const header = screen.getByText("Name").closest(".ag-header-cell");
	const row = screen.getByText("Alqueva").closest(".ag-row");
	expect(header).not.toBeNull();
	expect(row).not.toBeNull();
	expect(token("--card")).not.toBe(lightCard);
	expect(getComputedStyle(header as Element).color).toBe(
		token("--muted-foreground"),
	);
	expect(getComputedStyle(row as Element).backgroundColor).toBe(
		token("--card"),
	);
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
