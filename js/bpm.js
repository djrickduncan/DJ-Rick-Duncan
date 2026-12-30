/*
 * JUST:DJ — bpm.js
 * Microphone, display and record crate for bpm.html. The tempo detection
 * itself is in bpm-engine.js. Audio is analysed on the device and is never
 * recorded or sent anywhere.
 */
(function () {
  "use strict";

  var STORE = "justdj-bpm-records";
  var MIX_REACH = 0.06; // a comfortable pitch move when mixing two records
  var els = {};
  document.querySelectorAll("[id]").forEach(function (el) {
    els[el.id.replace(/-(\w)/g, function (_, c) { return c.toUpperCase(); })] = el;
  });

  /* Set when running as the phone app (see bpm-app/), not on the website. */
  var native = window.Capacitor && window.Capacitor.isNativePlatform() ? window.Capacitor.Plugins : null;
  if (native) els.csv.textContent = "Share list (CSV)";

  /* ---------- Listening ---------- */
  var session = null; // { ctx, stream, engine, node, lock }
  var starting = false;
  var reading = null; // { bpm, first, locked } as detected, before x2 or ÷2
  var factor = 1;
  var finished = false; // the reading belongs to a record that has ended

  /* The platter turns at 33⅓ rpm, sped up or slowed by the pitch. */
  var still = window.matchMedia("(prefers-reduced-motion: reduce)");
  var spin = els.platter.animate
    ? els.platter.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration: 1800, iterations: Infinity })
    : null;
  if (spin) spin.pause();

  function range() {
    var parts = document.querySelector('input[name="style"]:checked').value.split("-");
    return { min: Number(parts[0]), max: Number(parts[1]) };
  }

  function isLocked() {
    return !!(reading && reading.locked);
  }

  /* The microphone hears speed, not where the pitch fader is. So the person
     says where it is (0 unless they slide it), and movement heard after the
     first reading is added to that. */
  var startPitch = 0; // percent, at the first reading

  function heardMove() {
    if (!isLocked()) return 0;
    var move = reading.bpm / reading.first - 1;
    return Math.abs(move) < 0.003 ? 0 : move; // smaller is only wobble
  }

  function pitch() {
    var percent = ((1 + startPitch / 100) * (1 + heardMove()) - 1) * 100;
    return Math.abs(percent) < 0.05 ? 0 : percent;
  }

  function setPitch(percent) {
    startPitch = ((1 + percent / 100) / (1 + heardMove()) - 1) * 100;
    render();
  }

  /* The deck's fader stays put between records, so the next reading starts there. */
  function keepPitch() {
    startPitch = pitch();
  }

  function bpmAtZero() {
    return (reading.first * factor) / (1 + startPitch / 100);
  }

  function signed(percent) {
    var text = Math.abs(percent).toFixed(1);
    return (text === "0.0" ? "" : percent > 0 ? "+" : "−") + text + "%";
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function setStatus(text) {
    setText(els.status, text);
  }

  function render() {
    var locked = isLocked();
    var percent = pitch();
    setText(els.bpm, reading ? (reading.bpm * factor).toFixed(1) : "0.0");
    setText(els.first, locked ? bpmAtZero().toFixed(1) : "–");
    setText(els.pitch, signed(percent));
    els.pitchSlider.setAttribute("aria-valuenow", percent.toFixed(1));
    els.pitchSlider.setAttribute("aria-valuetext", signed(percent));
    els.deck.classList.toggle("is-locked", locked);
    els.deck.classList.toggle("at-zero", percent === 0);
    els.fader.style.transform = "translateY(" + -Math.max(-8, Math.min(8, percent)) * 8 + "px)";
    if (spin) spin.playbackRate = 1 + percent / 100;
    els.half.disabled = els.double.disabled = !reading;
    els.fresh.disabled = !session;
    els.openSave.hidden = !locked;
    els.listen.classList.toggle("primary", !locked && !session);
    renderMixButton();
    if (!session) return;
    var engine = session.engine;
    if (reading && finished) setStatus("Record finished. Ready for the next one.");
    else if (locked) setStatus("Realtime pitch tracking");
    else if (reading) setStatus("Nearly there. Checking the beat…");
    else if (engine.level < 0.0005) setStatus("Listening. Play a record near the microphone.");
    else if (engine.result.seconds < 12) setStatus("Listening for the beat…");
    else setStatus("No clear beat yet. Move closer or turn it up.");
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
      if (finished || !result.locked) keepPitch();
      if (finished) factor = 1;
      finished = false;
      reading = { bpm: result.bpm, first: result.first, locked: result.locked };
    } else if (!result.bpm && !finished) {
      reading = null;
      factor = 1;
    }
    var db = 20 * Math.log10(engine.level + 1e-7);
    var level = Math.min(1, Math.max(0, (db + 70) / 60));
    els.level.setAttribute("opacity", level.toFixed(2)); // the strobe light glows with the sound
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

  function showListening(on) {
    els.deck.classList.toggle("is-listening", on);
    els.live.hidden = !on;
    els.listen.textContent = on ? "Stop" : "Start listening";
    if (!spin) return;
    if (on && !still.matches) spin.play();
    else spin.pause();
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
      keepPitch();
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
      showListening(true);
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
    els.level.setAttribute("opacity", 0);
    showListening(false);
    render();
    setStatus(message || "Stopped.");
  }

  function toggle() {
    if (starting) return;
    if (session) stop();
    else start();
  }
  els.listen.addEventListener("click", toggle);
  els.deckSwitch.addEventListener("click", toggle);
  els.fresh.addEventListener("click", function () {
    if (!session) return;
    session.engine.reset();
    keepPitch();
    reading = null;
    factor = 1;
    finished = false;
    render();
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

  /* Slide the fader. Drags are relative, so touching it never makes it jump. */
  var drag = null;
  function clampPitch(percent) {
    var p = Math.max(-8, Math.min(8, Math.round(percent * 10) / 10));
    return Math.abs(p) < 0.25 ? 0 : p; // clicks into 0 like the real one
  }
  els.pitchSlider.addEventListener("pointerdown", function (event) {
    drag = { y: event.clientY, from: Math.max(-8, Math.min(8, pitch())), moved: false };
    els.pitchSlider.setPointerCapture(event.pointerId);
    els.deck.classList.add("is-sliding");
  });
  els.pitchSlider.addEventListener("pointermove", function (event) {
    if (!drag) return;
    var up = drag.y - event.clientY;
    if (!drag.moved && Math.abs(up) < 3) return;
    drag.moved = true;
    var perPixel = 520 / els.deck.clientHeight / 8; // drawing units per screen pixel, 8 units per 1%
    setPitch(clampPitch(drag.from + up * perPixel));
  });
  ["pointerup", "pointercancel"].forEach(function (type) {
    els.pitchSlider.addEventListener(type, function () {
      drag = null;
      els.deck.classList.remove("is-sliding");
    });
  });
  els.pitchSlider.addEventListener("keydown", function (event) {
    var step = { ArrowUp: 0.1, ArrowRight: 0.1, ArrowDown: -0.1, ArrowLeft: -0.1, PageUp: 1, PageDown: -1 }[event.key];
    if (event.key === "Home") setPitch(0);
    else if (step) setPitch(Math.max(-8, Math.min(8, Math.round((pitch() + step) * 10) / 10)));
    else return;
    event.preventDefault();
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
      keepPitch();
      if (!finished) reading = null;
      session.engine.setRange(r.min, r.max);
      render();
    });
  });

  /* ---------- Crate ---------- */
  var records = [];
  var editing = null; // id of the record being edited
  var offer = null; // { first, live } BPMs held while the save panel is open
  var removed = null;
  var mixing = false;
  var noticeTimer;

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
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () { els.notice.hidden = true; }, canUndo ? 10000 : 6000);
  }

  function show(view) {
    var crate = view === "crate";
    els.crateView.hidden = !crate;
    els.listenView.hidden = crate;
    (crate ? els.tabCrate : els.tabListen).setAttribute("aria-current", "page");
    (crate ? els.tabListen : els.tabCrate).removeAttribute("aria-current");
    if (crate) renderList();
    window.scrollTo(0, 0);
  }
  els.tabListen.addEventListener("click", function () { show("listen"); });
  els.tabCrate.addEventListener("click", function () { show("crate"); });

  function round(bpm) {
    return Math.round(bpm * 10) / 10;
  }

  function openPanel(record) {
    editing = record ? record.id : null;
    offer = record ? null : { first: round(bpmAtZero()), live: round(reading.bpm * factor) };
    els.saveForm.reset();
    els.formError.hidden = true;
    els.saveTitle.textContent = record ? "Edit record" : "Save to crate";
    els.artist.value = record ? record.artist : "";
    els.title.value = record ? record.title : "";
    els.recordBpm.value = (record ? record.bpm : offer.first).toFixed(1);
    els.which.hidden = !offer || pitch() === 0;
    if (offer) {
      els.whichFirst.textContent = offer.first.toFixed(1);
      els.whichLive.textContent = offer.live.toFixed(1);
    }
    els.saveDialog.showModal();
  }
  els.openSave.addEventListener("click", function () {
    if (isLocked()) openPanel();
  });
  els.cancel.addEventListener("click", function () { els.saveDialog.close(); });
  els.which.addEventListener("change", function (event) {
    els.recordBpm.value = offer[event.target.value].toFixed(1);
  });

  els.saveForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var artist = els.artist.value.trim();
    var title = els.title.value.trim();
    var bpm = round(Number(els.recordBpm.value));
    if (!artist && !title) {
      els.formError.hidden = false;
      els.artist.focus();
      return;
    }
    var record = records.find(function (r) { return r.id === editing; });
    if (record) {
      record.artist = artist;
      record.title = title;
      record.bpm = bpm;
    } else {
      records.push({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        artist: artist, title: title, bpm: bpm, added: new Date().toISOString()
      });
    }
    els.saveDialog.close();
    notify(persist() ? "Saved " + (title || artist) + " at " + bpm.toFixed(1) + " BPM."
      : "This device is blocking storage, so your crate will be lost when you close the page. Save a copy first.");
    renderList();
  });

  /* Pitch a record needs to match the live BPM, counting half and double time. */
  function pitchToMatch(record) {
    var target = reading.bpm * factor;
    return [0.5, 1, 2]
      .map(function (m) { return target / (record.bpm * m) - 1; })
      .sort(function (a, b) { return Math.abs(a) - Math.abs(b); })[0];
  }

  function renderMixButton() {
    if (els.crateView.hidden) return;
    var can = isLocked() && records.length > 0;
    if (!can && mixing) {
      mixing = false;
      renderList();
      return;
    }
    els.mix.hidden = !can;
    els.mix.setAttribute("aria-pressed", String(mixing));
    if (can) {
      setText(els.mix, mixing ? "Show the whole crate" : "Find records that mix with " + (reading.bpm * factor).toFixed(1));
    }
  }
  els.mix.addEventListener("click", function () {
    mixing = !mixing;
    renderList();
  });

  function visibleRecords() {
    var query = els.search.value.trim().toLowerCase();
    var sort = els.sort.value;
    var found = records.filter(function (r) {
      return (r.artist + " " + r.title + " " + r.bpm.toFixed(1)).toLowerCase().includes(query);
    });
    if (mixing) {
      return found
        .filter(function (r) { return Math.abs(pitchToMatch(r)) <= MIX_REACH; })
        .sort(function (a, b) { return Math.abs(pitchToMatch(a)) - Math.abs(pitchToMatch(b)); });
    }
    return found.sort(function (a, b) {
      if (sort === "newest") return a.added < b.added ? 1 : -1;
      if (sort === "artist") return (a.artist || a.title).localeCompare(b.artist || b.title);
      return a.bpm - b.bpm;
    });
  }

  function make(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  var ICONS = {
    Edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
    Delete: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"
  };

  function iconButton(label, name, action) {
    var b = make("button");
    b.type = "button";
    b.setAttribute("aria-label", label + " " + name);
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + ICONS[label] + '"/></svg>';
    b.addEventListener("click", action);
    return b;
  }

  function row(r) {
    var name = [r.artist, r.title].filter(Boolean).join(" – ");
    var li = make("li");
    var disc = make("span", "disc");
    disc.style.setProperty("--label", "hsl(" + ((r.bpm * 6) % 360) + " 65% 55%)");
    var label = make("span", "record", r.title || r.artist);
    if (r.title && r.artist) label.append(make("small", "", r.artist));
    var bpm = make("span", "record-bpm", r.bpm.toFixed(1));
    if (mixing) bpm.append(make("small", "", signed(pitchToMatch(r) * 100)));
    li.append(disc, label, bpm,
      iconButton("Edit", name, function () { openPanel(r); }),
      iconButton("Delete", name, function () {
        removed = r;
        records = records.filter(function (x) { return x !== r; });
        persist();
        notify("Deleted " + name + ".", true);
        renderList();
      }));
    return li;
  }

  function renderList() {
    if (mixing && !isLocked()) mixing = false;
    var shown = visibleRecords();
    var grouped = !mixing && els.sort.value === "bpm";
    var parts = [];
    var current = null;
    var ul = null;
    shown.forEach(function (r) {
      var decade = grouped ? Math.floor(r.bpm / 10) * 10 : mixing ? "mix" : "all";
      if (decade !== current) {
        current = decade;
        if (grouped) parts.push(make("h2", "", decade + " to " + (decade + 9) + " BPM"));
        if (mixing) parts.push(make("h2", "", "Closest first, with the pitch each one needs"));
        ul = make("ul");
        parts.push(ul);
      }
      ul.append(row(r));
    });
    els.list.replaceChildren.apply(els.list, parts);
    els.count.textContent = records.length === 1 ? "1 record" : records.length + " records";
    els.empty.hidden = shown.length > 0;
    els.empty.textContent = !records.length
      ? "Your crate is empty. Play a record, then press Save to crate."
      : mixing ? "Nothing in your crate is within 6% of this BPM."
      : "No records match that search.";
    els.csv.disabled = !records.length;
    renderMixButton();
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
    mixing = false;
    renderList();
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

  els.import.addEventListener("click", function () { els.importFile.click(); });
  els.importFile.addEventListener("change", function () {
    var file = els.importFile.files[0];
    if (!file) return;
    file.text().then(importRecords, function () {
      notify("That file could not be read. Try again.");
    }).then(function () { els.importFile.value = ""; });
  });

  window.addEventListener("pagehide", function () {
    if (session) stop();
  });

  records = load();
  render();
  renderList();
})();
