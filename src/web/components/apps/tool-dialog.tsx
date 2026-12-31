import type { ReactNode } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { useMobileApp } from "../../mobile/slots";
import { Button } from "../ui/button";
import { sizable } from "../desktop/panel-size";

export function Overlay({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const mobile = useMobileApp();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay planner-overlay" />
        <Dialog.Content {...sizable(`tool-${title}`)} className="planner-dialog material-menu inventory iv-modal" aria-describedby={undefined}>
          <header className={mobile ? "m-panel-head" : "planner-dialog-head"}>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild>
              <Button className={mobile ? "m-close" : undefined} variant="ghost" size="icon-sm" aria-label="닫기">
                <X />
              </Button>
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
