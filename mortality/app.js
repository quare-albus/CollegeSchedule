(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const DB_NAME = "mortality-voice-excel";
  const DB_VERSION = 1;

  let dbPromise;
  let workbook = null;
  let workbookBytes = null;
  let activeSheet = "Sheet1";
  const DEFAULT_COLUMN_COUNT = 16;
  const defaultHeaders = () => [
    "Age (years)",
    "Sex",
    "Residence",
    "Date of admission (ddmmyyyy)",
    "Time of admission (hhmm)",
    "Date of death (ddmmyyyy)",
    "Time of death (hhmm)",
    "Admitting ward / department",
    "Mode of admission",
    "Presenting symptoms at admission – select all that apply",
    "Pre-existing comorbidities – select all that apply",
    "ICD-10 code – Immediate cause 1(a)",
    "ICD-10 code – Antecedent cause 1(b)",
    "ICD-10 code – Underlying cause 1(c)",
    "ICD-10 code – Other significant / contributory conditions 2",
    ""
  ];
  let headers = defaultHeaders();
  let rows = [Array(headers.length).fill("")];
  let activeRow = 0;
  let activeCol = 0;
  let sheetDrafts = {};
  let recognition = null;
  let listening = false;
  let manuallyStopped = false;
  let recognitionRunning = false;
  let restartTimer = null;
  let deferredInstall = null;
  let shiftKeyAlone = false;

  function openDB() {
    if (!("indexedDB" in window)) return Promise.resolve(null);
    if (!dbPromise) dbPromise = new Promise(resolve => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("drafts")) request.result.createObjectStore("drafts");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    return dbPromise;
  }

  function currentDraft() {
    return { headers: [...headers], rows: rows.map(row => [...row]), activeRow, activeCol };
  }

  async function saveDraft() {
    sheetDrafts[activeSheet] = currentDraft();
    $("saveStatus").textContent = "Saving draft…";
    const db = await openDB();
    if (!db) {
      try {
        localStorage.setItem("mortalityDraft", JSON.stringify({
          activeSheet, sheetDrafts, workbookBytes: null
        }));
        $("saveStatus").textContent = "Draft saved in this browser";
      } catch {
        $("saveStatus").textContent = "Draft storage unavailable";
      }
      return;
    }
    await new Promise(resolve => {
      const tx = db.transaction("drafts", "readwrite");
      tx.objectStore("drafts").put({
        activeSheet, sheetDrafts, workbookBytes
      }, "current");
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
    $("saveStatus").textContent = "Draft saved on this device";
  }

  async function restoreDraft() {
    const db = await openDB();
    let saved = null;
    if (db) {
      saved = await new Promise(resolve => {
        const request = db.transaction("drafts", "readonly").objectStore("drafts").get("current");
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => resolve(null);
      });
    } else {
      try { saved = JSON.parse(localStorage.getItem("mortalityDraft") || "null"); } catch {}
    }
    if (!saved) return;
    sheetDrafts = saved.sheetDrafts || {};
    activeSheet = saved.activeSheet || "Sheet1";
    workbookBytes = saved.workbookBytes || null;
    if (workbookBytes && window.XLSX) {
      try {
        workbook = XLSX.read(workbookBytes, { type: "array" });
        populateSheetSelector();
      } catch { workbook = null; }
    }
    const draft = sheetDrafts[activeSheet];
    if (draft) applyDraft(draft);
    else if (workbook) loadSheet(activeSheet);
    $("fileStatus").textContent = workbook ? "Recovered workbook and local draft." : "Recovered local draft.";
  }

  function applyDraft(draft) {
    headers = Array.isArray(draft.headers) && draft.headers.length ? [...draft.headers] : defaultHeaders();
    // Blank templates always start with the mortality data headings. Preserve real imported sheets.
    const hasNoEnteredData = Array.isArray(draft.rows) &&
      draft.rows.every(row => row.every(cell => String(cell ?? "") === ""));
    const isGenericBlankTemplate = headers.every((name, i) =>
      name === "" || name === "Column " + (i + 1)
    );
    if (hasNoEnteredData && isGenericBlankTemplate) headers = defaultHeaders();
    // Keep every worksheet at least 16 columns wide, including imported sheets and restored drafts.
    while (headers.length < DEFAULT_COLUMN_COUNT) headers.push("");
    rows = Array.isArray(draft.rows) && draft.rows.length
      ? draft.rows.map(row => headers.map((_, i) => row[i] ?? ""))
      : [Array(headers.length).fill("")];
    activeRow = Math.max(0, Math.min(draft.activeRow || 0, rows.length - 1));
    activeCol = Math.max(0, Math.min(draft.activeCol || 0, headers.length - 1));
    renderGrid();
  }

  function setMessage(message, error = false) {
    $("message").textContent = message;
    $("message").style.color = error ? "#ff9aa8" : "#8fe0b9";
  }

  function populateSheetSelector() {
    const select = $("sheetSelect");
    select.innerHTML = "";
    (workbook?.SheetNames || [activeSheet]).forEach(name => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    });
    select.value = activeSheet;
    select.disabled = !workbook;
  }

  function updateMeta() {
    $("sheetTitle").textContent = activeSheet;
    $("sheetMeta").textContent = headers.length + " columns · " + rows.length + " rows";
    $("rowCount").textContent = rows.length + (rows.length === 1 ? " row" : " rows");
    $("selectionLabel").textContent = cellLabel(activeRow, activeCol) + " selected";
  }

  function columnName(index) {
    let name = "";
    let n = index + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      name = String.fromCharCode(65 + rem) + name;
      n = Math.floor((n - 1) / 26);
    }
    return name;
  }

  function cellLabel(row, col) {
    return columnName(col) + (row + 1);
  }

  function renderGrid() {
    const head = $("dataGrid").querySelector("thead");
    const body = $("dataGrid").querySelector("tbody");
    head.replaceChildren();
    body.replaceChildren();

    const trHead = document.createElement("tr");
    const corner = document.createElement("th");
    corner.textContent = "#";
    trHead.appendChild(corner);

    headers.forEach((value, col) => {
      const th = document.createElement("th");
      const input = document.createElement("input");
      input.value = value;
      input.setAttribute("aria-label", "Column " + columnName(col) + " heading");
      input.addEventListener("input", () => {
        headers[col] = input.value;
        updateMeta();
        saveDraft();
      });
      th.appendChild(input);
      trHead.appendChild(th);
    });
    head.appendChild(trHead);

    rows.forEach((row, rowIndex) => {
      const tr = document.createElement("tr");
      const number = document.createElement("td");
      const numberLabel = document.createElement("span");
      numberLabel.className = "row-number";
      numberLabel.textContent = String(rowIndex + 1);
      number.appendChild(numberLabel);
      tr.appendChild(number);

      headers.forEach((_, colIndex) => {
        const td = document.createElement("td");
        const input = document.createElement("input");
        input.type = "text";
        input.value = row[colIndex] ?? "";
        input.dataset.row = String(rowIndex);
        input.dataset.col = String(colIndex);
        input.setAttribute("aria-label", cellLabel(rowIndex, colIndex));

        if (rowIndex === activeRow && colIndex === activeCol) input.classList.add("active-cell");

        input.addEventListener("focus", () => {
          activeRow = rowIndex;
          activeCol = colIndex;
          markActiveCell();
          updateMeta();
        });
        input.addEventListener("input", () => {
          rows[rowIndex][colIndex] = input.value;
          saveDraft();
        });
        input.addEventListener("keydown", event => {
          if (event.key === "Tab") {
            event.preventDefault();
            moveNextColumn();
          }
          if (event.key === "Enter") {
            event.preventDefault();
            moveNextRow();
          }
          if (event.key === "ArrowDown" && rowIndex < rows.length - 1) {
            event.preventDefault(); focusCell(rowIndex + 1, colIndex);
          }
          if (event.key === "ArrowUp" && rowIndex > 0) {
            event.preventDefault(); focusCell(rowIndex - 1, colIndex);
          }
        });
        td.appendChild(input);
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    updateMeta();
    markActiveCell();
  }

  function markActiveCell() {
    document.querySelectorAll("#dataGrid td input").forEach(input => {
      input.classList.toggle("active-cell",
        Number(input.dataset.row) === activeRow && Number(input.dataset.col) === activeCol);
    });
  }

  function focusCell(row, col) {
    activeRow = Math.max(0, Math.min(row, rows.length - 1));
    activeCol = Math.max(0, Math.min(col, headers.length - 1));
    markActiveCell();
    updateMeta();
    const input = document.querySelector(
      '#dataGrid td input[data-row="' + activeRow + '"][data-col="' + activeCol + '"]'
    );
    if (input) {
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    saveDraft();
  }

  function moveNextColumn() {
    let nextRow = activeRow;
    let nextCol = activeCol + 1;
    if (nextCol >= headers.length) {
      nextCol = 0;
      nextRow += 1;
    }
    if (nextRow >= rows.length) {
      rows.push(Array(headers.length).fill(""));
      renderGrid();
    }
    focusCell(nextRow, nextCol);
  }

  function moveNextRow() {
    const nextRow = activeRow + 1;
    if (nextRow >= rows.length) {
      rows.push(Array(headers.length).fill(""));
      renderGrid();
    }
    focusCell(nextRow, 0);
  }

  function addRow() {
    rows.push(Array(headers.length).fill(""));
    renderGrid();
    focusCell(rows.length - 1, 0);
  }

  function addColumn() {
    const next = headers.length + 1;
    headers.push("Column " + next);
    rows.forEach(row => row.push(""));
    renderGrid();
    focusCell(activeRow, headers.length - 1);
  }

  function worksheetToDraft(sheet) {
    const matrix = sheet ? XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false }) : [];
    if (!matrix.length) return { headers: defaultHeaders(), rows: [Array(DEFAULT_COLUMN_COUNT).fill("")], activeRow: 0, activeCol: 0 };
    const width = Math.max(DEFAULT_COLUMN_COUNT, 1, ...matrix.map(row => row.length));
    const importedHeaders = Array.from({ length: width }, (_, i) => {
      const value = matrix[0]?.[i];
      return value === undefined || value === "" ? "Column " + (i + 1) : String(value);
    });
    const dataRows = matrix.slice(1).map(row =>
      Array.from({ length: width }, (_, i) => row[i] === undefined ? "" : String(row[i]))
    );
    return { headers: importedHeaders, rows: dataRows.length ? dataRows : [Array(width).fill("")], activeRow: 0, activeCol: 0 };
  }

  async function importWorkbook(file) {
    if (!window.XLSX) {
      setMessage("Excel library has not loaded. Check your internet connection and reload.", true);
      return;
    }
    try {
      workbookBytes = await file.arrayBuffer();
      workbook = XLSX.read(workbookBytes, { type: "array", cellDates: true });
      sheetDrafts = {};
      activeSheet = workbook.SheetNames[0] || "Sheet1";
      populateSheetSelector();
      applyDraft(worksheetToDraft(workbook.Sheets[activeSheet]));
      $("fileStatus").textContent = file.name + " · " + workbook.SheetNames.length + " worksheet(s)";
      setMessage("Workbook imported. Dictation is ready.");
      await saveDraft();
    } catch (error) {
      console.error(error);
      setMessage("Could not open this file. Try a valid .xlsx, .xls or .csv file.", true);
    }
  }

  function loadSheet(name) {
    if (!workbook || !workbook.Sheets[name]) return;
    activeSheet = name;
    const draft = sheetDrafts[name] || worksheetToDraft(workbook.Sheets[name]);
    applyDraft(draft);
    $("sheetSelect").value = name;
    $("fileStatus").textContent = workbook.SheetNames.length + " worksheet(s) · " + name + " active";
    saveDraft();
  }

  function syncDraftsToWorkbook() {
    if (!workbook) {
      workbook = XLSX.utils.book_new();
      activeSheet = "Sheet1";
      workbook.SheetNames = [];
    }
    sheetDrafts[activeSheet] = currentDraft();
    Object.entries(sheetDrafts).forEach(([name, draft]) => {
      const sheet = XLSX.utils.aoa_to_sheet([draft.headers, ...draft.rows]);
      if (workbook.SheetNames.includes(name)) workbook.Sheets[name] = sheet;
      else XLSX.utils.book_append_sheet(workbook, sheet, name);
    });
    if (!workbook.SheetNames.length) {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([headers, ...rows]), activeSheet);
    }
  }

  function exportWorkbook() {
    if (!window.XLSX) {
      setMessage("Excel library did not load. Check your internet connection.", true);
      return;
    }
    try {
      syncDraftsToWorkbook();
      const output = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
      const blob = new Blob([output], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "Mortality_Records_" + new Date().toISOString().slice(0, 10) + ".xlsx";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setMessage("Excel exported. Verify the downloaded workbook before use.");
    } catch (error) {
      console.error(error);
      setMessage("Export failed. " + (error.message || ""), true);
    }
  }

  function appendText(text) {
    // Preserve exactly what the recognizer heard. Never add an automatic
    // separator between recognition results; say "space" when one is needed.
    if (!text) return;
    rows[activeRow][activeCol] = String(rows[activeRow][activeCol] ?? "") + text;
    const input = document.querySelector(
      '#dataGrid td input[data-row="' + activeRow + '"][data-col="' + activeCol + '"]'
    );
    if (input) input.value = rows[activeRow][activeCol];
    saveDraft();
  }

  const NUMBER_WORDS = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty",
    "sixty", "seventy", "eighty", "ninety", "hundred"
  ];
  const NUMBER_WORD_PATTERN = NUMBER_WORDS.join("|");

  function numberWordsToDigits(phrase) {
    const small = {
      zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
      seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
      thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
      eighteen: 18, nineteen: 19
    };
    const tens = {
      twenty: 20, thirty: 30, forty: 40, fifty: 50,
      sixty: 60, seventy: 70, eighty: 80, ninety: 90
    };
    const words = phrase.toLowerCase().replace(/-/g, " ").split(/\s+/).filter(Boolean);
    let total = 0;
    let current = 0;
    for (const word of words) {
      if (word === "and") continue;
      if (Object.prototype.hasOwnProperty.call(small, word)) current += small[word];
      else if (Object.prototype.hasOwnProperty.call(tens, word)) current += tens[word];
      else if (word === "hundred") current = (current || 1) * 100;
    }
    total += current;
    return String(total);
  }

  function convertSpokenNumbers(text) {
    const numberRun = new RegExp(
      "\\b(?:" + NUMBER_WORD_PATTERN + ")(?:[\\s-]+(?:(?:and)[\\s-]+)?(?:" +
      NUMBER_WORD_PATTERN + "))*\\b",
      "gi"
    );
    return text.replace(numberRun, phrase => numberWordsToDigits(phrase));
  }

  function processSpeech(transcript) {
    const text = transcript.trim();
    if (!text) return;
    $("transcript").textContent = text;

    // "tag" and "tap" are common speech-recognition substitutions for "tab".
    const commandReady = text.replace(/\b(tag|tap)\b/gi, "tab");
    // Convert spoken numbers while preserving ordinary words and spacing.
    const converted = convertSpokenNumbers(commandReady);
    const parts = converted.split(/(\b(?:tab|next|space)\b)/gi);
    for (const part of parts) {
      if (!part) continue;
      const command = part.toLowerCase();
      if (command === "tab") moveNextColumn();
      else if (command === "next") {
        moveNextRow();
        // Reset the browser speech session after each row transition.
        // onend will reconnect automatically while dictation remains enabled.
        if (listening && recognition && recognitionRunning) {
          try { recognition.stop(); } catch {}
        }
      }
      else if (command === "space") appendText(" ");
      else appendText(part);
    }
  }

  function updateMic(on) {
    listening = on;
    $("micButton").classList.toggle("listening", on);
    $("micSymbol").textContent = on ? "Ⅱ" : "●";
    $("micLabel").textContent = on ? "Pause dictation" : "Resume dictation";
    $("micSub").textContent = on ? "Tap to pause · tap again to resume" : "Paused · tap to resume";
    $("micButton").setAttribute("aria-label", on ? "Pause dictation" : "Resume dictation");
    $("micStatus").textContent = on ? "Listening…" : "Microphone off";
    $("liveDot").parentElement.classList.toggle("on", on);
  }

  function setupRecognition() {
    if (!SpeechRecognition) {
      $("micButton").disabled = true;
      $("micStatus").textContent = "Speech recognition is not supported here. Use Chrome on Android.";
      return;
    }
    recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.continuous = true;
    // Show interim recognition feedback, but only write final results into cells.
    // This avoids duplicate text when Chrome revises an in-progress phrase.
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      recognitionRunning = true;
      if (listening && !manuallyStopped) $("micStatus").textContent = "Listening for speech…";
    };
    recognition.onspeechstart = () => {
      if (listening) $("micStatus").textContent = "Speech detected · recognising…";
    };
    recognition.onspeechend = () => {
      if (listening) $("micStatus").textContent = "Processing speech…";
    };
    recognition.onresult = event => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const phrase = event.results[i][0].transcript;
        if (event.results[i].isFinal) processSpeech(phrase);
        else interim += phrase;
      }
      if (interim.trim()) {
        $("transcript").textContent = "Recognising: " + interim.trim();
        $("micStatus").textContent = "Speech detected · recognising…";
      } else if (listening) {
        $("micStatus").textContent = "Listening for speech…";
      }
    };
    recognition.onerror = event => {
      const messages = {
        "no-speech": "No speech detected · still listening",
        "aborted": "Recognition paused · reconnecting…",
        "audio-capture": "Microphone unavailable · check device input",
        "not-allowed": "Microphone permission denied",
        "service-not-allowed": "Speech service blocked by browser",
        "network": "Speech service network error · reconnecting…",
        "language-not-supported": "English (India) recognition unavailable"
      };
      const fatal = ["not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"];
      if (fatal.includes(event.error)) {
        listening = false;
        manuallyStopped = true;
        clearTimeout(restartTimer);
        updateMic(false);
      }
      $("micStatus").textContent = messages[event.error] || ("Speech error: " + event.error);
    };
    recognition.onend = () => {
      recognitionRunning = false;
      if (listening && !manuallyStopped) {
        $("micStatus").textContent = "Reconnecting speech recognition…";
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          if (listening && !manuallyStopped) {
            try { recognition.start(); }
            catch {
              $("micStatus").textContent = "Waiting to reconnect · tap Pause, then Resume if needed";
            }
          }
        }, 700);
      } else updateMic(false);
    };
  }

  function startDictation() {
    if (!recognition) setupRecognition();
    if (!recognition) return;
    manuallyStopped = false;
    listening = true;
    updateMic(true);
    // If the previous session is still closing, onend will start the new one.
    if (recognitionRunning) {
      $("micStatus").textContent = "Resuming after pause…";
      return;
    }
    try {
      recognition.start();
    } catch (error) {
      // InvalidStateError commonly means Chrome is still closing the previous session.
      // Keep the requested listening state; onend will retry when it is safe.
      $("micStatus").textContent = "Starting speech recognition…";
    }
  }

  function stopDictation() {
    manuallyStopped = true;
    listening = false;
    clearTimeout(restartTimer);
    try { recognition?.stop(); } catch {}
    updateMic(false);
  }

  $("fileInput").addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (file) importWorkbook(file);
    event.target.value = "";
  });
  $("sheetSelect").addEventListener("change", event => loadSheet(event.target.value));
  $("micButton").addEventListener("click", () => listening ? stopDictation() : startDictation());

  // Press and release Shift by itself to toggle dictation. If another key is
  // pressed while Shift is held (e.g. for capital letters), do not toggle.
  window.addEventListener("keydown", event => {
    if (event.key === "Shift" && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey) {
      shiftKeyAlone = true;
    } else if (event.key !== "Shift" && shiftKeyAlone) {
      shiftKeyAlone = false;
    }
  }, true);
  window.addEventListener("keyup", event => {
    if (event.key !== "Shift") return;
    const shouldToggle = shiftKeyAlone;
    shiftKeyAlone = false;
    if (shouldToggle) {
      if (listening) stopDictation();
      else startDictation();
    }
  }, true);
  window.addEventListener("blur", () => { shiftKeyAlone = false; });
  $("addRowButton").addEventListener("click", addRow);
  $("addColumnButton").addEventListener("click", addColumn);
  $("exportButton").addEventListener("click", exportWorkbook);
  $("newButton").addEventListener("click", () => {
    stopDictation();
    workbook = XLSX.utils.book_new();
    workbookBytes = null;
    sheetDrafts = {};
    activeSheet = "Sheet1";
    headers = defaultHeaders();
    rows = [Array(headers.length).fill("")];
    activeRow = 0;
    activeCol = 0;
    populateSheetSelector();
    $("sheetSelect").disabled = true;
    $("fileStatus").textContent = "New blank workbook";
    renderGrid();
    saveDraft();
    setMessage("Blank worksheet ready.");
  });

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredInstall = event;
    $("installButton").hidden = false;
  });
  $("installButton").addEventListener("click", async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice;
    deferredInstall = null;
    $("installButton").hidden = true;
  });

  async function init() {
    renderGrid();
    setupRecognition();
    await restoreDraft();
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Service worker", error));
    }
  }
  init();
})();