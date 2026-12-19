"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Tooltip as TooltipPrimitive } from "radix-ui"

function TooltipProvider({
  delayDuration = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    >
      {children}
      <DelegatedTooltip delay={delayDuration} />
    </TooltipPrimitive.Provider>
  )
}

/** 목록의 각 행과 에디터 DOM에 별도 React 트리를 만들지 않고 활성 요소 하나에만 공통 툴팁을 연결한다. */
function DelegatedTooltip({ delay }: { delay: number }) {
  const [target, setTarget] = React.useState<Element | null>(null)
  const id = React.useId()

  React.useEffect(() => {
    let active: Element | null = null
    let timer: number | undefined
    const hide = () => {
      window.clearTimeout(timer)
      if (active) setTarget(null)
      active = null
    }
    const show = (node: Element | null, wait: number) => {
      if (active === node) return
      hide()
      if (!node?.getAttribute("data-tooltip")) return
      active = node
      timer = window.setTimeout(() => {
        if (node.isConnected) setTarget(node)
      }, wait)
    }
    const find = (el: EventTarget | null) => el instanceof Element ? el.closest("[data-tooltip]") : null
    const enter = (e: PointerEvent) => {
      if (e.pointerType !== "touch" && !e.buttons) show(find(e.target), delay)
    }
    const leave = (e: PointerEvent) => {
      if (find(e.relatedTarget) !== active) hide()
    }
    const focus = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.matches(":focus-visible")) show(find(e.target), 0)
    }
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") hide() }
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    document.addEventListener("pointerover", enter, options)
    document.addEventListener("pointerout", leave, options)
    document.addEventListener("focusin", focus, options)
    document.addEventListener("focusout", hide, options)
    document.addEventListener("keydown", key, options)
    document.addEventListener("pointerdown", hide, options)
    document.addEventListener("scroll", hide, options)
    window.addEventListener("resize", hide, options)
    window.addEventListener("blur", hide, options)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [delay])

  React.useLayoutEffect(() => {
    if (!target) return
    const label = target.getAttribute("data-tooltip")
    const previous = target.getAttribute("aria-describedby")
    const description = previous ? previous + " " + id : id
    target.setAttribute("aria-describedby", description)
    const observer = new MutationObserver(() => {
      if (!target.isConnected || target.getAttribute("data-tooltip") !== label) setTarget(null)
    })
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { childList: true })
    }
    observer.observe(target, { attributes: true, attributeFilter: ["data-tooltip"] })
    return () => {
      observer.disconnect()
      if (target.getAttribute("aria-describedby") !== description) return
      if (previous) target.setAttribute("aria-describedby", previous)
      else target.removeAttribute("aria-describedby")
    }
  }, [target, id])

  if (!target) return null
  // DOM을 감싸거나 이동하면 행 선택과 에디터가 깨지므로 Radix의 위치 기준만 대상에 맞춘다.
  const { left, top, width, height } = target.getBoundingClientRect()
  return <Tooltip open onOpenChange={open => { if (!open) setTarget(null) }}>
    <TooltipTrigger asChild>
      <span aria-hidden="true" style={{ position: "fixed", pointerEvents: "none", left, top, width, height }} />
    </TooltipTrigger>
    <TooltipContent id={id} side="bottom" collisionPadding={6} className="button-tooltip pointer-events-none">
      {target.getAttribute("data-tooltip")}
    </TooltipContent>
  </Tooltip>
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/** 화살표 없는 유리 말풍선(macOS 툴팁). 반투명 유리에 회전한 화살표를 겹치면 겹친 자리가 두 겹으로 보이고 글자를 덮으므로 두지 않고,
 *  대신 트리거에서 6px 띄운다. */
function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md bg-foreground px-3 py-1.5 text-xs text-balance text-background fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

function ButtonTooltip({ children, label }: { children: React.ReactElement; label: string }) {
  return <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent side="bottom" collisionPadding={6} className="button-tooltip">{label}</TooltipContent>
  </Tooltip>
}

export { ButtonTooltip, Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
