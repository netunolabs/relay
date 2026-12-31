import {
  IconDeviceDesktop,
  IconMoon,
  IconSun,
  type TablerIcon,
} from "@tabler/icons-react"
import * as React from "react"

import { IconAction } from "@/components/ui/ai-chat/icon-action"

const THEMES = ["system", "light", "dark"] as const
type Theme = (typeof THEMES)[number]

const LOOK: Record<Theme, { name: string; icon: TablerIcon }> = {
  system: { name: "System theme", icon: IconDeviceDesktop },
  light: { name: "Light theme", icon: IconSun },
  dark: { name: "Dark theme", icon: IconMoon },
}

const KEY = "realtime-inspect:theme"

function savedTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY)
    return THEMES.find((theme) => theme === saved) ?? "system"
  } catch {
    return "system"
  }
}

/** Before the first paint, so that the screen does not flash in the other color. */
export function applySavedTheme() {
  document.documentElement.dataset.theme = savedTheme()
}

export function ThemeAction() {
  const [theme, setTheme] = React.useState(savedTheme)
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] ?? "system"
  const pick = () => {
    setTheme(next)
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem(KEY, next)
    } catch {}
  }
  const { name, icon } = LOOK[theme]
  return (
    <IconAction
      label={`${name}. Switch to: ${LOOK[next].name.toLowerCase()}`}
      tooltip={name}
      icon={icon}
      side="bottom"
      align="end"
      closeOnPress={false}
      onClick={pick}
    />
  )
}
