browser.action.onClicked.addListener(() => {
    browser.tabs.create({ url: "viewer.html" });
});

var tabTimeout;
browser.tabs.onActivated.addListener(() => {
    clearTimeout(tabTimeout);
    tabTimeout = setTimeout(getTabPreview, 500);

});

browser.commands.onCommand.addListener((command) => {
    if (command === "open-page") {
        browser.tabs.create({ url: "viewer.html" });
    }
});

async function getTabPreview() {
    let [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!activeTab) return;
    if (activeTab.status != "complete") {
        tabTimeout = setTimeout(getTabPreview, 500);
        return;
    }
    if (/^https?\:\/\/.*\/.*/.test(activeTab.url) && !activeTab.url.startsWith("https://chromewebstore.google.com/")) {
        try {
            await browser.tabs.move(activeTab.id, { index: activeTab.index });
            let tabPreviewImg = await browser.tabs.captureVisibleTab();
            await browser.storage.session.set(JSON.parse("{ \"" + activeTab.id.toString() + "\" : \"" + tabPreviewImg.toString() + "\" }"));
            console.log("tabUpdated")
            try {
                const response = await browser.runtime.sendMessage({ previewUpdated: activeTab.id });
            } catch {
                // Nobody's listening...
            }
        } catch (error) {
            if (error == "Error: Tabs cannot be edited right now (user may be dragging a tab).") {
                tabTimeout = setTimeout(getTabPreview, 500);
            } else {
                console.error(error);
            }
        }
    }
}