import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@transitionzero/ui/components/input-group";
import { SearchIcon } from "@transitionzero/ui/icons";
import { cn } from "cn";
import type * as React from "react";

function SearchInput({
	className,
	size = "md",
	...props
}: Omit<React.ComponentProps<typeof InputGroupInput>, "type">) {
	return (
		<InputGroup className={cn(size === "sm" && "h-control-sm", className)}>
			<InputGroupInput type="search" size={size} {...props} />
			<InputGroupAddon>
				<SearchIcon />
			</InputGroupAddon>
		</InputGroup>
	);
}

export { SearchInput };
