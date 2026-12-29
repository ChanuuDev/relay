import { Check, NotebookText, RotateCcw } from "lucide-react";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { DEFAULT_FONT_SIZE, FONT_SIZES, type FontSize } from "../../lib/font-size";
import { DEFAULT_PALETTE, TINT_ROLES, TINTS, tintLabel, type TintRole } from "../../lib/palette";
import { nativeDesktop } from "../../lib/environment";
import { useClearGlass, useViewMode } from "../../lib/view-mode";
import { useUI } from "../../lib/store";
import type { Theme } from "../../lib/theme";

const THEMES: { value: Theme; label: string }[] = [{ value: "dark", label: "다크" }, { value: "light", label: "라이트" }, { value: "system", label: "시스템" }];

/** 설정 → 모양. 차례: 테마 → 주색 → 강조색 → 색상 기본값 복원 → 글자 크기. 고르는 부분은 모바일 설정(mobile/screens/settings.tsx)도 같은 것을 쓴다. */
export function AppearanceSettings() {
  const palette = useUI((state) => state.palette), setPalette = useUI((state) => state.setPalette);
  const appGlass = useViewMode((state) => state.appGlass);
  const clearGlass = useClearGlass();
  const plain = palette.primary === DEFAULT_PALETTE.primary && palette.highlight === DEFAULT_PALETTE.highlight;
  return <section className="settings-group" id="appearance-settings">
    <h3>모양</h3>
    <ThemeField />
    {nativeDesktop() && <>
      <div className="settings-row">
        <fieldset className="theme-field glass-field"><legend>투명 효과</legend>
          {([["default", "기본"], ["system", "Windows 호환"], ["wallpaper", "Relay 배경"]] as const).map(([value, label]) =>
            <span key={value} className="theme-option">
              <input type="radio" id={`glass-${value}`} name="app-glass" checked={appGlass === value} onChange={() => useViewMode.getState().setAppGlass(value)} />
              <label htmlFor={`glass-${value}`}>{label}</label>
            </span>)}
        </fieldset>
      </div>
      <p className="settings-note">{appGlass === "wallpaper" ? "Relay 배경 그림을 흐리게 표시합니다. 창 뒤의 다른 앱은 비치지 않습니다."
        : clearGlass ? "Windows에서 아크릴 효과를 사용할 수 없어 뒤쪽 창을 흐림 없이 비춥니다."
        : appGlass === "system" ? "이 PC의 바탕화면과 뒤쪽 창을 흐리게 비춥니다. Windows 호환을 지원하지 않으면 기본 방식을 사용합니다."
        : "앱 창 뒤가 비치지 않으면 Windows 호환을 선택하세요."}</p>
    </>}
    {TINT_ROLES.map(({ role, label }) => <TintRow key={role} role={role} label={label} />)}
    <div className="settings-row tint-sample-row">
      <span>미리보기</span>
      <div className="tint-sample" aria-hidden="true">
        <span className="tint-sample-chip"><NotebookText />연결된 메모</span>
        <span className="tint-sample-bar"><i /></span>
        <span className="tint-sample-button">보내기</span>
      </div>
      <Button id="palette-reset" size="sm" variant="outline" disabled={plain} onClick={() => setPalette()}><RotateCcw />색상 기본값 복원</Button>
    </div>
    <FontSizeField />
    <p className="settings-note">시스템을 고르면 운영체제의 밝기 설정을 따릅니다. 주색은 보내기·선택·진행률에, 강조색은 연결된 자료와 보조 표식에 쓰이며 이 브라우저에 저장됩니다.</p>
  </section>;
}

export function ThemeField() {
  const theme = useUI((state) => state.theme), setTheme = useUI((state) => state.setTheme);
  return <div className="settings-row">
    <fieldset className="theme-field"><legend>테마</legend>
      {THEMES.map((item) => <span key={item.value} className="theme-option">
        <input type="radio" id={`theme-${item.value}`} name="theme" value={item.value} checked={theme === item.value} onChange={() => setTheme(item.value)} />
        <label htmlFor={`theme-${item.value}`}>{item.label}</label>
      </span>)}
    </fieldset>
  </div>;
}

export function FontSizeField() {
  const fontSize = useUI((state) => state.fontSize), setFontSize = useUI((state) => state.setFontSize);
  return <>
    <div className="settings-row">
      <label htmlFor="settings-font-size">글자 크기</label>
      <Select value={String(fontSize)} onValueChange={(value) => setFontSize(Number(value) as FontSize)}>
        <SelectTrigger id="settings-font-size" size="sm" aria-describedby="font-size-help"><SelectValue /></SelectTrigger>
        <SelectContent>
          {FONT_SIZES.map((size) => <SelectItem key={size} value={String(size)}>{size === DEFAULT_FONT_SIZE ? `${size}px (기본)` : `${size}px`}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    <p id="font-size-help" className="settings-note">글자와 버튼, 여백이 함께 바뀝니다. <kbd>Ctrl</kbd> + <kbd>+</kbd> 확대 · <kbd>Ctrl</kbd> + <kbd>−</kbd> 축소 · <kbd>Ctrl</kbd> + <kbd>0</kbd> 기본 크기({DEFAULT_FONT_SIZE}px)</p>
  </>;
}

/** 색 이름과 견본 여섯 개. 라디오 단추라 화살표 키로 고르고, 화면 낭독기는 색 이름과 선택 여부를 읽는다. */
export function TintRow({ role, label }: { role: TintRole; label: string }) {
  const value = useUI((state) => state.palette[role]);
  const setPalette = useUI((state) => state.setPalette);
  return <div className="settings-row tint-row">
    <span id={`tint-${role}-label`}>{label}</span>
    <div className="tint-field" role="radiogroup" aria-labelledby={`tint-${role}-label`}>
      <div className="tint-swatches">{TINTS.map((tint) => <label key={tint.id} className="tint-swatch" data-tint={tint.id} data-tooltip={tint.label}>
        <input type="radio" name={`tint-${role}`} value={tint.id} aria-label={tint.label} checked={value === tint.id} onChange={() => setPalette({ [role]: tint.id })} />
        <span aria-hidden="true"><Check /></span>
      </label>)}</div>
      <output className="tint-name">{tintLabel(value)}</output>
    </div>
  </div>;
}
