import type { Meta, StoryObj } from "@storybook/react-vite";
import {
	CalendarClockIcon,
	FolderIcon,
	GitCommitHorizontalIcon,
} from "@transitionzero/ui/icons";
import { expect } from "storybook/test";
import {
	DefinitionDetails,
	DefinitionItem,
	DefinitionList,
	DefinitionTerm,
} from "./definition-list";

const meta = {
	component: DefinitionList,
	tags: ["draft"],
	render: (args) => (
		<DefinitionList {...args} className="w-[358px]">
			<DefinitionItem>
				<DefinitionTerm>
					<FolderIcon />
					Project
				</DefinitionTerm>
				<DefinitionDetails>Aurelia demo</DefinitionDetails>
			</DefinitionItem>
			<DefinitionItem>
				<DefinitionTerm>
					<GitCommitHorizontalIcon />
					Version
				</DefinitionTerm>
				<DefinitionDetails>v2 · CO₂ cap 14,000 t</DefinitionDetails>
			</DefinitionItem>
			<DefinitionItem>
				<DefinitionTerm>
					<CalendarClockIcon />
					Snapshots
				</DefinitionTerm>
				<DefinitionDetails>24 hourly</DefinitionDetails>
			</DefinitionItem>
		</DefinitionList>
	),
} satisfies Meta<typeof DefinitionList>;

export default meta;

export const Default: StoryObj<typeof meta> = {
	play: async ({ canvas }) => {
		const term = canvas.getByText("Project");
		const details = canvas.getAllByRole("definition")[0] as HTMLElement;
		const row = term.parentElement as HTMLElement;

		await expect(canvas.getAllByRole("term")).toHaveLength(3);
		await expect(row.offsetHeight).toBe(34);
		await expect(getComputedStyle(term).fontSize).toBe("14px");
		await expect(term.querySelector("svg")?.getBoundingClientRect().width).toBe(
			18,
		);
		await expect(details).toHaveTextContent("Aurelia demo");
		await expect(getComputedStyle(details).textAlign).toBe("end");
		await expect(getComputedStyle(details).color).not.toBe(
			getComputedStyle(term).color,
		);
	},
};
