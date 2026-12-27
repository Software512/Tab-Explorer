// ---------- Overview ----------
// The page's first view: instead of every tab at once, it shows stacks. A tab
// group is a stack; loose tabs are stacked by site, and sites with only one tab
// share the "Other" stack (see buildStacks). Above them are a row of pinned tabs and the tabs used
// most recently. Clicking a stack shows the tabs in it.
// "All tabs" is the grid drawn by viewer.js, which also does the shared work:
// fetching the tabs, the right-click menu, pinning, zoom and favicons.

var view = "overview";        // "overview" or "all"
var openStack = null;         // key of the stack being shown, or null for all stacks
var windowFilter = null;      // id of the only window to show, or null for all
var overviewScroll = 0;       // where the page was scrolled when a stack was opened

const FAN_COUNT = 3;          // previews shown on a stack


// ---------- Sites ----------

// Which site a tab belongs to: { key, name }. A website is its address (the host
// name), and has no name yet: siteName() finds one from its tabs.
function siteOf(tab) {
    let url;
    try { url = new URL(tab.url || tab.pendingUrl); } catch { return { key: "browser", name: "Browser pages" }; }
    if (url.protocol === "file:") return { key: "file", name: "Local files" };
    if (/^(chrome|moz)-extension:$/.test(url.protocol)) return { key: "extension", name: "Extension pages" };
    if (!/^https?:$/.test(url.protocol)) return { key: "browser", name: "Browser pages" };
    // The usual prefixes for another version of the same site don't count.
    return { key: url.host.replace(/^(www|m|mobile|old)\.(?=[^.]+\.)/, ""), name: null };
}

// A site's name as its own page titles write it: the "Example" in "Some page -
// Example" for example.com, or "Example Mail" for mail.example.com. It has to
// match the address; when no title has one that does, the address is the name.
function siteName(host, tabs) {
    const labels = new Set(host.split(".").slice(0, -1).filter((label) => label.length > 2));
    const matches = (part) => {
        const words = part.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
        const joined = words.join("");  // "Two Words" is often twowords.com
        return words.length > 0 && (labels.has(joined) || joined === host.replace(/[^\p{L}\p{N}]/gu, "")
            || words.every((word) => labels.has(word)));
    };
    for (const tab of tabs) {
        const parts = (tab.title || "").split(/\s[-\u2013\u2014|\u00b7\u2022:]\s|:\s/);
        const name = parts.reverse().find(matches);
        if (name) return name.trim();
    }
    return host;
}


// ---------- Stacks ----------

// Tab groups first, in tab order, then sites from most tabs to fewest, then
// "Other", for sites with one tab. If only one tab would be in there, it gets a
// stack named after its site instead. The stack being looked at stays as it is
// down to its last tab, so closing tabs in it doesn't suddenly leave it.
function buildStacks(tabs, groupsById) {
    const groups = new Map(), sites = new Map(), other = [];
    for (const tab of tabs) {
        const group = groupsById.get(tab.groupId);
        if (group) {
            const key = "group:" + group.id;
            if (!groups.has(key)) groups.set(key, { key, kind: "group", name: group.title || "Unnamed group", color: group.color, tabs: [] });
            groups.get(key).tabs.push(tab);
        } else {
            const site = siteOf(tab);
            const key = "site:" + site.key;
            if (!sites.has(key)) sites.set(key, { key, kind: "site", name: site.name, host: site.key, tabs: [] });
            sites.get(key).tabs.push(tab);
        }
    }
    const isSingle = (stack) => stack.tabs.length < 2 && stack.key !== openStack;
    const singles = [...sites.values()].filter(isSingle).length;
    const useOther = singles > 1 || openStack === "other";
    const siteStacks = [];
    for (const stack of sites.values()) {
        if (useOther && isSingle(stack)) { other.push(...stack.tabs); continue; }
        stack.name = stack.name || siteName(stack.host, stack.tabs);
        siteStacks.push(stack);
    }
    // Two addresses with the same name: show the addresses, to tell them apart.
    const names = siteStacks.map((stack) => stack.name);
    for (const stack of siteStacks) {
        if (names.filter((name) => name === stack.name).length > 1) stack.name = stack.host;
    }
    siteStacks.sort((a, b) => b.tabs.length - a.tabs.length);
    const stacks = [...groups.values(), ...siteStacks];
    if (other.length) stacks.push({ key: "other", kind: "other", name: "Other", tabs: other });
    for (const stack of stacks) stack.tabs.sort((a, b) => b.pinned - a.pinned);  // pinned ones lead
    return stacks;
}

// The last tabs switched to: as many as the settings say, and without pinned
// ones (they have their own row) unless the settings include them.
// Browsers before Chromium 121 don't report lastAccessed; the row is hidden there.
function recentTabs(tabs) {
    const recent = [];
    const candidates = tabs.filter((t) => t.lastAccessed && (settings.recentPinned || !t.pinned));
    for (const tab of candidates.sort((a, b) => b.lastAccessed - a.lastAccessed)) {
        if (recent.length >= settings.recentCount) break;
        // The two sides of a split view open together: one card is enough.
        if (isSplit(tab) && recent.some((t) => t.splitViewId === tab.splitViewId)) continue;
        recent.push(tab);
    }
    return recent;
}

function isSplit(tab) {
    return Number.isInteger(tab.splitViewId) && tab.splitViewId !== -1;
}

function timeAgo(time) {
    const minutes = Math.floor((Date.now() - time) / 60000);
    if (minutes < 1) return "Just now";
    if (minutes < 60) return minutes + " min ago";
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + " hr ago";
    const days = Math.floor(hours / 24);
    return days === 1 ? "Yesterday" : days + " days ago";
}

function countTabs(n) {
    return n + (n === 1 ? " tab" : " tabs");
}


// ---------- Rendering ----------

function setView(newView) {
    view = newView;
    openStack = null;
    hideContextMenu();
    renderView();
    scrollTo(0, 0);
}

function showStack(key) {
    const from = openStack;
    if (!from) overviewScroll = scrollY;
    openStack = key;
    hideContextMenu();
    renderView();
    scrollTo(0, key ? 0 : overviewScroll);
    // Keep keyboard users in place: on the way back, or on the stack they left.
    focusKey(key ? "back" : "stack:" + from);
}

function setWindowFilter(windowId) {
    windowFilter = windowId;
    document.getElementById("pinnedRow").scrollLeft = 0;
    renderView();
}

function focusKey(key) {
    const el = document.querySelector(`#overview [data-key="${CSS.escape(key)}"]`);
    if (el) el.focus({ preventScroll: true });
}

function renderOverview({ tabs, tabGroups, previews, currentTab, windowNumbers }) {
    // This page's own tab is left out: there is nothing to switch to.
    const everything = tabs.filter((t) => !currentTab || t.id !== currentTab.id)
        .sort((a, b) => windowNumbers.get(a.windowId) - windowNumbers.get(b.windowId) || a.index - b.index);
    const thisWindowId = currentTab ? currentTab.windowId : null;
    const windowIds = [...new Set(everything.map((t) => t.windowId))]
        .sort((a, b) => (b === thisWindowId) - (a === thisWindowId));
    const windowName = (id) => id === thisWindowId ? "This window" : "Window " + windowNumbers.get(id);

    if (windowIds.length < 2 || !windowIds.includes(windowFilter)) windowFilter = null;
    const inWindow = (id) => everything.filter((t) => id === null || t.windowId === id);
    const shown = inWindow(windowFilter);
    const context = { tabsById: new Map(tabs.map((t) => [t.id, t])), splits: splitPairs(tabs), previews };
    const groupsById = new Map(tabGroups.map((g) => [g.id, g]));
    const stacks = buildStacks(shown, groupsById);
    const stack = stacks.find((s) => s.key === openStack);
    if (!stack) openStack = null;

    // Inside a stack, only offer the windows that have tabs in it.
    renderWindowFilter(stack
        ? windowIds.filter((id) => buildStacks(inWindow(id), groupsById).some((s) => s.key === openStack))
        : windowIds, windowName);

    const focused = document.activeElement && document.activeElement.dataset.key;
    document.getElementById("stackList").hidden = !!stack;
    document.getElementById("stackView").hidden = !stack;
    if (stack) {
        renderStack(stack, windowIds, windowName, context);
    } else {
        const pinned = shown.filter((t) => t.pinned);
        document.getElementById("pinnedSection").hidden = !pinned.length;
        document.getElementById("pinnedRow").replaceChildren(...pinned.map((t) => createChip(t, context)));

        const recent = recentTabs(shown);
        document.getElementById("recentSection").hidden = !recent.length;
        // With only a few recent tabs, keep room for up to five, so the cards don't grow.
        document.getElementById("recentRow").style.setProperty("--columns", Math.max(recent.length, Math.min(settings.recentCount, 5)));
        document.getElementById("recentRow").replaceChildren(...recent.map((t) => {
            const elsewhere = windowFilter === null && t.windowId !== thisWindowId;
            return createCard(t, context, "recent", timeAgo(t.lastAccessed) + (elsewhere ? ", " + windowName(t.windowId) : ""));
        }));

        document.getElementById("stacksTitle").textContent = stacks.length
            ? countTabs(shown.length) + " in " + stacks.length + (stacks.length === 1 ? " stack" : " stacks")
            : "No other tabs are open";
        document.getElementById("stackGrid").replaceChildren(...stacks.map((s) => createStack(s, context)));
        updatePinnedEnds();
    }
    // Redrawing replaced the focused button: focus its successor.
    if (focused) focusKey(focused);
}

function renderWindowFilter(windowIds, windowName) {
    // With one window there is nothing to choose, unless a filter needs its reset button.
    document.getElementById("windowFilter").hidden = windowIds.length < 2 && windowFilter === null;
    document.getElementById("windowFilterReset").hidden = windowFilter === null;
    const select = document.getElementById("windowFilterSelect");
    const options = [["", "All windows"], ...windowIds.map((id) => [String(id), windowName(id)])];
    // Leave an unchanged list alone, so a redraw doesn't disturb it while open.
    if (JSON.stringify(options) !== JSON.stringify([...select.options].map((o) => [o.value, o.text]))) {
        select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    }
    select.value = windowFilter === null ? "" : String(windowFilter);
}

function renderStack(stack, windowIds, windowName, context) {
    const from = windowIds.filter((id) => stack.tabs.some((t) => t.windowId === id));
    const bar = document.getElementById("stackBar");
    setGroupColor(bar, stack.color);
    bar.querySelector(".stackIcon").replaceChildren(createStackIcon(stack));
    document.getElementById("stackName").textContent = stack.name;
    document.getElementById("stackDetail").textContent = countTabs(stack.tabs.length)
        + (from.length > 1 ? " in " + from.length + " windows" : "");
    // Window headings, only when the tabs come from more than one window.
    document.getElementById("stackTabs").replaceChildren(...from.flatMap((id) => {
        const tabs = stack.tabs.filter((t) => t.windowId === id);
        const grid = document.createElement("DIV");
        grid.className = "cardGrid";
        grid.append(...tabs.map((t) => createCard(t, context, "tab")));
        if (from.length < 2) return [grid];
        const heading = document.createElement("H2");
        heading.textContent = windowName(id);
        return [heading, grid];
    }));
}

function createStack(stack, context) {
    const button = document.createElement("BUTTON");
    button.className = "stack";
    button.dataset.key = "stack:" + stack.key;
    button.dataset.stack = stack.key;
    button.title = stack.name;
    setGroupColor(button, stack.color);

    // Up to three previews, the first tab's in front. Tabs that have a picture
    // are preferred over ones that don't.
    const fan = document.createElement("SPAN");
    fan.className = "fan";
    const pictured = [...stack.tabs].sort((a, b) => !!context.previews[b.id] - !!context.previews[a.id]);
    fan.append(...pictured.slice(0, FAN_COUNT).reverse().map((t) => createThumb(t, context.previews[t.id])));
    button.appendChild(fan);

    const label = document.createElement("SPAN");
    label.className = "stackLabel";
    const name = document.createElement("SPAN");
    name.className = "clip";
    name.textContent = stack.name;
    const count = document.createElement("SPAN");
    count.className = "stackCount";
    count.textContent = stack.tabs.length;
    count.setAttribute("aria-label", countTabs(stack.tabs.length));
    label.append(createStackIcon(stack), name, count);
    button.appendChild(label);
    return button;
}

// A site's favicon, or a dot: in the group's colour, or grey for "Other".
function createStackIcon(stack) {
    if (stack.kind === "site") return createFavicon(stack.tabs.find((t) => t.favIconUrl) || stack.tabs[0]);
    const dot = document.createElement("SPAN");
    dot.className = "groupDot";
    return dot;
}

// A tab's preview or, while it has none (not opened since the browser started,
// or a page that can't be captured), its favicon on a plain tile.
function createThumb(tab, src) {
    const thumb = document.createElement("SPAN");
    thumb.className = "thumb";
    thumb.dataset.previewId = tab.id;
    if (src) {
        const img = document.createElement("IMG");
        img.decoding = "sync";  // no blank frame when the page redraws
        img.src = src;
        img.alt = "";
        thumb.appendChild(img);
    } else {
        thumb.classList.add("noPreview");
        thumb.appendChild(createFavicon(tab));
    }
    return thumb;
}

// The split view pairs, as splitViewId -> tab ids from left to right.
function splitPairs(tabs) {
    const pairs = new Map();
    for (const tab of [...tabs].sort((a, b) => a.index - b.index)) {
        if (isSplit(tab)) pairs.set(tab.splitViewId, [...(pairs.get(tab.splitViewId) || []), tab.id]);
    }
    return pairs;
}

// Mark an element as showing a tab, in the same way as the boxes in viewer.js,
// so the right-click menu and pinning work on it. Each side of a split view has
// its own card here (the two can be from different sites): Close closes that
// side, while pinning takes both, since a split can't be half pinned.
function describeTab(el, tab, context) {
    const pair = isSplit(tab) ? context.splits.get(tab.splitViewId) : [tab.id];
    el.classList.add("overviewTab");
    el.classList.toggle("pinned", tab.pinned);
    el.dataset.tabId = tab.id;
    el.dataset.tabIds = pair.join(" ");
    el.dataset.windowId = tab.windowId;
    el.title = tabTooltip(tab);
    if (pair.length > 1) {
        el.classList.add("splitView", "splitHalf");
        const partner = context.tabsById.get(pair.find((id) => id !== tab.id));
        el.title += "\nIn split view with " + partner.title;
    }
}

function createTitle(tab) {
    const title = document.createElement("SPAN");
    title.className = "clip";
    title.textContent = tab.title;
    return title;
}

function createChip(tab, context) {
    const chip = document.createElement("BUTTON");
    chip.className = "chip";
    chip.dataset.key = "chip:" + tab.id;
    describeTab(chip, tab, context);
    chip.append(createFavicon(tab), createTitle(tab));
    return chip;
}

function createCard(tab, context, place, note) {
    const card = document.createElement("DIV");
    card.className = "card";
    describeTab(card, tab, context);

    const open = document.createElement("BUTTON");
    open.className = "cardOpen";
    open.dataset.key = place + ":" + tab.id;
    const label = document.createElement("SPAN");
    label.className = "cardLabel";
    label.append(createFavicon(tab), createTitle(tab));
    if (card.classList.contains("splitView")) {
        const mark = document.createElement("SPAN");
        mark.className = "splitMark";
        label.appendChild(mark);
    }
    open.append(createThumb(tab, context.previews[tab.id]), label);
    if (note) {
        const noteEl = document.createElement("SPAN");
        noteEl.className = "cardNote";
        noteEl.textContent = note;
        open.appendChild(noteEl);
    }

    // As in "All tabs": a pinned tab has the pin where the others have a close button.
    const corner = document.createElement("BUTTON");
    corner.className = "cardButton " + (tab.pinned ? "cardPin" : "cardClose");
    corner.dataset.key = place + "-button:" + tab.id;
    corner.setAttribute("aria-label", (tab.pinned ? "Unpin " : "Close ") + tab.title);
    corner.title = tab.pinned ? "Pinned. Click to unpin" + (card.classList.contains("splitView") ? " both tabs" : "") : "Close";
    card.append(open, corner);
    return card;
}

// A new preview arrived for a tab: swap it in without redrawing the rest.
function updateOverviewPreview(tabId, src) {
    for (const thumb of document.querySelectorAll(`#overview .thumb[data-preview-id="${tabId}"]`)) {
        thumb.replaceWith(createThumb({ id: tabId }, src));
    }
}


// ---------- Pinned row ----------
// The row scrolls sideways. An end with more tabs beyond it fades out and gets
// an arrow button (viewer.html), for mice without a sideways wheel.

function updatePinnedEnds() {
    const row = document.getElementById("pinnedRow");
    row.parentElement.classList.toggle("moreBefore", row.scrollLeft > 4);
    row.parentElement.classList.toggle("moreAfter", row.scrollLeft + row.clientWidth < row.scrollWidth - 4);
}

function scrollPinned(direction) {
    const row = document.getElementById("pinnedRow");
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollBy({ left: direction * row.clientWidth * 0.7, behavior: calm ? "auto" : "smooth" });
}

document.getElementById("pinnedRow").addEventListener("scroll", updatePinnedEnds);
new ResizeObserver(updatePinnedEnds).observe(document.getElementById("pinnedRow"));  // window size and zoom


// ---------- Clicks and keys ----------

async function onOverviewClick(e) {
    const button = e.target.closest("button");
    if (!button) return;
    const tab = button.closest(".overviewTab");
    if (button.id === "backButton") showStack(null);
    else if (button.id === "pinnedBack") scrollPinned(-1);
    else if (button.id === "pinnedForward") scrollPinned(1);
    else if (button.dataset.stack) showStack(button.dataset.stack);
    else if (button.classList.contains("cardPin")) await setPinned(tabIdsOf(tab), false);
    else if (button.classList.contains("cardClose")) await browser.tabs.remove(Number(tab.dataset.tabId));
    else if (tab) switchToTab(Number(tab.dataset.tabId), Number(tab.dataset.windowId));
}

document.getElementById("overviewButton").addEventListener("click", () => setView("overview"));
document.getElementById("allTabsButton").addEventListener("click", () => setView("all"));
document.getElementById("windowFilterSelect").addEventListener("change", (e) => {
    setWindowFilter(e.target.value === "" ? null : Number(e.target.value));
});
document.getElementById("windowFilterReset").addEventListener("click", () => {
    setWindowFilter(null);
    document.getElementById("windowFilterSelect").focus();  // the reset button is gone now
});

// Escape leaves a stack, unless it is closing the right-click menu or the
// dropdown. (Capture: this runs before viewer.js removes the menu.)
addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || view !== "overview" || !openStack) return;
    if (e.target.closest("select") || document.getElementById("contextMenu")) return;
    showStack(null);
}, true);


// ---------- Live updates ----------
// viewer.js redraws when tabs change. Recent also depends on which tabs were
// switched to, and its times go stale while this page is in the background.

browser.tabs.onActivated.addListener(({ tabId }) => {
    if (view === "overview" && tabId !== thisTabsID) scheduleRender();
});
addEventListener("visibilitychange", () => {
    if (view === "overview" && !document.hidden) scheduleRender();
});
