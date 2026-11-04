import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { StatGroup, StatTile } from "./stat-tile";

const meta = {
	component: StatTile,
	tags: ["draft"],
	args: {
		label: "CO₂",
		value: "4,676",
		unit: "t",
		note: "33% of 14,000 t cap",
	},
	render: (args) => (
		<StatGroup>
			<StatTile {...args} />
		</StatGroup>
	),
} satisfies Meta<typeof StatTile>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const term = canvas.getByRole("term");

		await expect(term).toHaveTextContent("CO₂");
		await expect(canvas.getByRole("definition")).toHaveTextContent(
			"4,676t33% of 14,000 t cap",
		);
		await expect(getComputedStyle(canvas.getByText("4,676")).fontSize).toBe(
			"24px",
		);
	},
};

export const Group: Story = {
	render: () => (
		<StatGroup>
			<StatTile label="Objective" value="3.845 × 10⁶" />
			<StatTile label="CO₂" value="4,676" unit="t" note="33% of 14,000 t cap" />
			<StatTile label="Renewable share" value="88" unit="%" />
			<StatTile
				label="Curtailment"
				value="0"
				unit="MWh"
				note="0.0% of available"
			/>
			<StatTile label="Peak line loading" value="99" unit="%" />
		</StatGroup>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getAllByRole("term")).toHaveLength(5);
	},
};
