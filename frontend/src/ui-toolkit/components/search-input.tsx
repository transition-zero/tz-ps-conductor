import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@transitionzero/ui/components/input-group";
import { cn } from "cn";
import { SearchIcon } from "lucide-react";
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
