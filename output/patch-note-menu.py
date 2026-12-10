from pathlib import Path
p = Path("src/web/components/apps/note-editor.tsx")
b = p.read_bytes()
s = b.decode("utf-8")
old_imp = 'import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";\n'
new_imp = old_imp + 'import { focusMenuOnOpen, followPointer } from "../desktop/menu";\n'
assert s.count(old_imp) == 1
s = s.replace(old_imp, new_imp)
old = '''      <Popover.Content className="format-popover format-menu material-menu" role="menu" aria-label="표 편집" side="bottom" align="start" sideOffset={6}
        onCloseAutoFocus={(event) => { event.preventDefault(); editor?.view.focus(); }}>'''
new = '''      <Popover.Content className="format-popover format-menu material-menu" role="menu" aria-label="표 편집" side="bottom" align="start" sideOffset={6}
        onOpenAutoFocus={(event) => { event.preventDefault(); focusMenuOnOpen(event.currentTarget as HTMLElement); }}
        onPointerMove={(event) => followPointer(event.currentTarget, event.target)} onPointerLeave={(event) => followPointer(event.currentTarget, null)}
        onCloseAutoFocus={(event) => { event.preventDefault(); editor?.view.focus(); }}>'''
assert s.count(old) == 1
s = s.replace(old, new)
p.write_bytes(s.encode("utf-8"))
print("ok")
