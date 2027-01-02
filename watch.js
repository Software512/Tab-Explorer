// ---------- Page watcher ----------
// Runs in every web page and tells background.js when the page looks different, so
// it can take a new preview. It only says that something changed, never what.

(() => {
    const SETTLE_TIME = 1000;      // let a change finish before reporting it
    const REPORT_INTERVAL = 5000;  // for pages that never stop changing
    var reportTimer;
    var lastReport = 0;
    var changedWhileHidden = false;

    function pageChanged() {
        if (document.hidden) {
            changedWhileHidden = true;
            return;
        }
        if (reportTimer) return;
        const wait = Math.max(SETTLE_TIME, lastReport + REPORT_INTERVAL - Date.now());
        reportTimer = setTimeout(report, wait);
    }

    function report() {
        reportTimer = undefined;
        if (document.hidden) {
            changedWhileHidden = true;
            return;
        }
        lastReport = Date.now();
        try {
            browser.runtime.sendMessage({ pageChanged: true }).catch(() => { /* not listening */ });
        } catch {
            // The extension was reloaded or removed, which leaves this copy behind.
            stop.abort();
            observer.disconnect();
        }
    }

    const observer = new MutationObserver(pageChanged);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

    // Things that change the picture without changing the page's elements. Scrolling
    // and loading don't bubble, hence the capturing listeners.
    const stop = new AbortController();
    const options = { capture: true, passive: true, signal: stop.signal };
    for (const type of ["scroll", "input", "load", "resize"]) addEventListener(type, pageChanged, options);

    document.addEventListener("visibilitychange", () => {
        if (document.hidden || !changedWhileHidden) return;
        changedWhileHidden = false;
        pageChanged();
    }, options);
})();
