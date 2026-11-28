import { createPortal } from "react-dom";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Download,
  LoaderCircle,
  Info,
  Palette,
  RefreshCw,
  Settings,
} from "lucide-react";
import { t } from "./i18n";
import { themes, themeLabel, type AppliedTheme, type Theme } from "./Themes";
import type { Updates } from "./useUpdates";

export function SettingsMenu({
  updates,
  openAbout,
  active,
  openSettings,
  theme,
  appliedTheme,
  onThemeChange,
}: {
  updates: Updates;
  openAbout: () => void;
  active: boolean;
  openSettings: () => void;
  theme: Theme;
  appliedTheme: AppliedTheme;
  onThemeChange: (theme: Theme) => void;
}) {
  const [open, setOpen] = useState(false);
  const [themesOpen, setThemesOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, bottom: 0 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const themeTrigger = useRef<HTMLButtonElement>(null);
  const themeMenu = useRef<HTMLDivElement>(null);
  const focusTheme = useRef(false);
  const { state } = updates;
  const available =
    state.phase === "available" || state.phase === "install-failed";
  const busy = updates.checking || state.phase === "installing";
  const close = () => {
    setOpen(false);
    setThemesOpen(false);
    trigger.current?.focus();
  };
  const openThemes = () => {
    // Hover may already have mounted the submenu; focus it immediately then.
    focusTheme.current = !themeMenu.current;
    setThemesOpen(true);
    themeMenu.current
      ?.querySelector<HTMLButtonElement>(
        '[role="menuitemradio"][aria-checked="true"]',
      )
      ?.focus();
  };
  useEffect(() => {
    if (themesOpen && focusTheme.current) {
      themeMenu.current
        ?.querySelector<HTMLButtonElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        )
        ?.focus();
      focusTheme.current = false;
    }
  }, [themesOpen]);
  useLayoutEffect(() => {
    if (!open) {
      setThemesOpen(false);
      return;
    }
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (rect)
        setPosition({
          left: Math.max(8, Math.min(rect.right + 4, window.innerWidth - 348)),
          bottom: Math.max(8, window.innerHeight - rect.bottom),
        });
    };
    place();
    window.addEventListener("resize", place);
    popup.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
      ?.focus();
    const outside = (event: PointerEvent) => {
      if (
        !root.current?.contains(event.target as Node) &&
        !popup.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", place);
    };
  }, [open]);
  return (
    <div
      className="settings-menu"
      ref={root}
      onMouseDown={(event) => {
        if (event.button !== 0) return;
        const button = (event.target as Element).closest("button");
        if (!button || button.disabled) return;
        // WebKit clears button focus on mouse down, causing onBlur to unmount
        // the menu before click. Keep focus on the pressed button on every OS.
        // React also bubbles events here from the portalled popup.
        event.preventDefault();
        button.focus();
      }}
      onBlur={(event) => {
        if (
          !event.currentTarget.contains(event.relatedTarget as Node | null) &&
          !popup.current?.contains(event.relatedTarget as Node | null)
        )
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (!open) return;
        const inThemes = themeMenu.current?.contains(document.activeElement);
        if (
          (event.key === "Escape" && themesOpen) ||
          (event.key === "ArrowLeft" && inThemes)
        ) {
          event.preventDefault();
          event.stopPropagation();
          setThemesOpen(false);
          themeTrigger.current?.focus();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (
          event.key === "ArrowRight" &&
          document.activeElement === themeTrigger.current
        ) {
          event.preventDefault();
          event.stopPropagation();
          openThemes();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        event.stopPropagation();
        const menu =
          document.activeElement?.closest('[role="menu"]') ?? popup.current;
        const items = [
          ...(menu?.querySelectorAll<HTMLButtonElement>(
            ":scope > button:not(:disabled), :scope > .theme-menu-group > button",
          ) ?? []),
        ];
        const index = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length;
        if (!inThemes && items[next] !== themeTrigger.current)
          setThemesOpen(false);
        items[next]?.focus();
      }}
    >
      <button
        ref={trigger}
        title={t("navigation.k_settings")}
        className={active ? "active settings-trigger" : "settings-trigger"}
        aria-label={t("navigation.k_settings")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "settings-menu" : undefined}
        aria-describedby={available ? "update-notification" : undefined}
        onClick={() => setOpen(!open)}
      >
        <span className="settings-icon">
          <Settings size={20} />
          {available && (
            <span className="update-badge" aria-hidden="true">
              1
            </span>
          )}
        </span>
      </button>
      {available && (
        <span id="update-notification" className="sr-only" role="status">
          {t("update.k_notification")}
        </span>
      )}
      {open &&
        createPortal(
          <div
            ref={popup}
            style={position}
            id="settings-menu"
            className="settings-popup settings-popup-root"
            role="menu"
            aria-label={t("navigation.k_settings")}
          >
            <button
              role="menuitem"
              onMouseEnter={() => setThemesOpen(false)}
              onClick={() => {
                close();
                openSettings();
              }}
            >
              <Settings size={15} />
              {t("navigation.k_settings")}
            </button>
            <div
              className="theme-menu-group"
              onMouseEnter={() => setThemesOpen(true)}
              onMouseLeave={() => {
                if (!themeMenu.current?.contains(document.activeElement))
                  setThemesOpen(false);
              }}
            >
              <button
                ref={themeTrigger}
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={themesOpen}
                aria-controls={themesOpen ? "theme-menu" : undefined}
                onClick={openThemes}
              >
                <Palette size={15} />
                {t("themes.k_themes")}
                <ChevronRight size={15} className="menu-chevron" />
              </button>
              {themesOpen && (
                <div
                  id="theme-menu"
                  ref={themeMenu}
                  className="settings-popup themes-submenu"
                  role="menu"
                  aria-label={t("themes.k_themes")}
                >
                  {themes.map(({ id, label, colors }) => (
                    <Fragment key={id}>
                      {id === "light" && (
                        <div className="settings-menu-rule" role="separator" />
                      )}
                      <button
                        aria-label={t(label)}
                        aria-describedby={
                          id === "system" ||
                          (theme === "system" && id === appliedTheme)
                            ? `menu-theme-description-${id}`
                            : undefined
                        }
                        role={
                          id === "system" ? "menuitemcheckbox" : "menuitemradio"
                        }
                        aria-checked={
                          id === "system"
                            ? theme === "system"
                            : appliedTheme === id
                        }
                        onClick={() => {
                          onThemeChange(
                            id === "system" && theme === "system"
                              ? appliedTheme
                              : id,
                          );
                          close();
                        }}
                      >
                        <span
                          className="menu-theme-swatch"
                          aria-hidden="true"
                          style={{
                            background: colors[0],
                            borderColor: colors[2],
                          }}
                        />
                        <span className="menu-theme-label">
                          {t(label)}
                          {id === "system" && (
                            <small id={`menu-theme-description-${id}`}>
                              {theme === "system"
                                ? t("themes.k_system_uses_theme", {
                                    theme: themeLabel(appliedTheme),
                                  })
                                : t("themes.k_follow_your_device")}
                            </small>
                          )}
                          {theme === "system" && id === appliedTheme && (
                            <small id={`menu-theme-description-${id}`}>
                              {t("themes.k_applied_by_system")}
                            </small>
                          )}
                        </span>
                        {appliedTheme === id && (
                          <Check
                            size={15}
                            className="menu-chevron"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    </Fragment>
                  ))}
                </div>
              )}
            </div>
            <div className="settings-menu-rule" role="separator" />
            <button
              role="menuitem"
              onMouseEnter={() => setThemesOpen(false)}
              onClick={() => {
                close();
                openAbout();
              }}
            >
              <Info size={15} />
              {t("settings.k_about_oflh")}
            </button>
            <button
              role="menuitem"
              disabled={busy || state.phase === "restart-required"}
              onMouseEnter={() => setThemesOpen(false)}
              onClick={() => {
                close();
                if (available) updates.requestUpdate();
                else void updates.runCheck();
              }}
            >
              {busy ? (
                <LoaderCircle size={15} className="spin" />
              ) : available ? (
                <Download size={15} />
              ) : (
                <RefreshCw size={15} />
              )}
              {available
                ? t("update.k_new_update_available")
                : t(
                    state.phase === "installing"
                      ? "update.k_installing_update"
                      : state.phase === "checking"
                        ? "update.k_checking_for_updates"
                        : state.phase === "restart-required"
                          ? "update.k_update_installed_restart_oflh_to_finish"
                          : "update.k_check_for_updates",
                  )}
              {available && (
                <span className="menu-update-count" aria-hidden="true">
                  1
                </span>
              )}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
