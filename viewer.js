var thisTabsID;
var dragging = false;   // true from dragstart until the browser has finished moving tabs
var renderPending = false;
var renderTimer;
var renderSeq = 0;
var drag = null;        // state of the current drag, see dragstart
var editingTitle = false;  // true while a group title is being edited
var collapsedWindows = new Set();  // window ids whose section the user closed
// Tabs ticked on this page. Kept entirely separate from the browser's own tab
// selection (highlighting) in the tab strip: neither one changes the other.
var selectedTabs = new Set();
var pageData = null;    // what the last updateTabs fetched, for renderView
var lastCheckedTabId = null;  // anchor for shift-click range selection

browser.tabs.getCurrent((tab) => { thisTabsID = tab.id });

// Microsoft Edge shows tab groups in its own palette under the same colour
// names, so the page is marked and viewer.html picks Edge's colours.
function isEdge() {
    const brands = navigator.userAgentData && navigator.userAgentData.brands;
    if (brands) return brands.some((b) => b.brand === "Microsoft Edge");
    return /\bEdg\//.test(navigator.userAgent);
}
document.documentElement.classList.toggle("edge", isEdge());

// ---------- Group colours ----------
// A group's header and tabs carry the class group-<colour> (grey, blue, ...,
// the names the tabGroups API uses); viewer.html turns it into the colour for
// this browser and light or dark mode.

function groupColorClass(el) {
    return [...el.classList].find((c) => c.startsWith("group-"));
}

function setGroupColor(el, color) {
    const old = groupColorClass(el);
    if (old) el.classList.remove(old);
    if (color) el.classList.add("group-" + color);
}


// ---------- Rendering ----------

// Re-render shortly after a burst of events instead of once per event.
function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(updateTabs, 50);
}

async function updateTabs() {
    if (dragging || editingTitle) {
        renderPending = true;
        return;
    }
    const seq = ++renderSeq;
    const [tabs, tabGroups, previews, currentTab] = await Promise.all([
        browser.tabs.query({}),
        browser.tabGroups.query({}),
        browser.storage.session.get(null),
        browser.tabs.getCurrent(),
    ]);
    // A newer render started, or a drag began, while we were waiting.
    if (seq !== renderSeq) return;
    if (dragging || editingTitle) {
        renderPending = true;
        return;
    }

    // Forget selections of tabs that have closed.
    const openIds = new Set(tabs.map((t) => t.id));
    for (const id of selectedTabs) if (!openIds.has(id)) selectedTabs.delete(id);
    if (!openIds.has(lastCheckedTabId)) lastCheckedTabId = null;

    // Both views number the windows the same way.
    const windowNumbers = new Map();
    for (const tab of tabs) {
        if (!windowNumbers.has(tab.windowId)) windowNumbers.set(tab.windowId, windowNumbers.size + 1);
    }
    pageData = { tabs, tabGroups, previews, currentTab, windowNumbers };
    renderView();
}

// Draw the chosen view (see overview.js) from the last fetched tabs. The other
// one is left empty or hidden.
function renderView() {
    const overview = view === "overview";
    document.getElementById("overviewButton").setAttribute("aria-pressed", overview);
    document.getElementById("allTabsButton").setAttribute("aria-pressed", !overview);
    document.getElementById("overview").hidden = !overview;
    if (!overview) document.getElementById("windowFilter").hidden = true;
    if (!pageData) return;
    if (overview) {
        document.getElementById("boxOfTabs").replaceChildren();
        renderOverview(pageData);
    } else {
        renderAllTabs(pageData);
    }
}

function renderAllTabs({ tabs, tabGroups, previews, currentTab, windowNumbers }) {
    const thisWindowId = currentTab ? currentTab.windowId : null;
    const groupsById = new Map(tabGroups.map((g) => [g.id, g]));
    const tabsByWindow = new Map();
    for (const tab of tabs) {
        if (!tabsByWindow.has(tab.windowId)) tabsByWindow.set(tab.windowId, []);
        tabsByWindow.get(tab.windowId).push(tab);
    }

    // Tab indexes are per window, so each window gets its own section, shown
    // as a collapsible <details>. The window this page is in comes first.
    const sections = [];
    for (const [windowId, windowTabs] of tabsByWindow) {
        windowTabs.sort((a, b) => a.index - b.index);
        const section = document.createElement("DETAILS");
        section.className = "windowSection";
        section.dataset.windowId = windowId;
        if (tabsByWindow.size === 1) {
            // Only one window: no dropdown, just the tabs (the title is hidden by CSS).
            section.classList.add("onlyWindow");
            section.open = true;
        } else {
            section.open = !collapsedWindows.has(windowId);
        }
        const summary = document.createElement("SUMMARY");
        summary.textContent = "Window " + windowNumbers.get(windowId) + (windowId === thisWindowId ? " (This Window)" : "");
        section.appendChild(summary);

        const windowBox = document.createElement("DIV");
        windowBox.className = "windowBox";
        windowBox.dataset.windowId = windowId;
        for (let i = 0; i < windowTabs.length; i++) {
            const tab = windowTabs[i];
            const prev = windowTabs[i - 1];
            // The two tabs of a split view sit side by side and share one box.
            const partner = splitPartner(tab, windowTabs[i + 1]);
            const next = windowTabs[i + (partner ? 2 : 1)];
            const group = tab.groupId != -1 ? groupsById.get(tab.groupId) : null;
            if (group && (!prev || prev.groupId != tab.groupId)) {
                windowBox.appendChild(createGroupHeader(group));
            }
            const isLastInGroup = !next || next.groupId != tab.groupId;
            windowBox.appendChild(partner
                ? createSplitContainer(tab, partner, group, isLastInGroup, previews)
                : createTabContainer(tab, group, isLastInGroup, previews));
            if (partner) i++;
        }
        section.appendChild(windowBox);
        if (windowId === thisWindowId) sections.unshift(section);
        else sections.push(section);
    }
    document.getElementById("boxOfTabs").replaceChildren(...sections);
    markThisTab(currentTab && currentTab.id);
    document.body.classList.toggle("anySelected", selectedTabs.size > 0);
    syncGroupCheckboxes();
}

// The box (or, in a split view box, the half) showing the tab this page runs
// in. Clicking it can't switch to anything, so it shows a grab cursor instead
// of a pointer and clicks on it are ignored (see "Clicks").
function markThisTab(tabId) {
    const container = containerFor(tabId);
    if (!container) return;
    if (container.classList.contains("splitView")) {
        container.querySelectorAll(`[data-tab-id="${tabId}"]`).forEach((el) => el.classList.add("thisTab"));
    } else {
        container.classList.add("thisTab");
    }
}

function createGroupHeader(group) {
    const groupHeader = document.createElement("DIV");
    groupHeader.className = "tabGroupHeader";
    groupHeader.id = "group-" + group.id;
    groupHeader.dataset.groupId = group.id;
    groupHeader.draggable = true;
    setGroupColor(groupHeader, group.color);
    groupHeader.title = "Drag to move the whole group";

    const groupHeaderInner = document.createElement("DIV");
    groupHeaderInner.className = "groupTitle";
    // Ticks or unticks every tab in the group.
    const groupCheckbox = document.createElement("INPUT");
    groupCheckbox.type = "checkbox";
    groupCheckbox.className = "groupSelectCheckbox";
    groupCheckbox.title = "Select every tab in this group";
    groupHeaderInner.appendChild(groupCheckbox);

    const titleInput = document.createElement("INPUT");
    titleInput.type = "text";
    titleInput.className = "groupTitleInput";
    titleInput.value = group.title || "";
    titleInput.dataset.savedTitle = group.title || "";
    titleInput.placeholder = "Name this group";
    titleInput.title = "Type a name, then press Enter";
    groupHeaderInner.appendChild(titleInput);
    groupHeader.appendChild(groupHeaderInner);

    const closeButton = document.createElement("BUTTON");
    closeButton.className = "closeGroupButton";
    closeButton.setAttribute("aria-label", "Close");  // icon comes from CSS
    closeButton.title = "Close all tabs in this group";
    groupHeaderInner.appendChild(closeButton);  // in line with the name field
    return groupHeader;
}

function createTabContainer(tab, group, isLastInGroup, previews) {
    const tabContainer = document.createElement("DIV");
    tabContainer.id = tab.id;
    tabContainer.dataset.tabIds = tab.id;
    tabContainer.classList.add("tabContainer");
    tabContainer.dataset.groupId = tab.groupId;
    tabContainer.draggable = true;
    if (tab.pinned) tabContainer.classList.add("pinned");
    if (group) {
        setGroupColor(tabContainer, group.color);
        tabContainer.classList.add("inTabGroup");
        if (isLastInGroup) tabContainer.classList.add("lastInGroup");
    }

    const tabHeader = document.createElement("DIV");
    tabHeader.className = "tabHeader";
    // Shown instead of the favicon on hover, or whenever any tab is ticked.
    const checkbox = document.createElement("INPUT");
    checkbox.type = "checkbox";
    checkbox.className = "selectCheckbox";
    checkbox.checked = selectedTabs.has(tab.id);
    checkbox.title = "Select (Shift-click to select a range)";
    tabHeader.appendChild(checkbox);
    if (checkbox.checked) tabContainer.classList.add("selected");
    tabHeader.appendChild(createFavicon(tab));
    const tabTitle = document.createElement("SPAN");
    tabTitle.textContent = tab.title;
    tabTitle.title = tabTooltip(tab);
    tabTitle.className = "tabTitle";
    tabHeader.appendChild(tabTitle);
    tabContainer.appendChild(tabHeader);

    const tabPreviewContainer = document.createElement("DIV");
    tabPreviewContainer.className = "tabPreviewContainer";
    tabPreviewContainer.appendChild(createPreview(tab, previews[tab.id]));
    tabContainer.appendChild(tabPreviewContainer);

    // Pinned tabs show the pin where the close button would be, all the time,
    // and have no close button (Close stays in the right-click menu).
    if (tab.pinned) {
        tabHeader.appendChild(createPinButton("Pinned. Click to unpin"));
    } else {
        const closeButton = document.createElement("BUTTON");
        closeButton.className = "closeTabButton";
        closeButton.setAttribute("aria-label", "Close");  // icon comes from CSS
        tabHeader.appendChild(closeButton);  // in line with the title
    }
    return tabContainer;
}

// A tab's tooltip: its full title, as it may be cut off, then its address, as
// chosen in the settings for the view being drawn.
function tabTooltip(tab) {
    const style = view === "overview" ? settings.overviewUrl : settings.allTabsUrl;
    const fullAddress = tab.url || tab.pendingUrl;
    const address = style === "full" ? fullAddress : style === "short" ? shortAddress(fullAddress) : "";
    return address ? tab.title + "\n" + address : tab.title;
}

// Just the site of a web page ("mail.google.com"), or the browser page
// ("chrome://settings"). Empty for the rest, such as files and extension pages,
// which have no short address worth showing.
function shortAddress(address) {
    let url;
    try { url = new URL(address); } catch { return ""; }
    if (/^https?:$/.test(url.protocol)) return url.host.replace(/^www\./, "");
    if (/^(chrome|edge):$/.test(url.protocol)) return url.protocol + "//" + url.host;
    return "";
}

function createPinButton(title) {
    const pinButton = document.createElement("BUTTON");
    pinButton.className = "pinButton";
    pinButton.setAttribute("aria-label", "Unpin");  // icon comes from CSS
    pinButton.title = title;
    return pinButton;
}


function createFavicon(tab) {
    const favicon = document.createElement("IMG");
    // Another extension's page or icon can't be loaded from here (the browser
    // blocks it and logs an error), so those get the puzzle piece instead. So do
    // extension pages with no favicon, this one included, and chrome://extensions
    // or edge://extensions (whose browser-internal icon can't be loaded either). Any other page with no
    // favicon, or one that fails to load, gets the globe.
    const isExtension = (url) => /^(chrome|moz)-extension:\/\//.test(url || "");
    const isOtherExtension = (url) => isExtension(url) && !url.startsWith(location.origin + "/");
    const isExtensionsPage = /^(chrome|edge):\/\/extensions(\/|$)/.test(tab.url || "");
    favicon.onerror = () => { favicon.onerror = null; favicon.src = "assets/globe.svg"; };
    if (isExtensionsPage) favicon.src = "assets/puzzle.svg";
    else if (tab.favIconUrl && !isOtherExtension(tab.favIconUrl) && !isOtherExtension(tab.url)) favicon.src = tab.favIconUrl;
    else if (isExtension(tab.url) || isOtherExtension(tab.favIconUrl)) favicon.src = "assets/puzzle.svg";
    else favicon.src = "assets/globe.svg";
    favicon.className = "favicon";
    return favicon;
}


// ---------- Split view ----------
// Browsers with split view (Chromium 145+, readable by extensions from 155) give
// both tabs of a split the same tabs.Tab.splitViewId; other tabs have -1, and
// older browsers leave it out, so there every tab simply gets its own box.
// A split pair is shown as one normal-width box cut in half: each half has its
// own favicon, title (full name on hover), close button and half of a preview.
// The box drags, ticks, pins, groups and closes as one unit.

function splitPartner(tab, next) {
    const id = tab.splitViewId;
    if (!Number.isInteger(id) || id === -1 || !next) return null;
    return next.splitViewId === id ? next : null;
}

// The tab ids a box shows, left to right: one, or two for a split view.
function tabIdsOf(el) {
    return el.dataset.tabIds.split(" ").map(Number);
}

// The box showing a tab, whether it has the box to itself or shares a split.
function containerFor(tabId) {
    return tabId === null ? null : document.querySelector(`.tabContainer[data-tab-ids~="${tabId}"]`);
}

function createSplitContainer(left, right, group, isLastInGroup, previews) {
    const tabContainer = document.createElement("DIV");
    tabContainer.id = left.id;
    tabContainer.dataset.tabIds = left.id + " " + right.id;
    tabContainer.dataset.splitViewId = left.splitViewId;
    tabContainer.classList.add("tabContainer", "splitView");
    tabContainer.dataset.groupId = left.groupId;
    tabContainer.draggable = true;
    if (left.pinned) tabContainer.classList.add("pinned");
    if (group) {
        setGroupColor(tabContainer, group.color);
        tabContainer.classList.add("inTabGroup");
        if (isLastInGroup) tabContainer.classList.add("lastInGroup");
    }

    const tabHeader = document.createElement("DIV");
    tabHeader.className = "tabHeader splitHeader";
    const previewRow = document.createElement("DIV");
    previewRow.className = "tabPreviewContainer splitPreviews";
    [left, right].forEach((tab, side) => {
        const half = document.createElement("DIV");
        half.className = "splitHalf";
        half.dataset.tabId = tab.id;
        half.title = tabTooltip(tab);
        if (side === 0) {
            // One checkbox ticks the pair; it takes the left favicon's place.
            const checkbox = document.createElement("INPUT");
            checkbox.type = "checkbox";
            checkbox.className = "selectCheckbox";
            checkbox.checked = selectedTabs.has(left.id) && selectedTabs.has(right.id);
            checkbox.title = "Select both tabs (Shift-click to select a range)";
            half.appendChild(checkbox);
            if (checkbox.checked) tabContainer.classList.add("selected");
        }
        half.appendChild(createFavicon(tab));
        const tabTitle = document.createElement("SPAN");
        tabTitle.textContent = tab.title;
        tabTitle.className = "tabTitle";
        half.appendChild(tabTitle);
        // A pinned pair has one pin at the far right instead of close buttons.
        if (!left.pinned) {
            const closeButton = document.createElement("BUTTON");
            closeButton.className = "closeTabButton";
            closeButton.setAttribute("aria-label", "Close");
            closeButton.title = "Close this side";
            half.appendChild(closeButton);
        }
        tabHeader.appendChild(half);

        const previewHalf = document.createElement("SPAN");
        previewHalf.className = "splitPreviewHalf";
        previewHalf.dataset.tabId = tab.id;
        previewHalf.title = tabTooltip(tab);
        previewHalf.appendChild(createPreview(tab, previews[tab.id]));
        previewRow.appendChild(previewHalf);
    });
    if (left.pinned) tabHeader.appendChild(createPinButton("Pinned. Click to unpin both tabs"));
    tabContainer.appendChild(tabHeader);
    tabContainer.appendChild(previewRow);
    return tabContainer;
}

// A tab's preview or, while it has none, its favicon on a plain tile (as in the
// overview). The CSS sets the size and shape of both.
function createPreview(tab, src) {
    const preview = document.createElement(src ? "IMG" : "SPAN");
    preview.className = "tabPreview";
    if (src) {
        preview.src = src;
    } else {
        preview.classList.add("noPreview");
        preview.appendChild(createFavicon(tab));
    }
    return preview;
}


// ---------- Live updates ----------

browser.tabs.onCreated.addListener(scheduleRender);
browser.tabs.onRemoved.addListener(scheduleRender);
browser.tabs.onMoved.addListener(scheduleRender);
browser.tabs.onAttached.addListener(scheduleRender);
browser.tabs.onDetached.addListener(scheduleRender);
browser.tabs.onReplaced.addListener(scheduleRender);
browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    // Ignore the frequent loading/status noise; only redraw for things we show.
    if ("groupId" in changeInfo || "title" in changeInfo || "url" in changeInfo || "favIconUrl" in changeInfo || "pinned" in changeInfo || "splitViewId" in changeInfo) {
        scheduleRender();
    }
});
browser.tabGroups.onCreated.addListener(scheduleRender);

// When this Tab Explorer tab is moved to another window, bring that window to the front.
// This fires while the tab is still being dragged in the tab strip, when the
// browser refuses tab edits, so wait for the drag to finish.
// While being dragged the tab can pass through short-lived windows, so look up
// where it is on each try rather than using the window from the event.
var attachSeq = 0;
browser.tabs.onAttached.addListener((tabId) => {
    if (tabId !== thisTabsID) return;
    const seq = ++attachSeq;
    whenTabsEditable(async () => {
        if (seq !== attachSeq) return;  // attached again since; that call takes over
        const tab = await browser.tabs.get(tabId);
        await browser.windows.update(tab.windowId, { focused: true });
        await browser.tabs.update(tabId, { active: true });
    }).catch((error) => console.error(error));
});

// Run fn, retrying with a growing delay (up to about half a minute in all)
// while the browser rejects tab edits because the user is dragging a tab.
async function whenTabsEditable(fn) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await fn();
        } catch (error) {
            // "No window with id" too: the window it was in during the drag is gone.
            const busy = /user may be dragging a tab|no window with id/i.test(String(error && error.message || error));
            if (!busy || attempt >= 40) throw error;
            await new Promise((resolve) => setTimeout(resolve, Math.min(50 * 2 ** attempt, 1000)));
        }
    }
}
browser.tabGroups.onUpdated.addListener(scheduleRender);
browser.tabGroups.onRemoved.addListener(scheduleRender);
browser.tabGroups.onMoved.addListener(scheduleRender);

browser.runtime.onMessage.addListener(async (message) => {
    if (message.previewUpdated) {
        const tabId = message.previewUpdated;
        const src = (await browser.storage.session.get(tabId.toString()))[tabId];
        if (pageData) pageData.previews[tabId] = src;
        updateOverviewPreview(tabId, src);
        const container = containerFor(tabId);
        if (!container) return;
        // In a split view box, only that tab's half of the preview changes.
        const half = container.querySelector(`.splitPreviewHalf[data-tab-id="${tabId}"]`);
        const tab = pageData.tabs.find((t) => t.id === tabId);
        if (!tab) return;
        (half || container.querySelector(".tabPreviewContainer")).replaceChildren(createPreview(tab, src));
    }
});


// Remember which windows the user collapsed so redraws keep them that way.
addEventListener("toggle", (e) => {
    if (!e.target.classList || !e.target.classList.contains("windowSection")) return;
    const windowId = parseInt(e.target.dataset.windowId, 10);
    if (e.target.open) collapsedWindows.delete(windowId);
    else collapsedWindows.add(windowId);
}, true);


// ---------- Selecting tabs ----------

function setSelected(tabContainer, selected) {
    for (const tabId of tabIdsOf(tabContainer)) {
        if (selected) selectedTabs.add(tabId);
        else selectedTabs.delete(tabId);
    }
    tabContainer.classList.toggle("selected", selected);
    tabContainer.querySelector(".selectCheckbox").checked = selected;
}

// A plain click ticks or unticks one tab. Shift-click applies the clicked box's
// new state to every tab between it and the last box clicked, in page order.
function onCheckboxClick(e, tabContainer) {
    const checked = e.target.checked;
    const tabId = parseInt(tabContainer.id, 10);
    const anchor = containerFor(lastCheckedTabId);
    if (e.shiftKey && anchor && anchor !== tabContainer) {
        const all = [...document.querySelectorAll(".tabContainer")];
        const [from, to] = [all.indexOf(anchor), all.indexOf(tabContainer)].sort((a, b) => a - b);
        for (const el of all.slice(from, to + 1)) setSelected(el, checked);
    } else {
        setSelected(tabContainer, checked);
    }
    lastCheckedTabId = tabId;
    document.body.classList.toggle("anySelected", selectedTabs.size > 0);
    syncGroupCheckboxes();
}

// A group's box is ticked when all its tabs are, half-ticked when some are.
function syncGroupCheckboxes() {
    for (const header of document.querySelectorAll(".tabGroupHeader")) {
        const members = header.parentElement.querySelectorAll(`.tabContainer[data-group-id="${header.dataset.groupId}"]`);
        const ticked = [...members].filter((m) => m.classList.contains("selected")).length;
        const all = members.length > 0 && ticked === members.length;
        const some = ticked > 0 && !all;
        const checkbox = header.querySelector(".groupSelectCheckbox");
        checkbox.checked = all;
        checkbox.indeterminate = some;
        header.classList.toggle("selected", all);
        header.classList.toggle("partSelected", some);
    }
}

function clearSelection() {
    if (!selectedTabs.size) return;
    for (const el of document.querySelectorAll(".tabContainer.selected")) setSelected(el, false);
    selectedTabs.clear();  // also any ticked tabs not on the page right now
    lastCheckedTabId = null;
    document.body.classList.remove("anySelected");
    syncGroupCheckboxes();
}

function onGroupCheckboxClick(e, groupHeader) {
    const members = [...groupHeader.parentElement.querySelectorAll(`.tabContainer[data-group-id="${groupHeader.dataset.groupId}"]`)];
    for (const m of members) setSelected(m, e.target.checked);
    if (members.length) lastCheckedTabId = parseInt(members[members.length - 1].id, 10);
    document.body.classList.toggle("anySelected", selectedTabs.size > 0);
    syncGroupCheckboxes();
}


// ---------- Right-click menu ----------
// Right-clicking a tab acts on that tab, or on every ticked tab if it's ticked.

function hideContextMenu() {
    const menu = document.getElementById("contextMenu");
    if (menu) menu.remove();
}

addEventListener("contextmenu", (e) => {
    const tabContainer = e.target.closest(".tabContainer, .overviewTab");
    // A touch long press already opened the menu (see "Touch dragging").
    if (tabContainer && performance.now() - longPressMenuAt < 2000) { e.preventDefault(); return; }
    hideContextMenu();
    if (!tabContainer) return;  // keep the browser's own menu elsewhere
    e.preventDefault();
    openContextMenu(tabContainer, e.clientX, e.clientY);
});

function openContextMenu(tabContainer, clientX, clientY) {
    hideContextMenu();

    const targets = tabContainer.classList.contains("selected")
        ? [...document.querySelectorAll(".tabContainer.selected")]
        : [tabContainer];
    const tabIds = targets.flatMap(tabIdsOf);  // both tabs of a split view
    const allPinned = targets.every((t) => t.classList.contains("pinned"));
    const plural = tabIds.length > 1 ? "tabs" : "tab";

    const menu = document.createElement("DIV");
    menu.id = "contextMenu";
    const addItem = (label, action) => {
        const item = document.createElement("BUTTON");
        item.className = "contextMenuItem";
        item.textContent = label;
        item.addEventListener("click", () => {
            hideContextMenu();
            action().catch((error) => console.error(error));
        });
        menu.appendChild(item);
    };
    const addDivider = () => menu.appendChild(document.createElement("HR"));
    const addPinItem = () => addItem((allPinned ? "Unpin " : "Pin ") + plural, async () => {
        // Unpin from the last one back so the tabs keep their order.
        const ordered = allPinned ? [...targets].reverse() : targets;
        for (const t of ordered) await setPinned(tabIdsOf(t), !allPinned);
    });

    if (view === "overview") {
        addPinItem();
        if (openStack && openStack.startsWith("group:")) addItem("Remove from group", () => removeFromGroups([tabIds]));
        // Each side of a split view has its own card here, so Close closes only that side.
        addItem("Close tab", () => browser.tabs.remove(Number(tabContainer.dataset.tabId)));
    } else {
        // The split view items act only on the split view that was right-clicked.
        const clickedIds = tabIdsOf(tabContainer);
        const isSplitView = clickedIds.length > 1;
        const canSplit = typeof browser.tabs.createSplit === "function";
        const boxes = targets.map(tabIdsOf);
        if (isSplitView && canSplit) {
            addItem("Separate split view", () => browser.tabs.unsplit(Number(tabContainer.dataset.splitViewId)));
            addItem("Swap left and right tabs", () => swapSplit(clickedIds));
            addDivider();
        } else if (!isSplitView && canSplit && tabIds.length <= 2) {
            addItem("Add to new split view", () => addToNewSplit(tabIds, clickedIds[0]));
        }
        addItem("Add " + plural + " to new group", () => addToNewGroup(boxes, clickedIds[0]));
        if (targets.some((t) => t.classList.contains("inTabGroup"))) {
            addItem("Remove from group", () => removeFromGroups(boxes));
        }
        addItem("Move " + plural + " to new window", () => moveToNewWindow(boxes));
        addDivider();
        addPinItem();
        addDivider();
        if (isSplitView) {
            addItem("Close left tab", () => browser.tabs.remove(clickedIds[0]));
            addItem("Close right tab", () => browser.tabs.remove(clickedIds[1]));
        }
        addItem("Close " + plural, () => browser.tabs.remove(tabIds));
    }
    document.body.appendChild(menu);

    // Open at the pointer, but keep it inside the window.
    const x = Math.min(clientX, innerWidth - menu.offsetWidth - 4);
    const y = Math.min(clientY, innerHeight - menu.offsetHeight - 4);
    menu.style.left = Math.max(0, x) + "px";
    menu.style.top = Math.max(0, y) + "px";
}

addEventListener("pointerdown", (e) => {
    if (!e.target.closest("#contextMenu")) hideContextMenu();
});
addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideContextMenu();
});
addEventListener("blur", hideContextMenu);
addEventListener("scroll", hideContextMenu, true);


// ---------- What the right-click menu does ----------
// `boxes` holds the tab ids of each box acted on, in page order: [id], or
// [left, right] for a split view.

const splitsAmong = (boxes) => boxes.filter((ids) => ids.length > 1);

// One tab: open a new tab to its right, in a split view with it. Two tabs: move
// the other one next to the clicked one and join them, in their page order.
async function addToNewSplit(tabIds, clickedId) {
    const clicked = await browser.tabs.get(clickedId);
    if (tabIds.length === 1) {
        await browser.tabs.create({ splitWithTabId: clickedId, windowId: clicked.windowId });
        await browser.windows.update(clicked.windowId, { focused: true });
        return;
    }
    // Only tabs side by side in the same window and group, both pinned or both
    // not, can be joined. The clicked tab stays as it is; the other one adapts.
    const otherId = tabIds.find((id) => id !== clickedId);
    let other = await browser.tabs.get(otherId);
    if (other.windowId !== clicked.windowId) {
        await browser.tabs.move(otherId, { windowId: clicked.windowId, index: -1 });
        other = await browser.tabs.get(otherId);
    }
    if (other.pinned !== clicked.pinned) other = await browser.tabs.update(otherId, { pinned: clicked.pinned });
    if (other.groupId !== clicked.groupId) await setGroup(otherId, clicked.groupId);
    const here = (await browser.tabs.get(otherId)).index;
    const anchor = (await browser.tabs.get(clickedId)).index;
    const index = anchor + (otherId === tabIds[1] ? 1 : 0) - (here < anchor ? 1 : 0);
    if (index !== here) await browser.tabs.move(otherId, { index });
    // A tab moved onto a group's edge may have been regrouped; put it right.
    if ((await browser.tabs.get(otherId)).groupId !== clicked.groupId) await setGroup(otherId, clicked.groupId);
    await rejoinSplit(tabIds);
}

async function swapSplit([leftId, rightId]) {
    await browser.tabs.unsplit((await browser.tabs.get(leftId)).splitViewId);
    await keepSplitsTogether([[rightId, leftId]]);
}

// Put the tabs in a new group where the clicked tab is or, if that one is in a
// group, right after its group. Pinned tabs can't be in a group: the browser
// unpins them, and the group goes after the tabs that are still pinned.
async function addToNewGroup(boxes, clickedId) {
    const tabIds = boxes.flat();
    const { windowId, groupId: oldGroupId } = await browser.tabs.get(clickedId);
    const tabs = (await browser.tabs.query({ windowId })).sort((a, b) => a.index - b.index);
    const spot = oldGroupId === -1
        ? tabs.findIndex((t) => t.id === clickedId)
        : tabs.findLastIndex((t) => t.groupId === oldGroupId) + 1;
    const staying = (list) => list.filter((t) => !tabIds.includes(t.id));
    const index = Math.max(staying(tabs.slice(0, spot)).length, staying(tabs).filter((t) => t.pinned).length);

    const groupId = await browser.tabs.group({ createProperties: { windowId }, tabIds });
    await moveGroup(groupId, windowId, index);
    // Grouping can shuffle tabs that came from different places.
    for (let i = 0; i < tabIds.length; i++) {
        if ((await browser.tabs.get(tabIds[i])).index !== index + i) await browser.tabs.move(tabIds[i], { index: index + i });
    }
    await keepSplitsTogether(splitsAmong(boxes));
}

async function removeFromGroups(boxes) {
    const tabs = await Promise.all(boxes.flat().map((id) => browser.tabs.get(id)));
    const grouped = tabs.filter((t) => t.groupId !== -1).map((t) => t.id);
    if (grouped.length) await browser.tabs.ungroup(grouped);
    await keepSplitsTogether(splitsAmong(boxes));
}

// Pinned tabs stay pinned and split views stay joined. A group that moves as a
// whole stays a group; other tabs leave theirs.
async function moveToNewWindow(boxes) {
    const tabIds = boxes.flat();
    const tabs = new Map((await browser.tabs.query({})).map((t) => [t.id, t]));
    const isWhole = (groupId) => groupId !== -1
        && [...tabs.values()].every((t) => t.groupId !== groupId || tabIds.includes(t.id));
    const pinned = boxes.filter((ids) => tabs.get(ids[0]).pinned);
    // What moves in one go: { groupId, count } for a whole group, or { ids }.
    const units = [];
    for (const ids of [...pinned, ...boxes.filter((ids) => !pinned.includes(ids))]) {
        const { groupId } = tabs.get(ids[0]);
        if (!isWhole(groupId)) units.push({ ids, count: ids.length });
        else if (!units.some((u) => u.groupId === groupId)) {
            units.push({ groupId, count: [...tabs.values()].filter((t) => t.groupId === groupId).length });
        }
    }
    // The window opens with the first loose tab in it. With only groups to move
    // it opens with a blank tab, closed again once they are there.
    const first = units.find((u) => u.ids);
    const newWindow = await browser.windows.create(first ? { tabId: first.ids[0] } : {});
    const windowId = newWindow.id;
    const blankIds = first ? [] : (await browser.tabs.query({ windowId })).map((t) => t.id);
    let index = 0;
    for (const unit of units) {
        if (unit.groupId !== undefined) {
            await browser.tabGroups.move(unit.groupId, { windowId, index });
        } else {
            for (let i = 0; i < unit.ids.length; i++) {
                const tab = await browser.tabs.get(unit.ids[i]);
                if (tab.windowId !== windowId || tab.index !== index + i) await browser.tabs.move(tab.id, { windowId, index: index + i });
            }
        }
        index += unit.count;
    }
    if (blankIds.length) await browser.tabs.remove(blankIds);
    // The browser unpins a tab that moves to another window; pin it again.
    for (const ids of pinned) await setPinned(ids, true);
    await keepSplitsTogether(splitsAmong(boxes));
}


// ---------- Zoom ----------
// The whole zoom is one CSS variable, --zoom (1 = 100%). The card sizes in
// viewer.html are multiples of it, so the cards scale and the grid reflows;
// nothing outside the cards uses it. Drag and drop
// hit-tests against live element rectangles, and the touch thresholds are
// about finger movement on screen, so neither needs to know the zoom.

const ZOOM_MIN = 50, ZOOM_MAX = 200, ZOOM_STEP = 10;  // percent
const ZOOM_KEY = "viewerZoom";
var zoom = 100;

function setZoom(percent, save = true) {
    percent = Math.round(percent / ZOOM_STEP) * ZOOM_STEP;
    zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, percent || 100));
    document.documentElement.style.setProperty("--zoom", zoom / 100);
    document.getElementById("zoomReadout").textContent = zoom + "%";
    document.getElementById("zoomOutButton").disabled = zoom <= ZOOM_MIN;
    document.getElementById("zoomInButton").disabled = zoom >= ZOOM_MAX;
    hideContextMenu();
    if (save) localStorage.setItem(ZOOM_KEY, zoom);
}

setZoom(parseInt(localStorage.getItem(ZOOM_KEY), 10) || 100, false);

// Another open Tab Explorer page changed the zoom: follow it.
addEventListener("storage", (e) => {
    if (e.key === ZOOM_KEY) setZoom(parseInt(e.newValue, 10) || 100, false);
});

document.getElementById("zoomOutButton").addEventListener("click", () => setZoom(zoom - ZOOM_STEP));
document.getElementById("zoomInButton").addEventListener("click", () => setZoom(zoom + ZOOM_STEP));
document.getElementById("zoomReadout").addEventListener("click", () => setZoom(100));

// Ctrl (or Cmd) with +, - or 0 zooms the viewer instead of the browser page.
addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") setZoom(zoom + ZOOM_STEP);
    else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") setZoom(zoom - ZOOM_STEP);
    else if (e.key === "0" || e.code === "Numpad0") setZoom(100);
    else return;
    e.preventDefault();
});

// Ctrl+scroll (and touchpad pinch, which arrives as Ctrl+wheel) zooms the
// viewer too: one step per mouse-wheel notch. Touchpads send many small
// deltas instead, so those are added up until they make a step.
var wheelZoomDelta = 0;
addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const delta = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * 50;
    if (!delta) return;
    if (Math.abs(delta) >= 50) {
        wheelZoomDelta = 0;
        setZoom(zoom - Math.sign(delta) * ZOOM_STEP);
        return;
    }
    if (Math.sign(delta) !== Math.sign(wheelZoomDelta)) wheelZoomDelta = 0;
    wheelZoomDelta += delta;
    if (Math.abs(wheelZoomDelta) < 50) return;
    setZoom(zoom - Math.sign(wheelZoomDelta) * ZOOM_STEP);
    wheelZoomDelta = 0;
}, { passive: false });


// ---------- Clicks ----------

addEventListener("click", async (e) => {
    if (e.target.id === "closePageButton") {
        // Close this Tab Explorer tab.
        const current = await browser.tabs.getCurrent();
        browser.tabs.remove(current.id);
        return;
    }
    if (e.target.closest("#overview")) {
        onOverviewClick(e).catch((error) => console.error(error));
        return;
    }
    // A click on blank space (not a tab, group, window title, menu or the
    // right-click menu) unticks every tab. Browsers don't send a click after a
    // drag or a touch scroll, and touch drags swallow theirs.
    if (!e.target.closest(".tabContainer, .tabGroupHeader, .windowSection > summary, #menuBar, #accessBanner, #contextMenu")) {
        clearSelection();
        return;
    }
    const groupHeader = e.target.closest(".tabGroupHeader");
    if (groupHeader) {
        if (e.target.classList.contains("groupSelectCheckbox")) {
            onGroupCheckboxClick(e, groupHeader);
        } else if (e.target.classList.contains("closeGroupButton")) {
            const groupId = parseInt(groupHeader.dataset.groupId, 10);
            const groupTabs = await browser.tabs.query({ groupId });
            if (groupTabs.length) await browser.tabs.remove(groupTabs.map((t) => t.id));
        }
        return;
    }
    const targetContainer = e.target.closest(".tabContainer");
    if (targetContainer !== null) {
        if (e.target.classList.contains("selectCheckbox")) {
            onCheckboxClick(e, targetContainer);
        } else if (e.target.classList.contains("pinButton")) {
            // Unpin from the last one back so a split pair keeps its order.
            await setPinned(tabIdsOf(targetContainer), false);
        } else if (e.target.classList.contains("closeTabButton")) {
            // In a split view box, each half's x closes only that side.
            browser.tabs.remove(clickedTabId(e, targetContainer));
        } else {
            const tabId = clickedTabId(e, targetContainer);
            // This page's own tab is already the one showing.
            if (tabId === thisTabsID) return;
            switchToTab(tabId, parseInt(targetContainer.closest(".windowBox").dataset.windowId, 10));
        }
    }
});

function switchToTab(tabId, windowId) {
    browser.tabs.update(tabId, { active: true });
    // A tab in another window: bring that window to the front too.
    browser.windows.update(windowId, { focused: true });
}

// Pin or unpin a tab, or both tabs of a split view. The browser pins one tab at
// a time, and a split view can't mix pinned and unpinned tabs, so it separates
// the pair; join the two again afterwards. Pinning goes left to right and
// unpinning right to left, so the pair ends up side by side in its old order.
async function setPinned(tabIds, pinned) {
    const ordered = pinned ? tabIds : [...tabIds].reverse();
    for (const id of ordered) await browser.tabs.update(id, { pinned });
    if (tabIds.length > 1) await keepSplitsTogether([tabIds]);
}

// Join each pair again if it came apart. The browser can separate a pair a
// moment after the change that caused it, so check once more shortly after.
async function keepSplitsTogether(splits) {
    if (!splits.length) return;
    const check = async () => {
        for (const ids of splits) await rejoinSplit(ids).catch((error) => console.error(error));
    };
    await check();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await check();
}

// Put tabs that were a split view back into one, unless they still are one.
// Browsers without tabs.createSplit just leave them separate.
async function rejoinSplit(tabIds) {
    if (typeof browser.tabs.createSplit !== "function") return;
    const tabs = await Promise.all(tabIds.map((id) => browser.tabs.get(id)));
    const id = tabs[0].splitViewId;
    if (Number.isInteger(id) && id !== -1 && tabs.every((t) => t.splitViewId === id)) return;
    // The tabs must be next to each other, in the same window, to be split.
    if (tabs.some((t) => t.windowId !== tabs[0].windowId)) return;
    // ...and in the same group (or none).
    const strays = tabs.filter((t) => t.groupId !== tabs[0].groupId).map((t) => t.id);
    if (strays.length) await setGroup(strays, tabs[0].groupId);
    for (let i = 1; i < tabs.length; i++) {
        const anchor = (await browser.tabs.get(tabIds[i - 1])).index;
        const here = (await browser.tabs.get(tabIds[i])).index;
        if (here !== anchor + 1) await browser.tabs.move(tabIds[i], { index: here < anchor ? anchor : anchor + 1 });
    }
    await browser.tabs.createSplit(tabIds);
}

// The tab a click on a box is for: the half clicked in a split view box, else its only tab.
function clickedTabId(e, tabContainer) {
    const half = e.target.closest("[data-tab-id]");
    return half ? parseInt(half.dataset.tabId, 10) : tabIdsOf(tabContainer)[0];
}


// ---------- Renaming groups ----------
// Each group header has a text field. Enter or clicking away saves, Escape
// cancels. The page doesn't redraw while the field has focus.

addEventListener("focusin", (e) => {
    if (!e.target.classList.contains("groupTitleInput")) return;
    editingTitle = true;
    // Let the mouse select text in the field instead of dragging the group.
    e.target.closest(".tabGroupHeader").draggable = false;
});

addEventListener("keydown", (e) => {
    if (!e.target.classList.contains("groupTitleInput")) return;
    if (e.key === "Enter") {
        e.target.blur();
    } else if (e.key === "Escape") {
        e.target.value = e.target.dataset.savedTitle;
        e.target.blur();
    }
});

addEventListener("focusout", async (e) => {
    const input = e.target;
    if (!input.classList.contains("groupTitleInput")) return;
    const groupHeader = input.closest(".tabGroupHeader");
    groupHeader.draggable = true;
    try {
        if (input.value !== input.dataset.savedTitle) {
            await browser.tabGroups.update(parseInt(groupHeader.dataset.groupId, 10), { title: input.value });
        }
    } catch (error) {
        console.error(error);
    } finally {
        editingTitle = false;
        renderPending = false;
        updateTabs();
    }
});


// ---------- Drag and drop ----------
// While dragging, only the page's own boxes move so the user sees where things
// will land. The browser's tabs are moved once, on drop. Tabs and groups can
// be dropped into any window's section.

function groupMembers(windowBox, groupId) {
    return [
        windowBox.querySelector(`.tabGroupHeader[data-group-id="${groupId}"]`),
        ...windowBox.querySelectorAll(`.tabContainer[data-group-id="${groupId}"]`),
    ].filter(Boolean);
}

addEventListener("dragstart", (e) => {
    // A touch drag is already under way (or the finger was already moving):
    // don't let the browser's long-press drag start a second one.
    if (touch && touch.started) { e.preventDefault(); return; }
    touch = null;
    const el = e.target.closest && e.target.closest(".tabContainer, .tabGroupHeader");
    if (!el) return;
    hideContextMenu();
    // From a touch long press, measure movement from where the finger went down.
    const fromTouch = pressIsHeld();
    nativeDragStart = fromTouch
        ? { x: press.x, y: press.y, fromTouch, synced: false, moved: false, stalePoint: lastDragPoint }
        : { x: e.clientX, y: e.clientY, fromTouch, synced: true, moved: true };
    const tabCount = beginDrag(el);
    e.dataTransfer.effectAllowed = "move";
    // Some browsers only start a drag that carries data. One fixed type: a new
    // type per tab made Windows register a new clipboard format for each,
    // which made drags fail now and then. The drag itself is tracked in
    // `drag`, which only exists on this page.
    e.dataTransfer.setData("application/x-tab-explorer", "");
    if (el.classList.contains("tabContainer")) setUngroupedDragImage(e, el, tabCount);
    // Fade the boxes once the browser has taken the drag image. They stay faded
    // wherever they are moved to, as a preview of where they'll end up. After a
    // touch long press, not until the finger moves (it may just be a hold).
    if (!fromTouch) setTimeout(fadeDragged, 0);
});

function fadeDragged() {
    if (drag) drag.unit.forEach((u) => u.style.opacity = "0.25");
}

// Set up the drag state for grabbing a tab or group header. Used by both mouse
// (native) and touch drags. Returns how many tabs are being carried.
function beginDrag(el) {
    const windowBox = el.parentElement;
    let groupId = parseInt(el.dataset.groupId, 10);
    let isGroup = el.classList.contains("tabGroupHeader");
    // Grabbing a ticked tab drags every ticked tab, in page order, pinned or not.
    const tabUnit = el.classList.contains("selected")
        ? [...document.querySelectorAll(".tabContainer.selected")]
        : [el];
    // The ticked tabs are exactly one whole group, or the grabbed tab is the
    // only tab of its group: move them as that group so they stay in it, the
    // same as dragging the group by its header.
    const wholeGroup = !isGroup && wholeGroupId(windowBox, tabUnit);
    if (wholeGroup !== false) {
        isGroup = true;
        groupId = wholeGroup;
    }
    // A mix of loose tabs and whole groups: the whole groups come along as
    // groups (header and all) and stay intact; the other tabs go where dropped.
    const keptTabs = new Set();
    let unit = tabUnit;
    if (!isGroup && tabUnit.length > 1) {
        const keptHeaders = [];
        for (const header of document.querySelectorAll(".tabGroupHeader")) {
            const members = groupMembers(header.parentElement, header.dataset.groupId).slice(1);
            if (members.length && members.every((m) => tabUnit.includes(m))) {
                keptHeaders.push(header);
                members.forEach((m) => keptTabs.add(m));
            }
        }
        if (keptHeaders.length) {
            // Headers go in front of their tabs: keep everything in page order.
            unit = [...document.querySelectorAll(".tabContainer, .tabGroupHeader")]
                .filter((b) => tabUnit.includes(b) || keptHeaders.includes(b));
        }
    }
    drag = {
        type: isGroup ? "group" : "tab",
        el,
        targetBox: windowBox,    // the window section it will be dropped into
        groupId,
        targetGroupId: groupId,  // which group a dragged tab should end up in
        unit: isGroup ? groupMembers(windowBox, groupId) : unit,
        keptTabs,                // dragged tabs whose whole group comes along; they keep that group
        dropped: false,
        needsEnforce: false,     // set when the boxes were moved and pinned order must be re-checked
        intent: null,            // what the boxes were last arranged for, so the same spot isn't redone
    };
    // Where every box was when the drag began, to put them back if the drag
    // leaves the page (see restoreDragOrigin).
    drag.origin = [...document.querySelectorAll(".windowBox")].map((box) => [box, [...box.children]]);
    dragging = true;
    return tabUnit.length;
}

// The pointer left the page or went over the menu bar, where letting go
// leaves the tabs where they are: show them back in their original places.
function restoreDragOrigin() {
    if (!drag || drag.intent === "origin") return;
    for (const [box, children] of drag.origin) box.append(...children);
    drag.intent = "origin";
    drag.targetBox = drag.el.parentElement;
    drag.targetGroupId = drag.groupId;
    drag.needsEnforce = false;
    restylePreview();
}

// Dropping into a collapsed window opens it, so the user can see where the
// tabs went (the next redraw keeps it open).
function openTargetWindow(d) {
    const section = d.targetBox && d.targetBox.closest(".windowSection");
    if (!section || section.open) return;
    section.open = true;
    collapsedWindows.delete(parseInt(section.dataset.windowId, 10));
}

// If tabs are every tab of one group in this window (and nothing else), the
// group's id; otherwise false.
function wholeGroupId(windowBox, tabs) {
    const groupId = parseInt(tabs[0].dataset.groupId, 10);
    if (groupId == -1) return false;
    if (!tabs.every((t) => t.parentElement === windowBox && parseInt(t.dataset.groupId, 10) === groupId)) return false;
    const members = windowBox.querySelectorAll(`.tabContainer[data-group-id="${groupId}"]`);
    return members.length === tabs.length ? groupId : false;
}

// Put the dragged tab or group at the very end of a window, outside any group.
function moveToEnd(box) {
    drag.targetBox = box;
    // Arranging for the same spot again would only undo the pinned-order fix-up
    // and redo it on the next event, making the boxes flicker.
    const intent = "end:" + box.dataset.windowId;
    if (drag.intent === intent) return;
    drag.intent = intent;
    if (drag.type === "tab") drag.targetGroupId = -1;
    box.append(...drag.unit);
    drag.needsEnforce = true;
}

// Pinned tabs can't be in a group, so a dragged pinned tab always ends up
// outside one, whatever group is being hovered.
function groupFor(el, targetGroupId) {
    if (el.classList.contains("pinned")) return -1;
    if (drag && drag.keptTabs.has(el)) return parseInt(el.dataset.groupId, 10);
    return targetGroupId;
}

// Pinned tabs always lead a window: no unpinned tab (or group) may sit in
// front of a pinned one, and no pinned tab behind an unpinned one. Called after
// the dragged boxes were dropped at the spot under the pointer. Whichever kind
// of dragged box belongs at that spot stays there; the other kind is moved to
// the edge of the pinned section (the end of it for pinned tabs, the start of
// what follows for the rest).
function enforcePinOrder(box) {
    const isPinned = (el) => el.classList.contains("pinned");
    const fixed = otherBoxes(box);
    const pinnedCount = fixed.filter(isPinned).length;
    const anchor = pinnedCount > 0 ? fixed[pinnedCount - 1] : null;
    const pinnedPart = drag.unit.filter(isPinned);
    const unpinnedPart = drag.unit.filter((el) => !isPinned(el));
    const spot = fixed.filter((f) => f.compareDocumentPosition(drag.unit[0]) & Node.DOCUMENT_POSITION_FOLLOWING).length;
    const placeAfterAnchor = (els) => {
        if (!els.length) return;
        if (anchor) anchor.after(...els);
        else box.prepend(...els);
    };
    if (spot < pinnedCount) placeAfterAnchor(unpinnedPart);        // dropped among the pinned tabs
    else if (spot > pinnedCount) placeAfterAnchor(pinnedPart);     // dropped after an unpinned tab
    else placeAfterAnchor([...pinnedPart, ...unpinnedPart]);       // dropped on the boundary
}

// The picture under the mouse while dragging a tab: a copy of the tab in the
// plain, ungrouped style, rendered off-screen just long enough for the browser
// to take its snapshot.
function setUngroupedDragImage(e, el, count) {
    const rect = el.getBoundingClientRect();
    const image = makeDragImage(el, count);
    image.style.position = "fixed";
    image.style.top = "-1000px";
    image.style.left = "0";
    document.body.appendChild(image);
    e.dataTransfer.setDragImage(image, Math.min(e.clientX - rect.left, image.offsetWidth), e.clientY - rect.top);
    setTimeout(() => image.remove(), 0);
}

function makeDragImage(el, count) {
    const image = el.cloneNode(true);
    image.removeAttribute("id");
    image.classList.remove("inTabGroup", "lastInGroup");
    image.style.opacity = "1";
    if (count > 1) {
        // Several ticked tabs: show how many are coming along.
        const badge = document.createElement("DIV");
        badge.className = "dragCountBadge";
        badge.textContent = count;
        image.appendChild(badge);
    }
    return image;
}

// Restyle every window's boxes so the faded preview looks exactly as it will
// after the drop: the dragged tab takes on (or loses) its new group's colour
// and edges, group ends are recomputed, and a group header with no tabs left
// is hidden.
function restylePreview() {
    const effectiveGroup = (tabEl) => drag.unit.includes(tabEl) ? groupFor(tabEl, drag.targetGroupId) : parseInt(tabEl.dataset.groupId, 10);
    for (const box of document.querySelectorAll(".windowBox")) {
        const colors = {};
        for (const header of box.querySelectorAll(".tabGroupHeader")) {
            colors[header.dataset.groupId] = groupColorClass(header);
        }
        for (const child of box.children) {
            let next = child.nextElementSibling;
            if (child.classList.contains("tabGroupHeader")) {
                const hasTabs = next && next.classList.contains("tabContainer") && effectiveGroup(next) == child.dataset.groupId;
                child.style.display = hasTabs ? "" : "none";
                continue;
            }
            if (!child.classList.contains("tabContainer")) continue;
            const g = effectiveGroup(child);
            // A tab dropped into a group in another window gets that window's
            // header colour. Leaving a group only drops inTabGroup: the colour
            // class stays but shows only on tabs inside a group (viewer.html).
            if (g != -1 && colors[g]) {
                const old = groupColorClass(child);
                if (old) child.classList.remove(old);
                child.classList.add(colors[g]);
            }
            child.classList.toggle("inTabGroup", g != -1);
            const nextInGroup = next && next.classList.contains("tabContainer") && effectiveGroup(next) == g;
            child.classList.toggle("lastInGroup", g != -1 && !nextInGroup);
        }
    }
}

addEventListener("dragover", onDragOver);

var lastDragPoint = null;  // where the previous drag was last seen (see onDragOver)

function onDragOver(e) {
    const stalePoint = nativeDragStart && nativeDragStart.stalePoint;
    if (nativeDragStart) lastDragPoint = { x: e.clientX, y: e.clientY };
    // A drag from a touch long press leaves everything where it is until the
    // finger has really moved, so a still finger doesn't nudge the tab aside.
    if (nativeDragStart && !nativeDragStart.moved) {
        e.preventDefault();
        const dist = Math.hypot(e.clientX - nativeDragStart.x, e.clientY - nativeDragStart.y);
        // On a real touchscreen Chrome's first drag events can carry an old
        // position (where the last drag ended), not the finger's. Acting on one
        // moved the tab away and back, landing it one place off. Ignore events
        // until one arrives near where the finger went down.
        const stale = stalePoint && e.clientX === stalePoint.x && e.clientY === stalePoint.y &&
            Math.hypot(stalePoint.x - nativeDragStart.x, stalePoint.y - nativeDragStart.y) >= HOLD_SLOP;
        if (stale) return;
        if (!nativeDragStart.synced) {
            if (dist < HOLD_SLOP * 3) nativeDragStart.synced = true;
            return;
        }
        if (dist < HOLD_SLOP) return;
        nativeDragStart.moved = true;
        fadeDragged();
    }
    handleDragOver(e);
    if (!drag) return;
    if (drag.needsEnforce) {
        drag.needsEnforce = false;
        enforcePinOrder(drag.targetBox);
    }
    if (drag.type === "tab") restylePreview();
}

function handleDragOver(e) {
    e.preventDefault();
    if (!drag) return;
    e.dataTransfer.dropEffect = "move";

    // Over the menu bar or the banner under it, letting go does nothing: show
    // the original places.
    if (e.target.closest("#menuBar, #accessBanner")) {
        restoreDragOrigin();
        return;
    }

    // Over a window's title (open or collapsed): drop at the end of that window.
    const summary = e.target.closest(".windowSection > summary");
    if (summary) {
        moveToEnd(summary.parentElement.querySelector(".windowBox"));
        return;
    }

    let target = e.target.closest(".tabContainer, .tabGroupHeader");
    // A window's tab area is only as wide as its tabs, so whitespace to the right
    // of a short row is in the window's section but not its box.
    const section = e.target.closest(".windowSection");
    let box = e.target.closest(".windowBox") || (section && section.querySelector(".windowBox"));
    if (box) drag.targetBox = box;
    else box = drag.targetBox;  // whitespace outside any section: use the last one hovered

    if (!target && isPastEnd(e, box)) {
        // Whitespace past the window's last box.
        moveToEnd(box);
        return;
    }
    let before;
    if (target) {
        if (drag.unit.includes(target)) return;
        const bounds = target.getBoundingClientRect();
        before = e.clientX < bounds.left + bounds.width / 2;
    } else {
        // In the gap between two boxes: insert between them.
        const gap = nearestOnRow(e, box);
        if (!gap) return;
        target = gap.target;
        before = gap.before;
    }
    const targetIsHeader = target.classList.contains("tabGroupHeader");
    const targetGroupId = parseInt(target.dataset.groupId, 10);

    if (drag.type === "tab") {
        // Left of a group header is outside the group; anywhere else takes the
        // group of the box being hovered (so the right half of a group's last
        // tab joins it, the left half of the next box leaves it).
        drag.targetGroupId = targetIsHeader && before ? -1 : targetGroupId;
    }
    // Dragging a whole group, or tabs that bring whole groups along: never drop
    // it inside another group (loose tabs can). The loose tabs then end up
    // outside any group too.
    const carriesGroups = drag.type === "group" || drag.keptTabs.size > 0;
    if (carriesGroups && targetGroupId != -1) {
        const members = groupMembers(box, targetGroupId);
        before = members.indexOf(target) < members.length / 2;
        target = before ? members[0] : members[members.length - 1];
        if (drag.type === "tab") drag.targetGroupId = -1;
    }
    // The same spot as last time: leave the boxes alone (see moveToEnd).
    const intent = (before ? "before:" : "after:") + target.id + ":" + drag.targetGroupId;
    if (drag.intent === intent) return;
    drag.intent = intent;
    drag.needsEnforce = true;
    if (before) target.before(...drag.unit);
    else target.after(...drag.unit);
}

// The tab and group boxes in a window section, minus whatever is being dragged.
function otherBoxes(box) {
    return [...box.querySelectorAll(".tabContainer, .tabGroupHeader")].filter((el) => !drag.unit.includes(el));
}

// True when the pointer is to the right of the window's last box (on its row)
// or below it, until the next window's section starts.
function isPastEnd(e, box) {
    const others = otherBoxes(box);
    if (!others.length) return true;  // empty (apart from what's being dragged)
    const last = others[others.length - 1].getBoundingClientRect();
    if (e.clientY > last.bottom) {
        const nextSection = box.closest(".windowSection").nextElementSibling;
        return !nextSection || e.clientY < nextSection.getBoundingClientRect().top;
    }
    return e.clientY >= last.top && e.clientX > last.right;
}

// For a pointer in whitespace, find the box on the same row just to its right
// (insert before it) or, failing that, just to its left (insert after it).
function nearestOnRow(e, box) {
    let right = null, rightX = Infinity, left = null, leftX = -Infinity;
    for (const el of otherBoxes(box)) {
        const r = el.getBoundingClientRect();
        if (e.clientY < r.top || e.clientY > r.bottom) continue;
        if (r.left >= e.clientX && r.left < rightX) { right = el; rightX = r.left; }
        if (r.right <= e.clientX && r.right > leftX) { left = el; leftX = r.right; }
    }
    if (right) return { target: right, before: true };
    if (left) return { target: left, before: false };
    return null;
}

// Leaving the browser window (relatedTarget is null only then) cancels the
// drop, so show the boxes back where they started.
addEventListener("dragleave", (e) => {
    if (drag && !e.relatedTarget) restoreDragOrigin();
});

addEventListener("drop", (e) => {
    if (!drag) return;
    e.preventDefault();
    if (endedAsLongPress()) return;  // dragend opens the menu
    drag.dropped = true;
    if (drag.intent === "origin") { finishDrag(); return; }  // over the menu bar: nothing moves
    commitDrop(drag)
        .catch((error) => console.error(error))
        .finally(finishDrag);
});

addEventListener("dragend", () => {
    if (!drag) return;
    drag.unit.forEach((u) => u.style.opacity = "");
    if (endedAsLongPress()) {
        finishDrag();
        openLongPressMenu();
        return;
    }
    if (!drag.dropped) finishDrag();  // drag was cancelled
});

function finishDrag() {
    nativeDragStart = null;
    drag = null;
    dragging = false;
    renderPending = false;
    updateTabs();  // redraw from the browser's real state
}

// ---------- Touch dragging ----------
// Browsers only start a native drag from touch after a long press; a quick
// swipe scrolls the page instead. The tab boxes have touch-action: pan-y, so a
// swipe that is mostly up or down still scrolls, while a swipe that starts
// sideways is handed to the page and starts dragging straight away. The drag
// then runs through the same code as a mouse drag (onDragOver, commitDrop),
// and can go in any direction once started. A long press still works too.

var touch = null;  // the finger currently down on a tab or group header

// Holding a finger on a tab and letting go without really moving opens the
// right-click menu. The browser turns a long press into a drag of its own, so
// that case is handled when its drag ends (see the "drop" and "dragend"
// handlers); if the drag never started, when the finger lifts.
const LONG_PRESS_MS = 400;
const HOLD_SLOP = 24;      // px a held finger may wander and still count as not moving
var press = null;          // { x, y, time, tabContainer, up } for the last touch on a tab
var longPressMenuAt = -Infinity;  // when a long press last opened the menu
var nativeDragStart = null;       // { x, y, fromTouch, moved } for a browser drag in progress

addEventListener("pointerdown", (e) => {
    press = null;
    if (e.pointerType !== "touch" || !e.isPrimary || drag) return;
    const tabContainer = e.target.closest(".tabContainer");
    if (!tabContainer || e.target.closest("button, input")) return;
    press = { x: e.clientX, y: e.clientY, time: performance.now(), tabContainer, up: false, wandered: false };
});
addEventListener("pointermove", (e) => {
    if (press && !press.up && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= HOLD_SLOP) press.wandered = true;
});
addEventListener("pointerup", (e) => {
    if (!press || press.up) return;
    press.up = true;
    // Held long enough without wandering, and the browser didn't start a drag.
    if (!press.wandered && !drag && !(touch && touch.started) &&
        performance.now() - press.time >= LONG_PRESS_MS &&
        Math.hypot(e.clientX - press.x, e.clientY - press.y) < HOLD_SLOP) {
        openLongPressMenu();
    }
});

// The finger is still down on the tab it pressed (the browser's drag fires
// pointercancel, not pointerup, so `up` stays false through it).
function pressIsHeld() {
    return press && !press.up && performance.now() - press.time < 10000;
}

function openLongPressMenu() {
    const p = press;
    press = null;
    if (!p || !p.tabContainer.isConnected) return;
    openContextMenu(p.tabContainer, p.x, p.y);
    longPressMenuAt = performance.now();
}

// A browser drag that began from a long press and ended without the finger
// really moving: open the menu instead of moving anything.
function endedAsLongPress() {
    return nativeDragStart && nativeDragStart.fromTouch && !nativeDragStart.moved;
}

const TOUCH_SLOP = 8;     // px the finger must move before it counts as a swipe
const EDGE_SCROLL = 48;   // px from the top/bottom edge where dragging scrolls the page

addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || !e.isPrimary || drag) return;
    const el = e.target.closest(".tabContainer, .tabGroupHeader");
    if (!el || !el.draggable) return;
    // Buttons and checkboxes keep their tap; a title being edited keeps its text.
    if (e.target.closest("button, input[type=checkbox], input:focus")) return;
    touch = { id: e.pointerId, el, x: e.clientX, y: e.clientY, started: false };
});

addEventListener("pointermove", (e) => {
    if (!touch || e.pointerId !== touch.id) return;
    if (!touch.started) {
        const dx = Math.abs(e.clientX - touch.x), dy = Math.abs(e.clientY - touch.y);
        if (Math.max(dx, dy) < TOUCH_SLOP) return;
        // Mostly vertical: the browser is scrolling, leave it alone.
        if (dy >= dx) { touch = null; return; }
        startTouchDrag(e);
    }
    touch.lastX = e.clientX;
    touch.lastY = e.clientY;
    moveTouchDrag();
});

addEventListener("pointerup", (e) => {
    if (!touch || e.pointerId !== touch.id) return;
    const t = touch;
    if (!t.started) { touch = null; return; }
    endTouchDrag();
    // The finger lifted over a tab: don't let that count as a tap on it.
    addEventListener("click", swallowClick, true);
    setTimeout(() => removeEventListener("click", swallowClick, true), 0);
    if (!drag) return;
    drag.dropped = true;
    if (drag.intent === "origin") { finishDrag(); return; }  // off the page or over the menu bar
    commitDrop(drag)
        .catch((error) => console.error(error))
        .finally(finishDrag);
});

addEventListener("pointercancel", (e) => {
    if (!touch || e.pointerId !== touch.id) return;
    const started = touch.started;
    endTouchDrag();
    if (started && drag) finishDrag();
});

function swallowClick(e) {
    e.stopPropagation();
    e.preventDefault();
}

function startTouchDrag(e) {
    const el = touch.el;
    touch.started = true;
    hideContextMenu();
    const tabCount = beginDrag(el);
    const rect = el.getBoundingClientRect();
    touch.offsetX = touch.x - rect.left;
    touch.offsetY = touch.y - rect.top;
    touch.image = makeDragImage(el, el.classList.contains("tabContainer") ? tabCount : 1);
    touch.image.classList.add("touchDragImage");
    touch.image.style.width = rect.width + "px";
    touch.image.style.height = rect.height + "px";
    touch.image.style.boxSizing = "border-box";
    document.body.appendChild(touch.image);
    drag.unit.forEach((u) => u.style.opacity = "0.25");
    // Keep getting this finger's moves even when it leaves the tab.
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* already released */ }
}

// Follow the finger: move the floating copy, rearrange the boxes under it,
// and scroll when the finger is near the top or bottom of the window.
function moveTouchDrag() {
    if (!touch || !touch.started || !drag) return;
    const x = touch.lastX, y = touch.lastY;
    touch.image.style.transform = `translate(${x - touch.offsetX}px, ${y - touch.offsetY}px)`;
    const target = document.elementFromPoint(x, y);
    if (!target) restoreDragOrigin();  // off the page
    else {
        onDragOver({
            target,
            clientX: x,
            clientY: y,
            preventDefault() {},
            dataTransfer: { dropEffect: "move" },
        });
    }
    let speed = 0;
    if (y < EDGE_SCROLL) speed = -(EDGE_SCROLL - y) / 3;
    else if (y > innerHeight - EDGE_SCROLL) speed = (y - (innerHeight - EDGE_SCROLL)) / 3;
    touch.scrollSpeed = speed;
    if (speed && !touch.scrollFrame) touch.scrollFrame = requestAnimationFrame(edgeScroll);
}

function edgeScroll() {
    if (!touch) return;
    touch.scrollFrame = 0;
    if (!touch.scrollSpeed) return;
    scrollBy(0, touch.scrollSpeed);
    moveTouchDrag();  // the page moved under the finger
}

function endTouchDrag() {
    if (touch && touch.image) touch.image.remove();
    if (touch && touch.scrollFrame) cancelAnimationFrame(touch.scrollFrame);
    if (drag) drag.unit.forEach((u) => u.style.opacity = "");
    touch = null;
}

// Move the browser's tabs to match the page. Edge separates a split view on
// some moves (into or out of a group, to another window) and not others, so
// after every drop each dragged split pair (on its own or inside a group) is
// checked and joined again if it came apart.
async function commitDrop(d) {
    openTargetWindow(d);
    const splits = d.unit.filter((el) => el.classList.contains("splitView")).map(tabIdsOf);
    try {
        await moveDroppedTabs(d);
    } finally {
        await keepSplitsTogether(splits);
    }
}

async function moveDroppedTabs(d) {
    const windowId = parseInt(d.targetBox.dataset.windowId, 10);
    const tabEls = [...d.targetBox.querySelectorAll(".tabContainer")];
    if (d.type === "group") {
        // Number of the window's tabs in front of the group = where it goes. A
        // split view box holds two tabs.
        const finalIndex = tabEls.slice(0, tabEls.indexOf(d.unit[1])).reduce((n, el) => n + tabIdsOf(el).length, 0);
        await moveGroup(d.groupId, windowId, finalIndex);
        return;
    }
    // The page's boxes now show the final order. Go through the moved tabs left
    // to right, putting each right after the tab in front of it on the page
    // (already in place by then), or in front of the next tab that isn't
    // moving. A whole group that came along is moved in one go, as a group.
    const all = [...d.targetBox.querySelectorAll(".tabContainer")];
    const moving = new Set(d.unit);
    // Mark them with their new group so later tabs anchor to earlier ones correctly.
    d.unit.forEach((u) => u.dataset.groupId = groupFor(u, d.targetGroupId));
    const movedGroups = new Set();
    for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (!moving.has(el)) continue;
        const prev = all[i - 1];
        if (d.keptTabs.has(el)) {
            const groupId = parseInt(el.dataset.groupId, 10);
            if (movedGroups.has(groupId)) continue;
            movedGroups.add(groupId);
            await moveGroupAfter(groupId, windowId, prev);
            continue;
        }
        const next = all.slice(i + 1).find((t) => !moving.has(t));
        await placeTab(tabIdsOf(el), windowId, groupFor(el, d.targetGroupId), prev, next);
    }
}

// Move a whole group so it starts right after the tab prevEl, or at the start
// of the window when there is none.
async function moveGroupAfter(groupId, windowId, prevEl) {
    const wanted = async () => prevEl ? (await browser.tabs.get(lastTabId(prevEl))).index + 1 : 0;
    let target = await wanted();
    const group = await browser.tabGroups.get(groupId);
    if (group.windowId === windowId && target === await firstTabIndex(groupId)) return;
    await browser.tabGroups.move(groupId, { windowId, index: target });
    // Browsers differ on how the index counts when moving a group to the right,
    // so check where it landed and correct once if needed.
    const first = await firstTabIndex(groupId);
    const want = await wanted();
    if (first !== want) {
        await browser.tabGroups.move(groupId, { index: target + (want - first) });
    }
}

async function moveGroup(groupId, windowId, finalIndex) {
    const group = await browser.tabGroups.get(groupId);
    if (group.windowId === windowId && finalIndex === await firstTabIndex(groupId)) return;
    await browser.tabGroups.move(groupId, { windowId, index: finalIndex });
    // Browsers differ on how the index counts when moving a group to the right,
    // so check where it landed and correct once if needed.
    const first = await firstTabIndex(groupId);
    if (first !== finalIndex) {
        await browser.tabGroups.move(groupId, { index: finalIndex + (finalIndex - first) });
    }
}

async function firstTabIndex(groupId) {
    const groupTabs = await browser.tabs.query({ groupId });
    return Math.min(...groupTabs.map((t) => t.index));
}

async function setGroup(tabIds, groupId) {
    tabIds = [].concat(tabIds);
    if (groupId == -1) await browser.tabs.ungroup(tabIds);
    else await browser.tabs.group({ groupId, tabIds });
}

// A box's first and last tab: the same tab, unless it's a split view.
const firstTabId = (el) => tabIdsOf(el)[0];
const lastTabId = (el) => tabIdsOf(el).at(-1);

// Move a tab (or both tabs of a split view, kept together and in order) next
// to its new neighbours, into the right window, and into (or out of) a group.
async function placeTab(tabIds, windowId, groupId, prevEl, nextEl) {
    const tabId = tabIds[0];
    const count = tabIds.length;
    const moveIds = count > 1 ? tabIds : tabId;
    let tab = await browser.tabs.get(tabId);
    if (tab.windowId !== windowId) {
        // Into another window first; the exact spot is fixed up below. A tab
        // can't be moved into the middle of a group, so when it's headed into a
        // group, put it just in front of that group and join it after.
        let index = -1;
        if (groupId != -1) index = await firstTabIndex(groupId);
        else if (nextEl) index = (await browser.tabs.get(firstTabId(nextEl))).index;
        else if (prevEl) index = (await browser.tabs.get(lastTabId(prevEl))).index + 1;
        const wasPinned = tab.pinned;
        await browser.tabs.move(moveIds, { windowId, index });
        tab = await browser.tabs.get(tabId);
        // The browser unpins a tab that moves to another window; pin it again.
        if (wasPinned && !tab.pinned) {
            await setPinned(tabIds, true);
            tab = await browser.tabs.get(tabId);
        }
    }
    if (tab.groupId != groupId) await setGroup(tabIds, groupId);

    // Anchor to a neighbour in the target group when there is one, so the tab
    // doesn't land on the group's edge and fall out of it.
    const prevGroup = prevEl ? parseInt(prevEl.dataset.groupId, 10) : null;
    const nextGroup = nextEl ? parseInt(nextEl.dataset.groupId, 10) : null;
    const useNext = nextEl && (nextGroup == groupId || !prevEl || prevGroup != groupId);

    tab = await browser.tabs.get(tabId);
    let index;
    if (useNext) {
        const n = (await browser.tabs.get(firstTabId(nextEl))).index;
        index = tab.index < n ? n - count : n;
    } else if (prevEl) {
        const p = (await browser.tabs.get(lastTabId(prevEl))).index;
        index = tab.index > p ? p + 1 : p + 1 - count;
    }
    if (index !== undefined && index !== tab.index) {
        await browser.tabs.move(moveIds, { index });
        if (count > 1) await settleSplit(tabIds, index, useNext ? nextEl : null, useNext ? null : prevEl);
    }

    // The browser may regroup a tab moved onto a group's edge; put it right.
    tab = await browser.tabs.get(tabId);
    if (tab.groupId != groupId) await setGroup(tabIds, groupId);
}

// Browsers differ on how the index counts when several tabs move to the right
// at once, so check where a split pair landed against its neighbour, correct
// once if needed, then make sure the second tab sits right after the first.
async function settleSplit(tabIds, index, nextEl, prevEl) {
    const first = (await browser.tabs.get(tabIds[0])).index;
    let want;
    if (nextEl) want = (await browser.tabs.get(firstTabId(nextEl))).index - tabIds.length;
    else if (prevEl) want = (await browser.tabs.get(lastTabId(prevEl))).index + 1;
    if (want !== undefined && first !== want) {
        await browser.tabs.move(tabIds, { index: index + (want - first) });
    }
    for (let i = 1; i < tabIds.length; i++) {
        const anchor = (await browser.tabs.get(tabIds[i - 1])).index;
        const here = (await browser.tabs.get(tabIds[i])).index;
        if (here !== anchor + 1) await browser.tabs.move(tabIds[i], { index: here < anchor ? anchor : anchor + 1 });
    }
}

updateTabs();
