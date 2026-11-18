import type { Icon } from "@phosphor-icons/react";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { cn } from "cn";
import { type ComponentType, useState } from "react";
import { InputGroupButton } from "#/ui/components/input-group";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "#/ui/components/popover";
import type { NetworkScope } from "./reference-command";

export interface FieldHelperContext extends NetworkScope {
	type: string;
	fields: readonly FieldDescription[];
	// The row's draft body in a cell, the parsed texts in the sheet.
	values: Readonly<Record<string, unknown>>;
}

export interface FieldHelperPanelProps extends FieldHelperContext {
	field: FieldDescription;
	current: unknown;
	onUse: (value: unknown) => void;
}

export interface FieldHelper {
	// The trigger is named "<label> <field's display name>".
	label: string;
	title: string;
	icon: Icon;
	offers: (field: FieldDescription, type: string) => boolean;
	Panel: ComponentType<FieldHelperPanelProps>;
}

export function helpersFor(
	helpers: readonly FieldHelper[],
	field: FieldDescription,
	type: string,
): readonly FieldHelper[] {
	return helpers.filter((helper) => helper.offers(field, type));
}

export function FieldHelperButton({
	helper,
	context,
	field,
	current,
	popupClassName,
	onUse,
}: {
	helper: FieldHelper;
	context: FieldHelperContext;
	field: FieldDescription;
	current: unknown;
	popupClassName?: string;
	onUse: (value: unknown) => void;
}) {
	const [open, setOpen] = useState(false);
	const { Panel, icon: HelperIcon } = helper;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<InputGroupButton
						size="icon-xs"
						aria-label={`${helper.label} ${field.display_name}`}
					/>
				}
			>
				<HelperIcon />
			</PopoverTrigger>
			{/* React bubbles a click in the portal up to the trigger's parents, and an
			    InputGroupAddon there would move focus to its input. */}
			<PopoverContent
				align="end"
				className={cn("w-84", popupClassName)}
				onClick={(event) => event.stopPropagation()}
			>
				<PopoverTitle>{helper.title}</PopoverTitle>
				<Panel
					{...context}
					field={field}
					current={current}
					onUse={(value) => {
						onUse(value);
						setOpen(false);
					}}
				/>
			</PopoverContent>
		</Popover>
	);
}
