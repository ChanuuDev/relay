"use client"

import * as React from "react"
import { flushSync } from "react-dom"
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

/** 이름을 툴팁으로 알려 줄 수 있는 것: 누르는 것과 그림으로만 뜻을 전하는 표시. */
const NAMED = ["button", "a", "summary", '[role="button"]', '[role="tab"]', '[role="radio"]', '[role="checkbox"]', '[role="switch"]', '[role="img"]'].map((item) => `${item}[aria-label]`).join(", ")
/** role="img" 가운데 아이콘으로 볼 크기(px). 그래프나 캔버스에는 붙이지 않는다. */
const MARK_SIZE = 48
const COUNT_ONLY = /^[\d\s+×%.,/·-]*$/

/** 이 요소에 띄울 글. data-tooltip이 먼저고, 없으면 글자 없이 아이콘만 보이는 요소의 접근성 이름을 쓴다. */
function tipOf(node: Element): string | null {
  const own = node.getAttribute("data-tooltip")
  if (own) return own
  // 펼쳐 둔 메뉴 단추에는 띄우지 않는다.
  if (!node.matches(NAMED) || (node.hasAttribute("aria-haspopup") && node.getAttribute("aria-expanded") === "true")) return null
  const text = node instanceof HTMLElement ? node.innerText.trim() : ""
  if (node.getAttribute("role") === "img") {
    const { width, height } = node.getBoundingClientRect()
    if (width > MARK_SIZE || height > MARK_SIZE) return null
  } else if (!node.querySelector("svg, img")) return null
  return COUNT_ONLY.test(text) ? node.getAttribute("aria-label") : null
}

function tipTarget(el: EventTarget | null): Element | null {
  for (let node = el instanceof Element ? el : null; node; node = node.parentElement) {
    // 제 말풍선을 따로 띄우는 것(Radix 툴팁, 독바의 라벨, 들여온 비교 화면의 도구)에는 겹쳐 띄우지 않는다.
    if (node.matches("[data-own-tooltip], .idd-btn")) return null
    if (tipOf(node)) return node
  }
  return null
}

/** 목록의 각 행과 에디터 DOM에 별도 React 트리를 만들지 않고 활성 요소 하나에만 공통 툴팁을 연결한다. */
function DelegatedTooltip({ delay }: { delay: number }) {
  const [target, setTarget] = React.useState<Element | null>(null)
  const id = React.useId()

  React.useEffect(() => {
    let active: Element | null = null
    let timer: number | undefined
    // 창을 열 때 첫 단추로 저절로 옮겨 간 초점에는 띄우지 않는다. 그 툴팁이 Esc를 먼저 받아 창이 한 번에 닫히지 않는다.
    let moved = false
    const hide = () => {
      window.clearTimeout(timer)
      if (active) setTarget(null)
      active = null
    }
    const show = (node: Element | null, wait: number) => {
      if (active === node) return
      hide()
      if (!node) return
      active = node
      timer = window.setTimeout(() => {
        if (node.isConnected) setTarget(node)
      }, wait)
    }
    const enter = (e: PointerEvent) => {
      if (e.pointerType !== "touch" && !e.buttons) show(tipTarget(e.target), delay)
    }
    const leave = (e: PointerEvent) => {
      if (active && tipTarget(e.relatedTarget) !== active) hide()
    }
    const focus = (e: FocusEvent) => {
      if (!(e.target instanceof Element) || !e.target.matches(":focus-visible")) return
      const node = tipTarget(e.target)
      if (moved || node?.hasAttribute("data-tooltip")) show(node, 0)
    }
    const key = (e: KeyboardEvent) => {
      moved = e.key === "Tab" || e.key.startsWith("Arrow")
      // 툴팁이 Esc를 가져가면 창을 닫는 데 두 번 눌러야 한다. 창보다 먼저 듣고 그 자리에서 걷어 낸다.
      if (e.key === "Escape" && active) flushSync(hide)
    }
    const press = () => { moved = false; hide() }
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    document.addEventListener("pointerover", enter, options)
    document.addEventListener("pointerout", leave, options)
    document.addEventListener("focusin", focus, options)
    document.addEventListener("focusout", hide, options)
    window.addEventListener("keydown", key, options)
    document.addEventListener("pointerdown", press, options)
    document.addEventListener("scroll", hide, options)
    window.addEventListener("resize", hide, options)
    window.addEventListener("blur", hide, options)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [delay])

  React.useLayoutEffect(() => {
    if (!target) return
    const label = tipOf(target)
    // 접근성 이름과 같은 글이면 화면 낭독기가 두 번 읽지 않게 설명으로 잇지 않는다.
    const named = label === target.getAttribute("aria-label")
    const previous = target.getAttribute("aria-describedby")
    const description = previous ? previous + " " + id : id
    if (!named) target.setAttribute("aria-describedby", description)
    const observer = new MutationObserver(() => {
      if (!target.isConnected || tipOf(target) !== label) setTarget(null)
    })
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { childList: true })
    }
    observer.observe(target, { attributes: true, attributeFilter: ["data-tooltip", "aria-label", "aria-expanded"] })
    return () => {
      observer.disconnect()
      if (named || target.getAttribute("aria-describedby") !== description) return
      if (previous) target.setAttribute("aria-describedby", previous)
      else target.removeAttribute("aria-describedby")
    }
  }, [target, id])

  const label = target && tipOf(target)
  if (!target || !label) return null
  // DOM을 감싸거나 이동하면 행 선택과 에디터가 깨지므로 Radix의 위치 기준만 대상에 맞춘다.
  const { left, top, width, height } = target.getBoundingClientRect()
  return <Tooltip open onOpenChange={open => { if (!open) setTarget(null) }}>
    <TooltipTrigger asChild>
      <span aria-hidden="true" style={{ position: "fixed", pointerEvents: "none", left, top, width, height }} />
    </TooltipTrigger>
    <TooltipContent id={id} side="bottom" collisionPadding={6} className="button-tooltip pointer-events-none">
      {label}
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
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" data-own-tooltip="" {...props} />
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
