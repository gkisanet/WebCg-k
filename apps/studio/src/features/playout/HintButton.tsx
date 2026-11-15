import { type ComponentProps, useId } from "react";
import { Button } from "../../components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip";

/** Disabled controls retain a focusable explanation without accepting an action. */
export function HintButton({
  reason,
  hint,
  ...props
}: ComponentProps<typeof Button> & { reason?: string | null; hint?: string }) {
  const id = useId();
  const description = reason || hint;
  if (!description) return <Button {...props} />;
  if (!props.disabled)
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button {...props} aria-describedby={id} />
          </TooltipTrigger>
          <TooltipContent>{description}</TooltipContent>
          <span id={id} className="sr-only">
            {description}
          </span>
        </Tooltip>
      </TooltipProvider>
    );
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <fieldset
            className="playout-hint-button"
            tabIndex={props.disabled ? 0 : undefined}
            aria-label={
              props.disabled
                ? `${props["aria-label"] || (typeof props.children === "string" ? props.children : "조작 안내")}: ${description}`
                : undefined
            }
            aria-describedby={props.disabled ? id : undefined}
          >
            <Button {...props} title={description} aria-describedby={id} />
          </fieldset>
        </TooltipTrigger>
        <TooltipContent>{description}</TooltipContent>
        <span id={id} className="sr-only">
          {description}
        </span>
      </Tooltip>
    </TooltipProvider>
  );
}
