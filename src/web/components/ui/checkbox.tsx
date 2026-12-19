import type { ComponentProps } from "react";
import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

export function Checkbox({ mixed, className, ...props }: ComponentProps<"input"> & { mixed?: boolean }) {
  const Icon = mixed ? Minus : Check;
  return (
    <span className="relative inline-flex shrink-0">
      <input
        {...props}
        type="checkbox"
        data-slot="checkbox"
        ref={(node) => {
          if (node) node.indeterminate = !!mixed;
        }}
        className={cn(
          "peer size-4 cursor-pointer appearance-none rounded-sm border border-input bg-background checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
          className
        )}
      />
      <Icon
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 hidden size-4 text-primary-foreground peer-checked:block peer-indeterminate:block"
      />
    </span>
  );
}
