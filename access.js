// ---------- Site access ----------
// Previews need access to all sites, which the user can take away in the
// browser's extension settings. While it is missing, a banner under the menu bar
// offers to turn it back on. It returns each time Tab Explorer is opened, unless
// it was closed with "Do not show again" ticked (the setting hideAccessBanner);
// then a notice in the settings menu takes its place.

const ALL_SITES = { origins: ["<all_urls>"] };
var accessMissing = false;
var bannerClosed = false;  // closed until Tab Explorer is next opened

function showAccess() {
    document.getElementById("accessBanner").hidden = !accessMissing || bannerClosed || settings.hideAccessBanner;
    document.getElementById("accessNotice").hidden = !accessMissing || !settings.hideAccessBanner;
}

async function checkAccess() {
    accessMissing = !await browser.permissions.contains(ALL_SITES);
    showAccess();
}

function onAccessChanged() {
    checkAccess().catch((error) => console.error(error));
}

document.addEventListener("DOMContentLoaded", () => {
    for (const button of document.querySelectorAll(".allowAccessButton")) {
        button.addEventListener("click", () => {
            // The browser only allows this request straight from a click, so
            // nothing may be awaited before it.
            browser.permissions.request(ALL_SITES).then(checkAccess).catch((error) => console.error(error));
        });
    }
    document.getElementById("closeBannerButton").addEventListener("click", () => {
        bannerClosed = true;
        if (document.getElementById("hideBannerCheckbox").checked) saveSettings({ hideAccessBanner: true });
        else showAccess();
    });
    onAccessChanged();
});

browser.permissions.onAdded.addListener(onAccessChanged);
browser.permissions.onRemoved.addListener(onAccessChanged);

// With "Only one Tab Explorer tab per window" on, opening Tab Explorer can switch
// to this page instead of loading a new one; background.js says when it does.
browser.runtime.onMessage.addListener((message) => {
    if (!message.viewerOpened || message.viewerOpened !== thisTabsID) return;
    bannerClosed = false;
    document.getElementById("hideBannerCheckbox").checked = false;
    showAccess();
});
