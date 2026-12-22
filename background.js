browser.action.onClicked.addListener(() => {
    browser.tabs.create({ url: "viewer.html" });
});

var tabTimeout;
browser.tabs.onActivated.addListener(() => {
    clearTimeout(tabTimeout);
    tabTimeout = setTimeout(getTabPreview, 500);

});

// Previews share about 10 MB of storage, so free a closed tab's space.
browser.tabs.onRemoved.addListener((tabId) => {
    browser.storage.session.remove(tabId.toString());
});

browser.commands.onCommand.addListener((command) => {
    if (command === "open-page") {
        browser.tabs.create({ url: "viewer.html" });
    }
});

// Wide enough to stay sharp in the overview's cards and at 200% zoom, yet small
// enough for hundreds of previews to fit in storage.
const PREVIEW_WIDTH = 512;

// Scale a screenshot (a data URL) down to PREVIEW_WIDTH, never up, then crop it
// to 16:9, keeping the top left corner. Returns a data URL.
async function shrinkPreview(screenshot) {
    const image = await createImageBitmap(await (await fetch(screenshot)).blob());
    const scale = Math.min(1, PREVIEW_WIDTH / image.width);
    const width = image.width * scale;
    const height = image.height * scale;

    const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(Math.min(width, height * 16 / 9))),
        Math.max(1, Math.round(Math.min(height, width * 9 / 16))));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);
    image.close();

    const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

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
            const tabPreviewImg = await shrinkPreview(await browser.tabs.captureVisibleTab());
            // The tab may have closed in the meantime; don't leave its preview behind.
            if (!(await browser.tabs.query({})).some((tab) => tab.id === activeTab.id)) return;
            await browser.storage.session.set({ [activeTab.id]: tabPreviewImg });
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