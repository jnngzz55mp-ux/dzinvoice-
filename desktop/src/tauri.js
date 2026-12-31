(function () {
  const tauri = window.__TAURI__;
  const internals = window.__TAURI_INTERNALS__;
  const invoke =
    (tauri && tauri.core && tauri.core.invoke) ||
    (internals && internals.invoke);
  if (!invoke) return;

  document.documentElement.setAttribute("data-tauri-desktop", "true");

  const allowedExternal = (url) =>
    /^https?:\/\/|^mailto:|^tel:/i.test(url);

  async function openDialog(options) {
    if (tauri && tauri.dialog && typeof tauri.dialog.open === "function") {
      return tauri.dialog.open(options);
    }
    return invoke("plugin:dialog|open", { options: options || {} });
  }

  async function saveDialog(options) {
    if (tauri && tauri.dialog && typeof tauri.dialog.save === "function") {
      return tauri.dialog.save(options);
    }
    return invoke("plugin:dialog|save", { options: options || {} });
  }

  async function openExternalUrl(url) {
    if (tauri && tauri.opener && typeof tauri.opener.openUrl === "function") {
      return tauri.opener.openUrl(url);
    }
    return invoke("plugin:opener|open_url", { url });
  }

  function extractPath(file) {
    if (!file) return null;
    if (typeof file === "string") return file;
    if (typeof file === "object" && typeof file.path === "string") return file.path;
    return null;
  }

  async function pickAndReadJson() {
    try {
      const selected = await openDialog({
        title: "استيراد نسخة احتياطية DzInvoice",
        multiple: false,
        filters: [{ name: "DzInvoice JSON", extensions: ["json"] }],
      });
      const path = extractPath(selected);
      if (!path) return { ok: false, canceled: true };
      const text = await invoke("read_selected_file", { path });
      return { ok: true, text };
    } catch (_) {
      return { ok: false };
    }
  }

  async function pickAndReadStock() {
    try {
      const selected = await openDialog({
        title: "استيراد المخزون",
        multiple: false,
        filters: [
          { name: "Excel / CSV", extensions: ["xlsx", "xlsm", "csv", "tsv", "txt"] },
        ],
      });
      const path = extractPath(selected);
      if (!path) return { ok: false, canceled: true };
      const result = await invoke("read_selected_binary", { path });
      return { ok: true, name: result.name, buffer: result.buffer };
    } catch (_) {
      return { ok: false };
    }
  }

  async function saveText(payload) {
    try {
      const selected = await saveDialog({
        title: payload.title || "حفظ",
        defaultPath: payload.defaultName,
        filters: payload.filters || [{ name: "File", extensions: ["txt"] }],
      });
      const path = extractPath(selected);
      if (!path) return { ok: false, canceled: true };
      await invoke("write_selected_file", { path, content: payload.content });
      return { ok: true };
    } catch (_) {
      return { ok: false };
    }
  }

  async function triggerPrint() {
    try {
      await invoke("print_current");
      return { ok: true };
    } catch (_) {
      try {
        window.print();
        return { ok: true };
      } catch (__) {
        return { ok: false };
      }
    }
  }

  async function printLabelsHtml(html) {
    if (typeof html !== "string" || !html.trim()) return { ok: false };
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const rawStyles = Array.from(parsed.querySelectorAll("style"))
      .map((s) => s.textContent || "")
      .join("\n");

    const pageRules = [];
    const printBodyStyles = rawStyles.replace(/@page\s*\{[^}]*\}/gi, (match) => {
      pageRules.push(match);
      return "";
    });

    const prevMount = document.getElementById("dz-print-labels");
    if (prevMount) prevMount.remove();
    const prevStyle = document.getElementById("dz-print-labels-style");
    if (prevStyle) prevStyle.remove();

    const styleEl = document.createElement("style");
    styleEl.id = "dz-print-labels-style";
    styleEl.textContent =
      "#dz-print-labels { display: none; }\n" +
      pageRules.join("\n") +
      "\n@media print {\n" +
      "  body.dz-printing-labels > *:not(#dz-print-labels) { display: none !important; }\n" +
      "  body.dz-printing-labels > #dz-print-labels { display: block !important; background: #fff !important; }\n" +
      printBodyStyles +
      "\n}";

    const mount = document.createElement("div");
    mount.id = "dz-print-labels";
    mount.dir = parsed.documentElement.getAttribute("dir") || document.documentElement.dir || "rtl";
    mount.innerHTML = parsed.body ? parsed.body.innerHTML : html;

    document.head.appendChild(styleEl);
    document.body.appendChild(mount);
    document.body.classList.add("dz-printing-labels");

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.body.classList.remove("dz-printing-labels");
      mount.remove();
      styleEl.remove();
    };

    window.addEventListener("afterprint", cleanup, { once: true });
    setTimeout(cleanup, 60000);

    try {
      return await triggerPrint();
    } catch (_) {
      cleanup();
      return { ok: false };
    }
  }

  window.dzDesktop = Object.freeze({
    storageRead: async () => {
      try {
        const data = await invoke("storage_read");
        return { ok: true, data: data === undefined ? null : data };
      } catch (_) {
        return { ok: false, data: null };
      }
    },
    storageWrite: async (data) => {
      try {
        await invoke("storage_write", { data });
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    },
    storageBackup: async (data) => {
      try {
        await invoke("storage_backup", { data });
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    },
    storageRestore: async () => {
      try {
        const data = await invoke("storage_restore");
        return { ok: true, data: data === undefined ? null : data };
      } catch (_) {
        return { ok: false, data: null };
      }
    },
    storageWipe: async () => {
      try {
        await invoke("storage_wipe");
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    },
    dialogExportBackup: (payload) =>
      saveText({
        title: "تصدير نسخة احتياطية",
        defaultName: payload.defaultName,
        content: payload.content,
        filters: [{ name: "JSON", extensions: ["json"] }],
      }),
    dialogExportCsv: (payload) =>
      saveText({
        title: "تصدير مبيعات Excel",
        defaultName: payload.defaultName,
        content: payload.content,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      }),
    dialogImportJson: pickAndReadJson,
    dialogImportStock: pickAndReadStock,
    dialogSaveTemplate: (payload) =>
      saveText({
        title: "حفظ قالب المخزون",
        defaultName: payload.defaultName,
        content: payload.content,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      }),
    openExternal: async (url) => {
      if (typeof url !== "string" || !allowedExternal(url)) return { ok: false };
      try {
        await openExternalUrl(url);
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    },
    print: triggerPrint,
    printToPdf: printLabelsHtml,
    platform: navigator.platform,
  });

  document.addEventListener("click", (event) => {
    const link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!link) return;
    const href = link.getAttribute("href") || "";
    if (!allowedExternal(href)) return;
    event.preventDefault();
    window.dzDesktop.openExternal(href);
  });

  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => event.preventDefault());
})();
