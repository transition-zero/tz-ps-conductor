import type { Meta, StoryObj } from "@storybook/react-vite";
import { Input } from "@transitionzero/ui/components/input";
import { Toaster } from "@transitionzero/ui/components/toast";
import { createContext, useContext, useState } from "react";
import {
	expect,
	fn,
	screen,
	spyOn,
	userEvent,
	waitFor,
	within,
} from "storybook/test";
import {
	DataGrid,
	type DataGridColumn,
	type DataGridEditorProps,
	registerGridModules,
} from ".";

interface Plant {
	id: string;
	name: string;
	technology: string;
	capacity: number;
}

const PLANTS: Plant[] = [
	{ id: "p1", name: "Alqueva", technology: "hydro", capacity: 520 },
	{ id: "p2", name: "Cestas", technology: "solar", capacity: 300 },
	{ id: "p3", name: "Tarifa", technology: "wind", capacity: 90 },
	{ id: "p4", name: "Sines", technology: "gas", capacity: 1180 },
	{ id: "p5", name: "Moura", technology: "solar", capacity: 46 },
];

const COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name", filter: "text", flex: 2 },
	{ field: "technology", headerName: "Technology", flex: 1 },
	{
		field: "capacity",
		headerName: "Capacity",
		headerSubtitle: "MW",
		numeric: true,
		flex: 1,
	},
];

const plantId = (plant: Plant) => plant.id;

const SetCapacity = createContext<(id: string, capacity: number) => void>(
	() => {},
);

function CapacityEditor({ row, close, cell }: DataGridEditorProps<Plant>) {
	const setCapacity = useContext(SetCapacity);
	const [text, setText] = useState(String(row.capacity));
	return (
		<Input
			autoFocus
			aria-label="Capacity"
			value={text}
			style={{ width: cell.width, height: cell.height }}
			onChange={(event) => setText(event.target.value)}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					setCapacity(row.id, Number(text));
					close();
				}
			}}
		/>
	);
}

const EDITABLE_COLUMNS: DataGridColumn<Plant>[] = COLUMNS.map((column) =>
	column.field === "capacity"
		? { ...column, editable: true, editor: CapacityEditor }
		: column,
);

function Plants(props: Partial<Parameters<typeof DataGrid<Plant>>[0]>) {
	const [selected, setSelected] = useState<string[]>(["p2"]);
	return (
		<div className="flex h-[420px] w-[760px] flex-col">
			<DataGrid<Plant>
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				filterPlaceholder="Filter plants"
				summary={`${PLANTS.length} plants`}
				exportName="plants"
				selection={{ selected, onChange: setSelected }}
				{...props}
			/>
		</div>
	);
}

const meta = {
	title: "Engines/DataGrid",
	component: Plants,
	tags: ["draft"],
	loaders: [
		async () => {
			await registerGridModules();
			return {};
		},
	],
	decorators: [
		(Story) => (
			<Toaster>
				<Story />
			</Toaster>
		),
	],
} satisfies Meta<typeof Plants>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		await canvas.findByText("Alqueva");
		await userEvent.click(canvas.getByLabelText("Filter plants"));
		await userEvent.keyboard("ces");
		await waitFor(() => expect(canvas.queryByText("Alqueva")).toBeNull());
		await expect(canvas.getByText("Cestas")).toBeVisible();
	},
};

export const CellRangeAndCopy: Story = {
	args: { cellRange: true, onCellRangeClear: fn() },
	play: async ({ canvas, args }) => {
		const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
		await userEvent.click(await canvas.findByText("Alqueva"));
		await userEvent.keyboard(
			"{Shift>}{ArrowDown}{ArrowRight}{/Shift}{Control>}c{/Control}",
		);
		await expect(write).toHaveBeenCalledWith("Alqueva\thydro\nCestas\tsolar");
		await userEvent.keyboard("{Delete}");
		await expect(args.onCellRangeClear).toHaveBeenCalledWith({
			rowIds: ["p1", "p2"],
			colIds: ["name", "technology"],
		});
		await userEvent.pointer({
			keys: "[MouseRight]",
			target: canvas.getByText("Cestas"),
		});
		await waitFor(() =>
			expect(
				screen.getByRole("menuitem", { name: /Copy with headers/ }),
			).toBeVisible(),
		);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		write.mockRestore();
	},
};

export const PastePastTheEdge: Story = {
	args: { cellRange: true, onPaste: fn() },
	play: async ({ canvas, args }) => {
		await userEvent.click(await canvas.findByText("Moura"));
		await userEvent.paste("Faro\nBeja");
		await expect(args.onPaste).toHaveBeenCalledWith([
			{ rowId: "p5", colId: "name", text: "Faro" },
		]);
		const shown = await screen.findByRole("dialog", {
			name: "1 pasted cell past the grid's edge left out.",
		});
		await userEvent.hover(shown);
		await userEvent.click(screen.getByRole("button", { name: "Close toast" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	},
};

function EditablePlants() {
	const [rows, setRows] = useState(PLANTS);
	return (
		<SetCapacity
			value={(id, capacity) =>
				setRows((shown) =>
					shown.map((plant) =>
						plant.id === id ? { ...plant, capacity } : plant,
					),
				)
			}
		>
			<Plants columns={EDITABLE_COLUMNS} rows={rows} />
		</SetCapacity>
	);
}

export const Editing: Story = {
	render: () => <EditablePlants />,
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByText("90"));
		await userEvent.keyboard("{Enter}");
		const input = await within(document.body).findByLabelText("Capacity");
		await userEvent.clear(input);
		await userEvent.type(input, "95{Enter}");
		await expect(await canvas.findByText("95")).toBeVisible();
	},
};

export const ColumnMenu: Story = {
	play: async ({ canvas, canvasElement }) => {
		await canvas.findByText("Alqueva");
		const button = canvasElement.querySelector<HTMLElement>(
			'.ag-header-cell[col-id="name"] .ag-header-cell-filter-button',
		);
		await expect(button).not.toBeNull();
		await userEvent.click(button as HTMLElement);
		const filter = await within(document.body).findByLabelText("Filter Value");
		await userEvent.type(filter, "tar");
		await waitFor(() => expect(canvas.queryByText("Alqueva")).toBeNull());
		await expect(canvas.getByText("Tarifa")).toBeVisible();
		await userEvent.keyboard("{Escape}");
	},
};
