import type { Meta, StoryObj } from "@storybook/react-vite";
import { EllipsisIcon, LockIcon } from "@transitionzero/ui/icons";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { Checkbox } from "./checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "./dropdown-menu";
import { IconButton } from "./icon-button";
import {
	Table,
	TableActions,
	TableBody,
	TableCell,
	TableGroupHead,
	TableHead,
	TableHeader,
	TableRow,
} from "./table";

const NETWORKS = [
	{ name: "Aurelia · 5-bus demo", buses: 5, generators: 6 },
	{ name: "GB zonal · 2019", buses: 20, generators: 0 },
	{ name: "High wind 2030", buses: 5, generators: 6 },
];

function Networks({
	selected = "GB zonal · 2019",
	onAction,
}: {
	selected?: string;
	onAction: (action: string) => void;
}) {
	return (
		<Table className="w-160">
			<TableHeader>
				<TableRow>
					<TableHead kind="check">
						<Checkbox aria-label="Select all" />
					</TableHead>
					<TableHead>Name</TableHead>
					<TableHead kind="right">Buses</TableHead>
					<TableHead kind="right">Generators</TableHead>
					<TableHead kind="check">
						<span className="sr-only">Actions</span>
					</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{NETWORKS.map((network) => (
					<TableRow
						key={network.name}
						data-state={network.name === selected ? "selected" : undefined}
					>
						<TableCell kind="check">
							<Checkbox
								aria-label={`Select ${network.name}`}
								checked={network.name === selected}
							/>
						</TableCell>
						<TableCell kind="name">{network.name}</TableCell>
						<TableCell kind="right">{network.buses}</TableCell>
						<TableCell kind="right">{network.generators}</TableCell>
						<TableActions>
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<IconButton
											size="sm"
											aria-label={`Actions for ${network.name}`}
										/>
									}
								>
									<EllipsisIcon />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem
										onClick={() => onAction(`Rename ${network.name}`)}
									>
										Rename…
									</DropdownMenuItem>
									<DropdownMenuItem
										onClick={() => onAction(`Duplicate ${network.name}`)}
									>
										Duplicate
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</TableActions>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

const meta = {
	component: Networks,
	tags: ["draft"],
	args: { onAction: fn() },
	decorators: (Story) => (
		<div className="h-96 bg-background p-6">
			<Story />
		</div>
	),
} satisfies Meta<typeof Networks>;

export default meta;

type Story = StoryObj<typeof meta>;

function rowOf(canvasElement: HTMLElement, name: string) {
	return [...canvasElement.querySelectorAll("tr")].find((row) =>
		row.textContent?.includes(name),
	) as HTMLTableRowElement;
}

function background(element: Element) {
	return getComputedStyle(element).backgroundColor;
}

export const HeaderKinds: Story = {
	play: async ({ canvas, canvasElement }) => {
		const table = canvasElement.querySelector(
			"[data-slot=table-container]",
		) as HTMLElement;
		const check = canvas
			.getByRole("checkbox", { name: "Select all" })
			.closest("th") as HTMLElement;
		const left = canvas.getByRole("columnheader", { name: "Name" });
		const right = canvas.getByRole("columnheader", { name: "Buses" });

		await expect(getComputedStyle(table).borderRadius).toBe("14px");
		await expect(left.offsetHeight).toBe(44);
		await expect(getComputedStyle(left).fontSize).toBe("13px");
		await expect(getComputedStyle(left).fontWeight).toBe("600");
		await expect(getComputedStyle(left).textAlign).toBe("start");
		await expect(getComputedStyle(left).paddingInlineStart).toBe("12px");
		await expect(getComputedStyle(right).textAlign).toBe("end");
		await expect(getComputedStyle(right).paddingInlineEnd).toBe("16px");
		await expect(check.offsetWidth).toBe(40);
		await expect(getComputedStyle(check).paddingInlineStart).toBe("16px");
	},
};

export const RowDefault: Story = {
	args: { selected: "" },
	play: async ({ canvasElement }) => {
		const row = rowOf(canvasElement, "Aurelia · 5-bus demo");
		const name = row.querySelector("[data-kind=name]") as HTMLElement;
		const number = row.querySelector("[data-kind=right]") as HTMLElement;
		const panel = canvasElement.querySelector(
			"[data-slot=table-container]",
		) as HTMLElement;

		await expect(row.offsetHeight).toBe(52);
		await expect(background(row)).toBe(background(panel));
		await expect(getComputedStyle(row).borderBottomWidth).toBe("1px");
		await expect(getComputedStyle(name).fontSize).toBe("14px");
		await expect(getComputedStyle(name).fontWeight).toBe("500");
		await expect(getComputedStyle(number).fontSize).toBe("13px");
		await expect(getComputedStyle(number).textAlign).toBe("end");
	},
};

// A script cannot set :hover, so the state is read from the rule that styles it.
function hoverBackground(element: Element) {
	const rules = (list: CSSRuleList): CSSStyleRule[] =>
		[...list].flatMap((rule) =>
			rule instanceof CSSStyleRule
				? [rule, ...rules(rule.cssRules)]
				: "cssRules" in rule
					? rules((rule as CSSGroupingRule).cssRules)
					: [],
		);
	return [...document.styleSheets]
		.flatMap((sheet) => rules(sheet.cssRules))
		.find(
			(rule) =>
				rule.selectorText.endsWith(":hover") &&
				rule.style.backgroundColor !== "" &&
				element.matches(rule.selectorText.replace(/:hover$/, "")),
		)?.style.backgroundColor;
}

export const RowHover: Story = {
	args: { selected: "" },
	play: async ({ canvasElement }) => {
		const row = rowOf(canvasElement, "High wind 2030");

		await expect(hoverBackground(row)).toBe("var(--accent)");
		await expect(row).not.toHaveAttribute("data-state");
	},
};

export const RowSelected: Story = {
	play: async ({ canvas, canvasElement }) => {
		const selected = rowOf(canvasElement, "GB zonal · 2019");
		const plain = rowOf(canvasElement, "High wind 2030");

		await expect(
			canvas.getByRole("checkbox", { name: "Select GB zonal · 2019" }),
		).toBeChecked();
		await expect(background(selected)).not.toBe(background(plain));
		await expect(background(selected)).not.toBe(
			getComputedStyle(document.body).getPropertyValue("--accent"),
		);
	},
};

export const RowActionsKeyboard: Story = {
	args: { selected: "" },
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", {
			name: "Actions for High wind 2030",
		});

		trigger.focus();
		await userEvent.keyboard("{Enter}");
		const menu = await screen.findByRole("menu");
		await waitFor(() => expect(menu).toBeVisible());

		await userEvent.keyboard("{ArrowDown}");
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: "Duplicate" })).toHaveFocus(),
		);
		await userEvent.keyboard("{Enter}");

		await expect(args.onAction).toHaveBeenCalledWith(
			"Duplicate High wind 2030",
		);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
	},
};

export const GroupedHeader: Story = {
	render: () => (
		<Table className="w-160">
			<TableHeader>
				<TableRow>
					<TableGroupHead colSpan={2}>Identity</TableGroupHead>
					<TableGroupHead colSpan={2} banded>
						Basics
					</TableGroupHead>
				</TableRow>
				<TableRow>
					<TableHead kind="check">
						<Checkbox aria-label="Select all" />
					</TableHead>
					<TableHead>
						name <LockIcon aria-label="Read only" />
					</TableHead>
					<TableHead>carrier</TableHead>
					<TableHead kind="right">x</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				<TableRow>
					<TableCell kind="check">
						<Checkbox aria-label="Select North" />
					</TableCell>
					<TableCell kind="name">North</TableCell>
					<TableCell>AC</TableCell>
					<TableCell kind="right">9.7</TableCell>
				</TableRow>
			</TableBody>
		</Table>
	),
	play: async ({ canvas }) => {
		const identity = canvas.getByRole("columnheader", { name: "Identity" });
		const basics = canvas.getByRole("columnheader", { name: "Basics" });

		await expect(identity).toHaveAttribute("colspan", "2");
		await expect(identity).toHaveAttribute("scope", "colgroup");
		await expect(getComputedStyle(identity).borderBottomWidth).toBe("0px");
		await expect(getComputedStyle(basics).borderBottomWidth).toBe("2px");
		await expect(getComputedStyle(basics).fontWeight).toBe("600");
	},
};
