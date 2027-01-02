// Open Tab Explorer. With "Only one Tab Explorer tab per window" on (settings.js
// stores it), switch to the one in this window instead, if there is one. Until a
// setting is changed nothing is stored, so the default is repeated here.
async function openViewer(tab) {
    const { onePerWindow } = await browser.storage.local.get({ onePerWindow: true });
    if (onePerWindow) {
        const inWindow = await browser.tabs.query(tab ? { windowId: tab.windowId } : { lastFocusedWindow: true });
        const viewers = inWindow.filter((t) => (t.url || t.pendingUrl || "").startsWith(browser.runtime.getURL("viewer.html")));
        if (viewers.length) {
            const viewer = viewers.find((t) => t.active) || viewers[0];
            await browser.tabs.update(viewer.id, { active: true });
            // Lets a closed site access banner return (access.js).
            browser.runtime.sendMessage({ viewerOpened: viewer.id }).catch(() => { /* still loading: it shows anyway */ });
            return;
        }
    }
    await browser.tabs.create({ url: "viewer.html" });
}

browser.action.onClicked.addListener(openViewer);

// A tab gets a new preview when it is switched to, when it finishes loading, when
// its address changes, and when watch.js reports that the page looks different.
browser.tabs.onActivated.addListener(({ tabId }) => queuePreview(tabId));

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.status === "complete" || changeInfo.url)) queuePreview(tabId);
});

browser.runtime.onMessage.addListener((message, sender) => {
    if (message.pageChanged && sender.tab) queuePreview(sender.tab.id, 0);
});

// Previews share about 10 MB of storage, so free a closed tab's space.
browser.tabs.onRemoved.addListener((tabId) => {
    previewQueue.delete(tabId);
    browser.storage.session.remove(tabId.toString());
});

browser.commands.onCommand.addListener((command, tab) => {
    if (command === "open-page") openViewer(tab);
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

// Screenshots need access to all sites, which the user can take away. The viewer
// shows a banner about it then (access.js).
function hasSiteAccess() {
    return browser.permissions.contains({ origins: ["<all_urls>"] });
}

// Browsers keep extensions off some pages, such as their own extension stores,
// even with access to all sites.
function isBlockedPage(error) {
    return /permission|cannot be scripted|cannot access/i.test(String(error && error.message || error));
}

// The browser allows two screenshots per second, across all windows. So every
// preview goes through one queue, which takes them one at a time and this many
// milliseconds apart.
const CAPTURE_INTERVAL = 700;
const previewQueue = new Map();  // tab id -> when to take its preview
var queueTimer;
var capturing = false;
var lastCapture = 0;

// Asking again for a tab that is still waiting just moves its turn.
function queuePreview(tabId, delay = 500) {
    previewQueue.set(tabId, Date.now() + delay);
    scheduleCapture();
}

function scheduleCapture() {
    clearTimeout(queueTimer);
    if (capturing || !previewQueue.size) return;
    const next = Math.max(Math.min(...previewQueue.values()), lastCapture + CAPTURE_INTERVAL);
    queueTimer = setTimeout(captureNext, Math.max(0, next - Date.now()));
}

async function captureNext() {
    const [tabId] = [...previewQueue].reduce((first, other) => other[1] < first[1] ? other : first);
    previewQueue.delete(tabId);
    capturing = true;
    try {
        await updatePreview(tabId);
    } catch (error) {
        console.error(error);
    }
    capturing = false;
    scheduleCapture();
}

// The tab, if it is showing a fully loaded page; otherwise undefined. Switching to
// it or the end of loading puts it back in the queue.
async function getShownTab(tabId) {
    const tab = await browser.tabs.get(tabId).catch(() => undefined);
    return tab && tab.active && tab.status === "complete" ? tab : undefined;
}

async function updatePreview(tabId) {
    const tab = await getShownTab(tabId);
    if (!tab) return;
    if (!/^https?:\/\//.test(tab.url)) return removePreview(tabId);
    if (!await hasSiteAccess()) return;
    if ((await browser.windows.get(tab.windowId)).state === "minimized") return;

    let screenshot;
    try {
        // Fails while the user is dragging a tab, which is no time for a screenshot.
        await browser.tabs.move(tabId, { index: tab.index });
        lastCapture = Date.now();
        screenshot = await browser.tabs.captureVisibleTab(tab.windowId);
    } catch (error) {
        const message = String(error && error.message || error);
        if (/dragging a tab/.test(message)) queuePreview(tabId);
        else if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(message)) queuePreview(tabId, 1000);
        else if (isBlockedPage(error)) await removePreview(tabId);
        else if (!/view is invisible/.test(message)) console.error(error);
        return;
    }

    // The screenshot shows whatever was in the window at that moment. If the user
    // switched tabs or went to another page meanwhile, it may be of the wrong one.
    const preview = await shrinkPreview(screenshot);
    const now = await getShownTab(tabId);
    if (!now || now.windowId !== tab.windowId || now.url !== tab.url) return;
    await browser.storage.session.set({ [tabId]: preview });
    announcePreview(tabId);
}

// For a page that can't have a preview: don't keep showing the tab's last page.
async function removePreview(tabId) {
    const key = tabId.toString();
    if (!(key in await browser.storage.session.get(key))) return;
    await browser.storage.session.remove(key);
    announcePreview(tabId);
}

function announcePreview(tabId) {
    browser.runtime.sendMessage({ previewUpdated: tabId }).catch(() => { /* Nobody's listening... */ });
}
