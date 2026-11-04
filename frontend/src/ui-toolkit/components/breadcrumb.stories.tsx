import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "./breadcrumb";
import { CrumbPicker, CrumbPickerTrigger } from "./crumb-picker";

const meta = {
	component: Breadcrumb,
	tags: ["draft"],
} satisfies Meta<typeof Breadcrumb>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	render: () => (
		<Breadcrumb>
			<BreadcrumbList>
				<BreadcrumbItem>
					<BreadcrumbLink href="#project">Aurelia demo</BreadcrumbLink>
				</BreadcrumbItem>
				<BreadcrumbSeparator />
				<BreadcrumbItem>
					<BreadcrumbPage>Aurelia · 5-bus demo</BreadcrumbPage>
				</BreadcrumbItem>
			</BreadcrumbList>
		</Breadcrumb>
	),
	play: async ({ canvas }) => {
		const separator = canvas
			.getByRole("list")
			.querySelector("[data-slot=breadcrumb-separator]") as HTMLElement;

		await expect(canvas.getByRole("navigation")).toHaveAccessibleName(
			"Breadcrumb",
		);
		await expect(separator).toHaveTextContent("/");
		await expect(separator).toHaveAttribute("aria-hidden", "true");
		await expect(getComputedStyle(canvas.getByRole("list")).fontSize).toBe(
			"16px",
		);
		await expect(
			getComputedStyle(canvas.getByRole("link", { name: "Aurelia demo" }))
				.color,
		).toBe(getComputedStyle(canvas.getByText("Aurelia · 5-bus demo")).color);
	},
};

export const WithPickers: Story = {
	render: () => (
		<Breadcrumb>
			<BreadcrumbList>
				<BreadcrumbItem>
					<CrumbPicker>
						<CrumbPickerTrigger>Aurelia demo</CrumbPickerTrigger>
					</CrumbPicker>
				</BreadcrumbItem>
				<BreadcrumbSeparator />
				<BreadcrumbItem>
					<CrumbPicker>
						<CrumbPickerTrigger>Aurelia · 5-bus demo</CrumbPickerTrigger>
					</CrumbPicker>
				</BreadcrumbItem>
				<BreadcrumbSeparator />
				<BreadcrumbItem>
					<CrumbPicker>
						<CrumbPickerTrigger className="text-sm">V2</CrumbPickerTrigger>
					</CrumbPicker>
				</BreadcrumbItem>
			</BreadcrumbList>
		</Breadcrumb>
	),
	play: async ({ canvas }) => {
		const items = canvas.getAllByRole("listitem");

		await expect(items).toHaveLength(3);
		await expect(canvas.getAllByRole("button")).toHaveLength(3);
	},
};
