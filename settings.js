// ---------- Settings ----------
// The settings menu (opened by the gear in the menu bar) and the settings
// themselves. This file loads in the page's <head>, before anything is drawn,
// so the page never flashes in the wrong colour theme.
// Settings are kept in localStorage, like the zoom: it can be read at once, and
// tells other open Tab Explorer pages about changes.

const SETTINGS_KEY = "settings";
const DEFAULT_SETTINGS = {
    theme: "default",         // "light", "dark" or "default" (follow the browser)
    recentCount: 5,           // 0 turns the Recent row off
    recentPinned: false,      // show pinned tabs in Recent too
    overviewUrl: "short",     // address in tab tooltips: "hidden", "short" or "full"
    allTabsUrl: "short",
    onePerWindow: true,       // opening Tab Explorer reuses its tab in the current window (default also in background.js)
    hideAccessBanner: false,  // "Do not show again" on the site access banner (access.js)
};
var settings = loadSettings();

function loadSettings() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY)); } catch { /* unreadable: use the defaults */ }
    return { ...DEFAULT_SETTINGS, ...saved };
}

function saveSettings(changes) {
    settings = { ...settings, ...changes };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    // background.js can't read localStorage, so it gets its own copy of this one.
    browser.storage.local.set({ onePerWindow: settings.onePerWindow }).catch((error) => console.error(error));
    applySettings();
}

function applySettings() {
    applyTheme();
    showSettings();
    showAccess();
    scheduleRender();
}


// ---------- Colour theme ----------
// viewer.html has the dark colours under the class "dark" on the page.

const browserDark = matchMedia("(prefers-color-scheme: dark)");

function applyTheme() {
    const dark = settings.theme === "default" ? browserDark.matches : settings.theme === "dark";
    document.documentElement.classList.toggle("dark", dark);
}

applyTheme();
browserDark.addEventListener("change", applyTheme);


// ---------- Settings menu ----------

// Make the controls show the current settings.
function showSettings() {
    for (const button of document.querySelectorAll("#settingsMenu [data-setting] > button")) {
        button.setAttribute("aria-pressed", settings[button.parentElement.dataset.setting] === button.value);
    }
    const count = document.getElementById("recentCountInput");
    // Leave the field alone while it already means this number ("" or "05" while typing).
    if (count.value === "" || Number(count.value) !== settings.recentCount) count.value = settings.recentCount;
    const pinned = document.getElementById("recentPinnedCheckbox");
    pinned.checked = settings.recentPinned;
    pinned.disabled = settings.recentCount === 0;  // there is no Recent row to show them in
    document.getElementById("onePerWindowCheckbox").checked = settings.onePerWindow;
}

// The browser owns the keyboard shortcut; an extension can only read it.
async function showShortcut() {
    const commands = await browser.commands.getAll();
    const command = commands.find((c) => c.name === "open-page");
    document.getElementById("openShortcut").textContent = command && command.shortcut || "Not set";
}

function settingsOpen() {
    return !document.getElementById("settingsMenu").hidden;
}

function openSettings() {
    showSettings();
    showShortcut().catch((error) => console.error(error));
    document.getElementById("settingsMenu").hidden = false;
    document.getElementById("settingsButton").setAttribute("aria-expanded", true);
}

function closeSettings() {
    document.getElementById("settingsMenu").hidden = true;
    document.getElementById("settingsButton").setAttribute("aria-expanded", false);
}

document.addEventListener("DOMContentLoaded", () => {
    const menu = document.getElementById("settingsMenu");
    const gear = document.getElementById("settingsButton");
    const count = document.getElementById("recentCountInput");

    gear.addEventListener("click", () => settingsOpen() ? closeSettings() : openSettings());
    document.getElementById("closeSettingsButton").addEventListener("click", () => {
        closeSettings();
        gear.focus();
    });

    menu.addEventListener("click", (e) => {
        const choice = e.target.closest("[data-setting] > button");
        if (choice) saveSettings({ [choice.parentElement.dataset.setting]: choice.value });
    });

    // Follow the number as it is typed, once it is a whole number from 0 up.
    count.addEventListener("input", () => {
        if (count.value !== "" && count.validity.valid) saveSettings({ recentCount: Number(count.value) });
    });
    // On leaving the field, or Enter: anything else goes back to the last good number.
    count.addEventListener("change", () => { count.value = settings.recentCount; });

    document.getElementById("recentPinnedCheckbox").addEventListener("change", (e) => saveSettings({ recentPinned: e.target.checked }));
    document.getElementById("onePerWindowCheckbox").addEventListener("change", (e) => saveSettings({ onePerWindow: e.target.checked }));

    document.getElementById("changeShortcutButton").addEventListener("click", () => {
        browser.tabs.create({ url: (isEdge() ? "edge" : "chrome") + "://extensions/shortcuts" });
    });
    document.getElementById("restoreSettingsButton").addEventListener("click", () => {
        if (window.confirm("Reset Tab Explorer settings to default?")) saveSettings(DEFAULT_SETTINGS);
    });
});

// A click anywhere else closes the menu.
addEventListener("pointerdown", (e) => {
    if (settingsOpen() && !e.target.closest("#settingsMenu, #settingsButton")) closeSettings();
});

// So does Escape, before it does anything else (such as leaving a stack).
addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !settingsOpen() || document.getElementById("contextMenu")) return;
    e.stopImmediatePropagation();
    closeSettings();
    document.getElementById("settingsButton").focus();
}, true);

// Back from the browser's shortcuts page: the shortcut may have changed.
addEventListener("visibilitychange", () => {
    if (!document.hidden && settingsOpen()) showShortcut().catch((error) => console.error(error));
});

// Another open Tab Explorer page changed the settings: follow it.
addEventListener("storage", (e) => {
    if (e.key !== SETTINGS_KEY) return;
    settings = loadSettings();
    applySettings();
});
