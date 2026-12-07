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
var lastCheckedTabId = null;  // anchor for shift-click range selection

browser.tabs.getCurrent((tab) => { thisTabsID = tab.id });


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
    const thisWindowId = currentTab ? currentTab.windowId : null;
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

    const groupsById = new Map(tabGroups.map((g) => [g.id, g]));
    const tabsByWindow = new Map();
    for (const tab of tabs) {
        if (!tabsByWindow.has(tab.windowId)) tabsByWindow.set(tab.windowId, []);
        tabsByWindow.get(tab.windowId).push(tab);
    }

    // Tab indexes are per window, so each window gets its own section, shown
    // as a collapsible <details>. The window this page is in comes first.
    const sections = [];
    let windowNumber = 0;
    for (const [windowId, windowTabs] of tabsByWindow) {
        windowNumber++;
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
        summary.textContent = "Window " + windowNumber + (windowId === thisWindowId ? " (This Window)" : "");
        section.appendChild(summary);

        const windowBox = document.createElement("DIV");
        windowBox.className = "windowBox";
        windowBox.dataset.windowId = windowId;
        for (let i = 0; i < windowTabs.length; i++) {
            const tab = windowTabs[i];
            const prev = windowTabs[i - 1];
            const next = windowTabs[i + 1];
            const group = tab.groupId != -1 ? groupsById.get(tab.groupId) : null;
            if (group && (!prev || prev.groupId != tab.groupId)) {
                windowBox.appendChild(createGroupHeader(group));
            }
            const isLastInGroup = !next || next.groupId != tab.groupId;
            windowBox.appendChild(createTabContainer(tab, group, isLastInGroup, previews));
        }
        section.appendChild(windowBox);
        if (windowId === thisWindowId) sections.unshift(section);
        else sections.push(section);
    }
    document.getElementById("boxOfTabs").replaceChildren(...sections);
    document.body.classList.toggle("anySelected", selectedTabs.size > 0);
    syncGroupCheckboxes();
}

function createGroupHeader(group) {
    const groupHeader = document.createElement("DIV");
    groupHeader.className = "tabGroupHeader";
    groupHeader.id = "group-" + group.id;
    groupHeader.dataset.groupId = group.id;
    groupHeader.draggable = true;
    groupHeader.style.backgroundColor = group.color;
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
    tabContainer.classList.add("tabContainer");
    tabContainer.dataset.groupId = tab.groupId;
    tabContainer.draggable = true;
    if (tab.pinned) tabContainer.classList.add("pinned");
    if (group) {
        tabContainer.style.backgroundColor = group.color;
        tabContainer.classList.add("inTabGroup");
        if (isLastInGroup) tabContainer.classList.add("lastInGroup");
    } else {
        tabContainer.style.backgroundColor = "lightgrey";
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
    const favicon = document.createElement("IMG");
    if (tab.favIconUrl) favicon.src = tab.favIconUrl;
    // Extension pages (this one included) usually have no favicon of their own.
    else if (/^(chrome|moz)-extension:\/\//.test(tab.url || "")) favicon.src = "assets/puzzle.svg";
    favicon.className = "favicon";
    tabHeader.appendChild(favicon);
    const tabTitle = document.createElement("SPAN");
    tabTitle.textContent = tab.title;
    tabTitle.className = "tabTitle";
    if (tab.pinned) {
        // Before the title, so it doesn't sit under the close button.
        const pinButton = document.createElement("BUTTON");
        pinButton.className = "pinButton";
        pinButton.setAttribute("aria-label", "Unpin");  // icon comes from CSS
        pinButton.title = "Pinned. Click to unpin";
        tabHeader.appendChild(pinButton);
    }
    tabHeader.appendChild(tabTitle);
    tabContainer.appendChild(tabHeader);

    const tabPreviewContainer = document.createElement("DIV");
    tabPreviewContainer.className = "tabPreviewContainer";
    const tabPreview = document.createElement("IMG");
    tabPreview.width = 128;
    tabPreview.height = 72;
    const previewData = previews[tab.id];
    if (previewData) tabPreview.src = previewData;
    tabPreviewContainer.appendChild(tabPreview);
    tabContainer.appendChild(tabPreviewContainer);

    const closeButton = document.createElement("BUTTON");
    closeButton.className = "closeTabButton";
    closeButton.setAttribute("aria-label", "Close");  // icon comes from CSS
    tabHeader.appendChild(closeButton);  // in line with the title
    return tabContainer;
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
    if ("groupId" in changeInfo || "title" in changeInfo || "favIconUrl" in changeInfo || "pinned" in changeInfo) {
        scheduleRender();
    }
});
browser.tabGroups.onCreated.addListener(scheduleRender);

// When this Tab Explorer tab is moved to another window, bring that window to the front.
browser.tabs.onAttached.addListener((tabId, attachInfo) => {
    if (tabId === thisTabsID) {
        browser.windows.update(attachInfo.newWindowId, { focused: true });
        browser.tabs.update(tabId, { active: true });
    }
});
browser.tabGroups.onUpdated.addListener(scheduleRender);
browser.tabGroups.onRemoved.addListener(scheduleRender);
browser.tabGroups.onMoved.addListener(scheduleRender);

browser.runtime.onMessage.addListener(async (message) => {
    if (message.previewUpdated) {
        const tabPreview = document.createElement("IMG");
        tabPreview.width = 128;
        tabPreview.height = 72;
        tabPreview.src = (await browser.storage.session.get(message.previewUpdated.toString()))[message.previewUpdated];
        const container = document.getElementById(message.previewUpdated);
        if (container) container.getElementsByClassName("tabPreviewContainer")[0].replaceChildren(tabPreview);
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
    const tabId = parseInt(tabContainer.id, 10);
    if (selected) selectedTabs.add(tabId);
    else selectedTabs.delete(tabId);
    tabContainer.classList.toggle("selected", selected);
    tabContainer.querySelector(".selectCheckbox").checked = selected;
}

// A plain click ticks or unticks one tab. Shift-click applies the clicked box's
// new state to every tab between it and the last box clicked, in page order.
function onCheckboxClick(e, tabContainer) {
    const checked = e.target.checked;
    const tabId = parseInt(tabContainer.id, 10);
    const anchor = lastCheckedTabId !== null ? document.getElementById(lastCheckedTabId) : null;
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
    const tabContainer = e.target.closest(".tabContainer");
    hideContextMenu();
    if (!tabContainer) return;  // keep the browser's own menu elsewhere
    e.preventDefault();

    const targets = tabContainer.classList.contains("selected")
        ? [...document.querySelectorAll(".tabContainer.selected")]
        : [tabContainer];
    const tabIds = targets.map((t) => parseInt(t.id, 10));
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
    addItem((allPinned ? "Unpin " : "Pin ") + plural, async () => {
        // Unpin from the last one back so the tabs keep their order.
        const ordered = allPinned ? [...tabIds].reverse() : tabIds;
        for (const id of ordered) await browser.tabs.update(id, { pinned: !allPinned });
    });
    addItem("Close " + plural, () => browser.tabs.remove(tabIds));
    document.body.appendChild(menu);

    // Open at the pointer, but keep it inside the window.
    const x = Math.min(e.clientX, innerWidth - menu.offsetWidth - 4);
    const y = Math.min(e.clientY, innerHeight - menu.offsetHeight - 4);
    menu.style.left = Math.max(0, x) + "px";
    menu.style.top = Math.max(0, y) + "px";
});

addEventListener("mousedown", (e) => {
    if (!e.target.closest("#contextMenu")) hideContextMenu();
});
addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideContextMenu();
});
addEventListener("blur", hideContextMenu);
addEventListener("scroll", hideContextMenu, true);


// ---------- Clicks ----------

addEventListener("click", async (e) => {
    if (e.target.id === "closePageButton") {
        // Close this Tab Explorer tab.
        const current = await browser.tabs.getCurrent();
        browser.tabs.remove(current.id);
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
            browser.tabs.update(parseInt(targetContainer.id, 10), { pinned: false });
        } else if (e.target.classList.contains("closeTabButton")) {
            browser.tabs.remove(parseInt(targetContainer.id, 10));
        } else {
            browser.tabs.update(parseInt(targetContainer.id, 10), { active: true });
            // A tab in another window: bring that window to the front too.
            const windowId = parseInt(targetContainer.closest(".windowBox").dataset.windowId, 10);
            browser.windows.update(windowId, { focused: true });
        }
    }
});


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
    const el = e.target.closest && e.target.closest(".tabContainer, .tabGroupHeader");
    if (!el) return;
    const windowBox = el.parentElement;
    const groupId = parseInt(el.dataset.groupId, 10);
    const isGroup = el.classList.contains("tabGroupHeader");
    // Grabbing a ticked tab drags every ticked tab, in page order, pinned or not.
    const tabUnit = el.classList.contains("selected")
        ? [...document.querySelectorAll(".tabContainer.selected")]
        : [el];
    drag = {
        type: isGroup ? "group" : "tab",
        el,
        targetBox: windowBox,    // the window section it will be dropped into
        groupId,
        targetGroupId: groupId,  // which group a dragged tab should end up in
        unit: isGroup ? groupMembers(windowBox, groupId) : tabUnit,
        dropped: false,
        needsEnforce: false,     // set when the boxes were moved and pinned order must be re-checked
        intent: null,            // what the boxes were last arranged for, so the same spot isn't redone
    };
    dragging = true;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(thisTabsID.toString(), "Passport or not, data ain't crossing this window's border.");
    if (!isGroup) setUngroupedDragImage(e, el, tabUnit.length);
    // Fade the boxes once the browser has taken the drag image. They stay faded
    // wherever they are moved to, as a preview of where they'll end up.
    setTimeout(() => {
        if (drag) drag.unit.forEach((u) => u.style.opacity = "0.25");
    }, 0);
});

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
    return el.classList.contains("pinned") ? -1 : targetGroupId;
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
    const image = el.cloneNode(true);
    image.removeAttribute("id");
    image.classList.remove("inTabGroup", "lastInGroup");
    image.style.backgroundColor = "lightgrey";
    image.style.position = "fixed";
    image.style.top = "-1000px";
    image.style.left = "0";
    image.style.opacity = "1";
    if (count > 1) {
        // Several ticked tabs: show how many are coming along.
        const badge = document.createElement("DIV");
        badge.className = "dragCountBadge";
        badge.textContent = count;
        image.appendChild(badge);
    }
    document.body.appendChild(image);
    e.dataTransfer.setDragImage(image, Math.min(e.clientX - rect.left, image.offsetWidth), e.clientY - rect.top);
    setTimeout(() => image.remove(), 0);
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
            colors[header.dataset.groupId] = header.style.backgroundColor;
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
            // A tab dropped into a group in another window gets that window's header colour.
            const color = g != -1 ? (colors[g] || child.style.backgroundColor) : "lightgrey";
            child.style.backgroundColor = color;
            child.classList.toggle("inTabGroup", g != -1);
            const nextInGroup = next && next.classList.contains("tabContainer") && effectiveGroup(next) == g;
            child.classList.toggle("lastInGroup", g != -1 && !nextInGroup);
        }
    }
}

addEventListener("dragover", (e) => {
    handleDragOver(e);
    if (!drag) return;
    if (drag.needsEnforce) {
        drag.needsEnforce = false;
        enforcePinOrder(drag.targetBox);
    }
    if (drag.type === "tab") restylePreview();
});

function handleDragOver(e) {
    e.preventDefault();
    if (!drag || !e.dataTransfer.types.includes(thisTabsID.toString())) return;
    e.dataTransfer.dropEffect = "move";

    // Passing over the menu bar leaves the boxes where they are.
    if (e.target.closest("#menuBar")) return;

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
    // Dragging a whole group: never drop it inside another group (tabs can).
    if (drag.type === "group" && targetGroupId != -1) {
        const members = groupMembers(box, targetGroupId);
        before = members.indexOf(target) < members.length / 2;
        target = before ? members[0] : members[members.length - 1];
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

addEventListener("drop", (e) => {
    if (!drag) return;
    e.preventDefault();
    drag.dropped = true;
    commitDrop(drag)
        .catch((error) => console.error(error))
        .finally(finishDrag);
});

addEventListener("dragend", () => {
    if (!drag) return;
    drag.unit.forEach((u) => u.style.opacity = "");
    if (!drag.dropped) finishDrag();  // drag was cancelled
});

function finishDrag() {
    drag = null;
    dragging = false;
    renderPending = false;
    updateTabs();  // redraw from the browser's real state
}

async function commitDrop(d) {
    const windowId = parseInt(d.targetBox.dataset.windowId, 10);
    const tabEls = [...d.targetBox.querySelectorAll(".tabContainer")];
    if (d.type === "group") {
        // Number of the window's tabs in front of the group = where it goes.
        const finalIndex = tabEls.indexOf(d.unit[1]);
        await moveGroup(d.groupId, windowId, finalIndex);
        return;
    }
    // The page's boxes now show the final order. Dragged tabs usually sit side
    // by side, but a mix of pinned and unpinned ones can end up in two runs,
    // one in the pinned section and one after it. Each run is placed next to
    // its nearest neighbours that aren't being moved, the first tab of the run
    // there and each following one right after the one before it.
    const all = [...d.targetBox.querySelectorAll(".tabContainer")];
    const moving = new Set(d.unit);
    const runs = [];
    let run = null;
    for (const el of all) {
        if (!moving.has(el)) { run = null; continue; }
        if (!run) { run = []; runs.push(run); }
        run.push(el);
    }
    // Mark them with their new group so later tabs anchor to earlier ones correctly.
    d.unit.forEach((u) => u.dataset.groupId = groupFor(u, d.targetGroupId));
    for (const r of runs) {
        const before = [...all.slice(0, all.indexOf(r[0]))].reverse().find((el) => !moving.has(el));
        const after = all.slice(all.indexOf(r[r.length - 1]) + 1).find((el) => !moving.has(el));
        for (let k = 0; k < r.length; k++) {
            await placeTab(parseInt(r[k].id, 10), windowId, groupFor(r[k], d.targetGroupId), k === 0 ? before : r[k - 1], after);
        }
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

async function setGroup(tabId, groupId) {
    if (groupId == -1) await browser.tabs.ungroup(tabId);
    else await browser.tabs.group({ groupId, tabIds: [tabId] });
}

// Move a tab next to its new neighbours, into the right window, and into (or
// out of) a group.
async function placeTab(tabId, windowId, groupId, prevEl, nextEl) {
    let tab = await browser.tabs.get(tabId);
    if (tab.windowId !== windowId) {
        // Into another window first; the exact spot is fixed up below. A tab
        // can't be moved into the middle of a group, so when it's headed into a
        // group, put it just in front of that group and join it after.
        let index = -1;
        if (groupId != -1) index = await firstTabIndex(groupId);
        else if (nextEl) index = (await browser.tabs.get(parseInt(nextEl.id, 10))).index;
        else if (prevEl) index = (await browser.tabs.get(parseInt(prevEl.id, 10))).index + 1;
        const wasPinned = tab.pinned;
        await browser.tabs.move(tabId, { windowId, index });
        tab = await browser.tabs.get(tabId);
        // The browser unpins a tab that moves to another window; pin it again.
        if (wasPinned && !tab.pinned) {
            await browser.tabs.update(tabId, { pinned: true });
            tab = await browser.tabs.get(tabId);
        }
    }
    if (tab.groupId != groupId) await setGroup(tabId, groupId);

    // Anchor to a neighbour in the target group when there is one, so the tab
    // doesn't land on the group's edge and fall out of it.
    const prevGroup = prevEl ? parseInt(prevEl.dataset.groupId, 10) : null;
    const nextGroup = nextEl ? parseInt(nextEl.dataset.groupId, 10) : null;
    const useNext = nextEl && (nextGroup == groupId || !prevEl || prevGroup != groupId);

    tab = await browser.tabs.get(tabId);
    let index;
    if (useNext) {
        const n = (await browser.tabs.get(parseInt(nextEl.id, 10))).index;
        index = tab.index < n ? n - 1 : n;
    } else if (prevEl) {
        const p = (await browser.tabs.get(parseInt(prevEl.id, 10))).index;
        index = tab.index > p ? p + 1 : p;
    }
    if (index !== undefined && index !== tab.index) {
        await browser.tabs.move(tabId, { index });
    }

    // The browser may regroup a tab moved onto a group's edge; put it right.
    tab = await browser.tabs.get(tabId);
    if (tab.groupId != groupId) await setGroup(tabId, groupId);
}

updateTabs();
