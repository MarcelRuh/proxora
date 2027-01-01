"use client";

import { useId, type ReactNode } from "react";
import { Check } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { useUiTheme } from "@/components/theme/ui-theme-provider";
import styles from "@/components/theme/theme-picker.module.css";
import type { MessageKey } from "@/lib/i18n/messages";
import { UI_THEMES, type UiTheme } from "@/lib/ui-theme";
import { cn } from "@/lib/utils";

export const THEME_COPY: Record<UiTheme, { name: MessageKey; body: MessageKey }> = {
  standard: { name: "appearance.standard", body: "appearance.standardBody" },
  operator: { name: "appearance.operator", body: "appearance.operatorBody" },
  atelier: { name: "appearance.atelier", body: "appearance.atelierBody" },
  brutal: { name: "appearance.brutal", body: "appearance.brutalBody" },
  harbor: { name: "appearance.harbor", body: "appearance.harborBody" },
  atlas: { name: "appearance.atlas", body: "appearance.atlasBody" },
};

/** Sidebar, gradient headline and two host panels. */
function StandardMiniature() {
  const gradient = useId();
  const fill = `url(#${gradient})`;
  return (
    <>
      <defs>
        <linearGradient id={gradient}>
          <stop offset="0" className={styles.gradientStart} />
          <stop offset="1" className={styles.gradientEnd} />
        </linearGradient>
      </defs>
      <rect width="42" height="100" className={styles.rail} />
      <circle cx="13" cy="14" r="5" fill={fill} />
      <rect y="27" width="42" height="13" className={styles.accentTint} />
      <rect y="27" width="3" height="13" className={styles.accent} />
      <rect x="9" y="31" width="24" height="5" className={styles.ink} />
      <rect x="9" y="47" width="20" height="5" className={styles.quiet} />
      <rect x="9" y="62" width="26" height="5" className={styles.quiet} />
      <rect x="52" y="11" width="28" height="5" className={styles.info} />
      <rect x="52" y="22" width="70" height="11" rx="1" fill={fill} />
      {[52, 105].map((x) => (
        <g key={x}>
          <rect x={x} y="44" width="46" height="44" rx="2" className={styles.surface} />
          <rect x={x + 7} y="52" width="16" height="6" rx="3" className={styles.accent} />
          <rect x={x + 7} y="64" width="28" height="4" className={styles.quiet} />
          <rect x={x + 7} y="75" width="32" height="6" className={styles.track} />
          <rect x={x + 7} y="75" width={x === 52 ? 21 : 12} height="6" fill={fill} />
        </g>
      ))}
    </>
  );
}

/** Each drawing condenses the theme's real layout; colours come from its own variables. */
const MINIATURES: Record<UiTheme, ReactNode> = {
  standard: <StandardMiniature />,

  // Prompt line above dense server rows with segmented load bars.
  operator: (
    <>
      <text x="7" y="17" className={cn(styles.mono, styles.accent)}>
        &gt;_
      </text>
      <rect x="112" y="7" width="40" height="9" className={styles.accentTint} />
      <rect y="23" width="160" height="1.5" className={styles.accent} />
      {[6, 3, 7, 2, 5].map((load, row) => (
        <g key={row}>
          <rect x="7" y={31 + row * 13} width="8" height="8" className={styles.accent} />
          <rect x="21" y={32 + row * 13} width={[38, 30, 42, 34, 26][row]} height="6" className={styles.ink} />
          {Array.from({ length: 8 }, (_, segment) => (
            <rect
              key={segment}
              x={74 + segment * 10}
              y={31 + row * 13}
              width="7.5"
              height="8"
              className={segment < load ? styles.accent : styles.track}
            />
          ))}
        </g>
      ))}
    </>
  ),

  // Column of serif key figures beside the host report sheet.
  atelier: (
    <>
      {["12", "48", "3"].map((figure, row) => (
        <g key={figure}>
          <text x="10" y={26 + row * 30} className={cn(styles.serif, row === 0 ? styles.accent : styles.ink)}>
            {figure}
          </text>
          <rect x="10" y={31 + row * 30} width="28" height="2.5" className={styles.quiet} />
        </g>
      ))}
      <rect x="52" y="8" width="100" height="84" rx="5" className={styles.surface} />
      <rect x="62" y="18" width="46" height="8" rx="1" className={styles.ink} />
      <rect x="62" y="32" width="80" height="2" className={styles.accent} />
      {[42, 58, 74].map((y, row) => (
        <g key={y}>
          <rect x="62" y={y} width={[36, 28, 40][row]} height="5" rx="1" className={styles.ink} />
          <rect x="62" y={y + 7} width={[52, 46, 34][row]} height="3" rx="1" className={styles.quiet} />
          <rect x="128" y={y + 1} width="14" height="7" rx="3.5" className={styles.second} />
        </g>
      ))}
    </>
  ),

  // Poster tiles with offset shadows and no rounding.
  brutal: (
    <>
      <rect x="13" y="13" width="82" height="48" className={styles.ink} />
      <rect x="8" y="8" width="82" height="48" className={styles.accent} />
      <text x="14" y="47" className={cn(styles.poster, styles.onAccent)}>
        24
      </text>
      <rect x="107" y="13" width="46" height="48" className={styles.accent} />
      <rect x="103" y="9" width="44" height="46" className={styles.outlined} />
      <rect x="110" y="17" width="30" height="9" className={styles.ink} />
      <rect x="110" y="32" width="18" height="15" className={styles.second} />
      <rect x="13" y="73" width="140" height="22" className={styles.accent} />
      <rect x="9" y="69" width="138" height="20" className={styles.outlined} />
      <rect x="16" y="75" width="80" height="8" className={styles.ink} />
    </>
  ),

  // Detached navigation pill next to a panel with round gauges.
  harbor: (
    <>
      <rect x="8" y="9" width="32" height="82" rx="14" className={styles.surface} />
      <circle cx="24" cy="24" r="6" className={styles.accent} />
      <rect x="13" y="38" width="22" height="11" rx="5.5" className={styles.accentTint} />
      <rect x="17" y="41.5" width="14" height="4" rx="2" className={styles.accent} />
      <rect x="17" y="57" width="14" height="4" rx="2" className={styles.quiet} />
      <rect x="17" y="70" width="14" height="4" rx="2" className={styles.quiet} />
      <rect x="48" y="9" width="104" height="82" rx="14" className={styles.surface} />
      {[
        { x: 75, load: 72, tone: styles.gauge },
        { x: 125, load: 38, tone: styles.gaugeSecond },
      ].map(({ x, load, tone }) => (
        <g key={x}>
          <circle cx={x} cy="43" r="16" className={styles.gaugeTrack} />
          <circle
            cx={x}
            cy="43"
            r="16"
            pathLength="100"
            strokeDasharray={`${load} 100`}
            transform={`rotate(-90 ${x} 43)`}
            className={tone}
          />
          <rect x={x - 14} y="72" width="28" height="6" rx="3" className={styles.quiet} />
        </g>
      ))}
    </>
  ),

  // Blue navigation bar across the top, hosts in a grid below.
  atlas: (
    <>
      <rect width="160" height="21" className={styles.accent} />
      <rect x="8" y="6" width="9" height="9" rx="2" className={styles.onAccent} />
      <rect x="26" y="8" width="24" height="5" rx="1" className={styles.onAccent} />
      <rect x="26" y="17.5" width="24" height="3.5" className={styles.onAccent} />
      <rect x="58" y="8" width="20" height="5" rx="1" className={styles.onAccentQuiet} />
      <rect x="86" y="8" width="26" height="5" rx="1" className={styles.onAccentQuiet} />
      {[24, 13, 29, 18, 26, 9].map((load, host) => {
        const x = 8 + (host % 3) * 50;
        const y = 29 + Math.floor(host / 3) * 34;
        return (
          <g key={host}>
            <rect x={x} y={y} width="44" height="29" rx="3" className={styles.surface} />
            <rect x={x + 6} y={y + 7} width="20" height="5" rx="1" className={styles.ink} />
            <circle cx={x + 35.5} cy={y + 9.5} r="3" className={styles.success} />
            <rect x={x + 6} y={y + 18} width="32" height="5" rx="1" className={styles.track} />
            <rect x={x + 6} y={y + 18} width={load} height="5" rx="1" className={styles.accent} />
          </g>
        );
      })}
    </>
  ),
};

/** `data-ui` scopes the theme's variables to the drawing, so it never follows the active theme. */
export function ThemePreview({ theme }: { theme: UiTheme }) {
  return (
    <span className={styles.preview} data-ui={theme} aria-hidden="true">
      <svg viewBox="0 0 160 100" focusable="false">
        {MINIATURES[theme]}
      </svg>
    </span>
  );
}

export function UiThemePicker({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const { uiTheme, setUiTheme } = useUiTheme();
  const id = useId();

  return (
    <div className={compact ? undefined : styles.container}>
      <div role="group" aria-label={t("appearance.title")} className={compact ? styles.compactGrid : styles.grid}>
        {UI_THEMES.map((theme) => {
          const active = uiTheme === theme;
          const nameId = `${id}-${theme}-name`;
          const bodyId = `${id}-${theme}-body`;
          return (
            <button
              key={theme}
              type="button"
              data-theme-choice={theme}
              aria-pressed={active}
              aria-labelledby={nameId}
              aria-describedby={compact ? undefined : bodyId}
              onClick={() => setUiTheme(theme)}
              className={cn(styles.option, compact && styles.compactOption)}
            >
              <ThemePreview theme={theme} />
              <span className={styles.copy}>
                <span id={nameId} className={styles.name}>{t(THEME_COPY[theme].name)}</span>
                {compact ? null : (
                  <span id={bodyId} className={styles.body}>{t(THEME_COPY[theme].body)}</span>
                )}
              </span>
              {active ? (
                <span className={styles.check} data-theme-check="" aria-hidden="true">
                  <Check strokeWidth={3} />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
