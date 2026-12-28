/*
 * JUST:DJ — bpm.js
 * Microphone, display and record list for bpm.html. The tempo detection
 * itself is in bpm-engine.js. Audio is analysed on the device and is never
 * recorded or sent anywhere.
 */
(function () {
  "use strict";

  var STORE = "justdj-bpm-records";
  var $ = function (id) {
    return document.getElementById(id);
  };
  var els = {
    listen: $("listen"), bpm: $("bpm"), status: $("status"), tool: $("tool"),
    level: $("level"), half: $("half"), double: $("double"), form: $("save-form"),
    artist: $("artist"), title: $("title"), save: $("save"), cancel: $("cancel"),
    bpmField: $("bpm-field"), recordBpm: $("record-bpm"),
    list: $("list"), empty: $("empty"), search: $("search"), sort: $("sort"),
    count: $("count"), csv: $("csv"), importButton: $("import"), importFile: $("import-file"), notice: $("notice"), noticeText: $("notice-text"),
    undo: $("undo")
  };

  /* Set when running as the phone app (see bpm-app/), not on the website. */
  var native = window.Capacitor && window.Capacitor.isNativePlatform() ? window.Capacitor.Plugins : null;
  if (native) els.csv.textContent = "Share list (CSV)";

  /* ---------- Listening ---------- */
  var session = null; // { ctx, stream, engine, node, lock }
  var starting = false;
  var reading = null; // { bpm, locked } as detected, before x2 or ÷2
  var factor = 1;
  var finished = false; // the reading belongs to a record that has ended

  function range() {
    var parts = document.querySelector('input[name="style"]:checked').value.split("-");
    return { min: Number(parts[0]), max: Number(parts[1]) };
  }

  function shownBpm() {
    return reading ? reading.bpm * factor : null;
  }

  function setStatus(text) {
    if (els.status.textContent !== text) els.status.textContent = text;
  }

  function render() {
    var bpm = shownBpm();
    els.bpm.textContent = bpm ? bpm.toFixed(1) : "0.0";
    els.tool.classList.toggle("is-locked", !!(reading && reading.locked));
    els.half.disabled = els.double.disabled = !bpm;
    renderSaveButton();
    if (!session) return;
    var engine = session.engine;
    if (reading && finished) {
      setStatus("Record finished. Ready for the next one.");
    } else if (reading && reading.locked) {
      setStatus("Got it. This is the BPM.");
    } else if (reading) {
      setStatus("Nearly there. Checking the beat…");
    } else if (engine.level < 0.0005) {
      setStatus("Listening. Play a record near the microphone.");
    } else if (engine.result.seconds < 12) {
      setStatus("Listening for the beat…");
    } else {
      setStatus("No clear beat yet. Move closer to the speaker or turn it up.");
    }
  }

  function onSamples(samples) {
    if (!session) return;
    var engine = session.engine;
    var ended = engine.push(samples);
    var result = engine.result;
    if (ended && reading) {
      finished = true;
      if (!reading.locked) reading = null;
    }
    /* A finished record's BPM stays up until the next one is certain. */
    if (result.bpm && (!finished || result.locked)) {
      if (finished) factor = 1;
      finished = false;
      reading = { bpm: result.bpm, locked: result.locked };
    } else if (!result.bpm && !finished) {
      reading = null;
      factor = 1;
    }
    /* While a name is typed, keep refining its BPM only if the same record is playing. */
    if (held && !finished && reading && reading.locked && Math.abs(shownBpm() / held - 1) < 0.01) {
      held = shownBpm();
    }
    var db = 20 * Math.log10(engine.level + 1e-7);
    els.level.style.transform = "scaleX(" + Math.min(1, Math.max(0, (db + 70) / 60)) + ")";
    render();
  }

  function micError(error) {
    var name = error && error.name;
    if (name === "NotAllowedError" || name === "SecurityError") {
      if (native) {
        return "The microphone is blocked. Allow it for Vinyl BPM in your phone's app settings, then try again.";
      }
      return "The microphone is blocked. Allow it for this site in your browser settings, then try again.";
    }
    if (name === "NotFoundError") return "No microphone was found on this device.";
    if (name === "NotReadableError") return "Another app is using the microphone. Close it, then try again.";
    return "The microphone could not start. Reload the page and try again.";
  }

  function keepAwake() {
    if (native) {
      native.KeepAwake.keepAwake().catch(function () {});
      return;
    }
    if (!session || !navigator.wakeLock || document.visibilityState !== "visible") return;
    var owner = session;
    navigator.wakeLock.request("screen").then(
      function (lock) {
        if (session === owner) owner.lock = lock;
        else lock.release();
      },
      function () {}
    );
  }

  async function start() {
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus("This browser cannot use the microphone here. Open the page over https in Chrome or Safari.");
      return;
    }
    starting = true;
    els.listen.disabled = true;
    setStatus(native ? "Allow the microphone when asked." : "Allow the microphone when your browser asks.");
    var ctx = new AudioCtx(); // created inside the click, as iPhones require
    var stream = null;
    try {
      ctx.resume();
      /* Phone "voice" processing strips music out, so ask for it off. */
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
      var source = ctx.createMediaStreamSource(stream);
      var node;
      if (ctx.audioWorklet) {
        await ctx.audioWorklet.addModule("js/bpm-worklet.js");
        node = new AudioWorkletNode(ctx, "bpm-tap");
        node.port.onmessage = function (event) {
          onSamples(event.data);
        };
      } else {
        node = ctx.createScriptProcessor(2048, 1, 1);
        node.onaudioprocess = function (event) {
          onSamples(event.inputBuffer.getChannelData(0));
        };
      }
      source.connect(node);
      node.connect(ctx.destination); // outputs silence; keeps the graph running
      if (ctx.state !== "running") await ctx.resume();
      reading = null;
      factor = 1;
      finished = false;
      session = {
        ctx: ctx, stream: stream, source: source, node: node,
        engine: new BpmEngine(ctx.sampleRate, range())
      };
      stream.getAudioTracks()[0].addEventListener("ended", function () {
        if (session && session.stream === stream) {
          stop("The microphone was disconnected. Start again when it is back.");
        }
      });
      els.tool.classList.add("is-listening");
      els.listen.textContent = "Stop listening";
      keepAwake();
      render();
    } catch (error) {
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      ctx.close();
      setStatus(micError(error));
    }
    starting = false;
    els.listen.disabled = false;
  }

  function stop(message) {
    var old = session;
    session = null;
    old.stream.getTracks().forEach(function (t) { t.stop(); });
    old.ctx.close();
    if (old.lock) old.lock.release();
    if (native) native.KeepAwake.allowSleep().catch(function () {});
    els.tool.classList.remove("is-listening");
    els.level.style.transform = "scaleX(0)";
    els.listen.textContent = "Start listening";
    render();
    setStatus(message || "Stopped.");
  }

  els.listen.addEventListener("click", function () {
    if (starting) return;
    if (session) stop();
    else start();
  });
  document.addEventListener("visibilitychange", function () {
    if (native && session && document.visibilityState === "hidden") {
      stop("Stopped because you left the app. Start again when you are ready.");
      return;
    }
    if (!session || document.visibilityState !== "visible") return;
    if (session.ctx.state !== "running") session.ctx.resume();
    keepAwake();
  });
  els.half.addEventListener("click", function () {
    factor /= 2;
    render();
  });
  els.double.addEventListener("click", function () {
    factor *= 2;
    render();
  });
  document.querySelectorAll('input[name="style"]').forEach(function (input) {
    input.addEventListener("change", function () {
      if (!session) return;
      var r = range();
      factor = 1;
      if (!finished) reading = null;
      session.engine.setRange(r.min, r.max);
      render();
    });
  });

  /* ---------- Record list ---------- */
  var records = [];
  var editing = null; // id of the record being edited
  var held = null; // BPM kept while a name is typed, in case the next record starts
  var removed = null;

  function load() {
    try {
      var saved = JSON.parse(localStorage.getItem(STORE));
      return Array.isArray(saved) ? saved : [];
    } catch (e) {
      return [];
    }
  }

  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify(records));
      return true;
    } catch (e) {
      return false;
    }
  }

  function notify(text, canUndo) {
    els.noticeText.textContent = text;
    els.undo.hidden = !canUndo;
    els.notice.hidden = false;
  }

  function saveBpm() {
    return held || (reading && reading.locked ? shownBpm() : null);
  }

  function renderSaveButton() {
    var text = "Save record";
    var disabled = false;
    if (editing) {
      text = "Save changes";
    } else {
      var bpm = saveBpm();
      disabled = !bpm;
      if (bpm) text = "Save at " + bpm.toFixed(1) + " BPM";
    }
    if (els.save.textContent !== text) els.save.textContent = text;
    els.save.disabled = disabled;
  }

  function onType() {
    if (editing) return;
    var typed = els.artist.value.trim() || els.title.value.trim();
    if (!typed) held = null;
    else if (!held && reading && reading.locked) held = shownBpm();
    renderSaveButton();
  }
  els.artist.addEventListener("input", onType);
  els.title.addEventListener("input", onType);

  function endEdit() {
    editing = null;
    held = null;
    els.form.reset();
    els.bpmField.hidden = els.cancel.hidden = true;
    els.recordBpm.required = false;
    renderSaveButton();
  }

  els.form.addEventListener("submit", function (event) {
    event.preventDefault();
    var artist = els.artist.value.trim();
    var title = els.title.value.trim();
    if (!artist && !title) {
      notify("Add an artist or a title first.");
      els.artist.focus();
      return;
    }
    if (editing) {
      var record = records.find(function (r) { return r.id === editing; });
      if (record) {
        record.artist = artist;
        record.title = title;
        record.bpm = Math.round(Number(els.recordBpm.value) * 10) / 10;
      }
    } else {
      var bpm = saveBpm();
      if (!bpm) return;
      records.push({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        artist: artist, title: title, bpm: Math.round(bpm * 10) / 10,
        added: new Date().toISOString()
      });
    }
    var ok = persist();
    notify(ok ? "Saved " + (title || artist) + "."
      : "This browser is blocking storage, so the list will be lost when you close the page. Download it first.");
    endEdit();
    renderList();
  });
  els.cancel.addEventListener("click", endEdit);

  function visibleRecords() {
    var query = els.search.value.trim().toLowerCase();
    var sort = els.sort.value;
    return records
      .filter(function (r) {
        return (r.artist + " " + r.title + " " + r.bpm.toFixed(1)).toLowerCase().includes(query);
      })
      .sort(function (a, b) {
        if (sort === "newest") return a.added < b.added ? 1 : -1;
        if (sort === "artist") return (a.artist || a.title).localeCompare(b.artist || b.title);
        return a.bpm - b.bpm;
      });
  }

  function button(label, name, action) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.setAttribute("aria-label", label + " " + name);
    b.addEventListener("click", action);
    return b;
  }

  function renderList() {
    var shown = visibleRecords();
    els.list.replaceChildren.apply(els.list, shown.map(function (r) {
      var name = [r.artist, r.title].filter(Boolean).join(" – ");
      var li = document.createElement("li");
      var bpm = document.createElement("strong");
      bpm.textContent = r.bpm.toFixed(1);
      var label = document.createElement("span");
      label.className = "record-name";
      label.textContent = r.title || r.artist;
      if (r.title && r.artist) {
        var artist = document.createElement("small");
        artist.textContent = r.artist;
        label.append(artist);
      }
      li.append(bpm, label,
        button("Edit", name, function () {
          editing = r.id;
          held = null;
          els.artist.value = r.artist;
          els.title.value = r.title;
          els.recordBpm.value = r.bpm.toFixed(1);
          els.recordBpm.required = true;
          els.bpmField.hidden = els.cancel.hidden = false;
          renderSaveButton();
          els.artist.focus();
        }),
        button("Delete", name, function () {
          removed = r;
          records = records.filter(function (x) { return x !== r; });
          if (editing === r.id) endEdit();
          persist();
          notify("Deleted " + name + ".", true);
          renderList();
        }));
      return li;
    }));
    els.count.textContent = records.length === 1 ? "1 record" : records.length + " records";
    els.empty.hidden = shown.length > 0;
    els.empty.textContent = records.length
      ? "No records match that search."
      : "Nothing saved yet. Records you save are listed here by BPM.";
    els.csv.disabled = !records.length;
  }

  els.undo.addEventListener("click", function () {
    if (!removed) return;
    records.push(removed);
    removed = null;
    persist();
    els.notice.hidden = true;
    renderList();
  });
  els.search.addEventListener("input", renderList);
  els.sort.addEventListener("change", renderList);

  els.csv.addEventListener("click", function () {
    var cell = function (value) {
      var text = String(value);
      if (/^[=+\-@]/.test(text)) text = "'" + text; // stop spreadsheets running it
      return '"' + text.replace(/"/g, '""') + '"';
    };
    var rows = [["Artist", "Title", "BPM", "Added"]].concat(
      visibleRecords().map(function (r) {
        return [r.artist, r.title, r.bpm.toFixed(1), r.added.slice(0, 10)];
      }));
    var text = "\ufeff" + rows.map(function (row) { return row.map(cell).join(","); }).join("\r\n");
    if (native) {
      shareCsv(text);
      return;
    }
    var link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    link.download = "vinyl-bpm.csv";
    link.click();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
  });

  /* Apps cannot download files, so offer the phone's share sheet instead. */
  async function shareCsv(text) {
    try {
      var file = await native.Filesystem.writeFile({
        path: "vinyl-bpm.csv", data: text, directory: "CACHE", encoding: "utf8"
      });
      await native.Share.share({ title: "Vinyl BPM list", files: [file.uri] });
    } catch (error) {
      if (!/cancel/i.test(error && error.message)) notify("The list could not be shared. Try again.");
    }
  }

  function parseCsv(text) {
    var rows = [[]];
    var cell = "";
    var quoted = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (quoted) {
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "," || c === "\n") {
        rows[rows.length - 1].push(cell);
        cell = "";
        if (c === "\n") rows.push([]);
      } else if (c !== "\r") cell += c;
    }
    rows[rows.length - 1].push(cell);
    return rows;
  }

  function importRecords(text) {
    var rows = parseCsv(text.replace(/^\ufeff/, ""));
    var heads = rows.shift().map(function (h) { return h.trim().toLowerCase(); });
    var col = { artist: heads.indexOf("artist"), title: heads.indexOf("title"), bpm: heads.indexOf("bpm"), added: heads.indexOf("added") };
    if (col.bpm < 0 || (col.artist < 0 && col.title < 0)) {
      notify("That file is not a Vinyl BPM list. Choose a CSV with Artist, Title and BPM columns.");
      return;
    }
    var key = function (r) { return JSON.stringify([r.artist.toLowerCase(), r.title.toLowerCase(), r.bpm]); };
    var known = new Set(records.map(key));
    var added = 0;
    rows.forEach(function (row) {
      var get = function (name) {
        return (row[col[name]] || "").trim().replace(/^'(?=[=+\-@])/, "");
      };
      var date = new Date(get("added"));
      var record = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        artist: get("artist"), title: get("title"), bpm: Math.round(Number(get("bpm")) * 10) / 10,
        added: (isNaN(date) ? new Date() : date).toISOString()
      };
      if (!(record.bpm > 0) || (!record.artist && !record.title) || known.has(key(record))) return;
      known.add(key(record));
      records.push(record);
      added++;
    });
    var ok = persist();
    notify(!ok ? "This device is blocking storage, so the list could not be kept."
      : added ? "Added " + added + (added === 1 ? " record." : " records.")
      : "Nothing new in that file. Your list already has those records.");
    renderList();
  }

  els.importButton.addEventListener("click", function () { els.importFile.click(); });
  els.importFile.addEventListener("change", function () {
    var file = els.importFile.files[0];
    if (!file) return;
    file.text().then(importRecords, function () {
      notify("That file could not be read. Try again.");
    }).then(function () { els.importFile.value = ""; });
  });

  records = load();
  render();
  renderList();
})();
