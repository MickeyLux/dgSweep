const STORAGE_KEY = "dg60fx_sweep_state_v1";
const PREFERRED_PORT_KEY = "dg60fx_sweep_port_name";

// Replace with your verified single-patch SysEx template bytes
const TEMPLATE_BYTES = [ 240, 67, 125, 0, 1, 12, 68, 71, 70, 49, 85, 79, 78, 69, 0, 0, 127, 127, 48, 48, 48, 48, 48, 48, 48, 57, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 49, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 54, 52, 48, 48, 48, 48, 48, 48, 48, 48, 111, 247 ];

// Numbered 1-13 in exact order of appearance; fill in [hiIdx, loIdx] ASCII hex byte indices
const ENCODERS = [
  { index: 1,  id: "compValue",     label: "1. Comp",          offsets: [36, 37] },
  { index: 2,  id: "modSpeed",      label: "2. Speed",         offsets: [42, 43] },
  { index: 3,  id: "modDepth",      label: "3. Depth",         offsets: [44, 45] },
  { index: 4,  id: "delayTime",     label: "4. Time",          offsets: [54, 55] },
  { index: 5,  id: "delayFeedback", label: "5. Feedback",      offsets: [56, 57] },
  { index: 6,  id: "delayLevel",    label: "6. Level",         offsets: [58, 59] },
  { index: 7,  id: "reverbLevel",   label: "7. Reverb",        offsets: [66, 67] },
  { index: 8,  id: "gain",          label: "8. Gain",          offsets: [22, 23] },
  { index: 9,  id: "master",        label: "9. Master",        offsets: [24, 25] },
  { index: 10, id: "treble",        label: "10. Trebble",      offsets: [26, 27] },
  { index: 11, id: "middle",        label: "11. Middle",       offsets: [28, 29] },
  { index: 12, id: "bass",          label: "12. Bass",         offsets: [30, 31] },
  { index: 13, id: "presence",      label: "13. Presence",     offsets: [32, 33] }
];

let midiAccess = null;
let selectedOutput = null;

let state = loadState() || {
  activeStep: 0,
  stepCount: 20,
  paceMs: 200,
  rows: createSweepRows(20)
};

function createMissingAndControlRow(stepIndex) {
  const raws = [
    0x1A, 0x35, 0x50, 0x78, 0x93, 0xBB, 0xD6, 0xF1, // 8 fehlende Werte
    0xFB, 0xFC, 0xFD, 0xFE, 0xFF                    // 5 Kontrollwerte rund um 0xFD
  ];

  return {
    stepIndex,
    raws,
    hexPairs: raws.map((r) => r.toString(16).padStart(2, "0").toUpperCase()),
    ampDisplays: Array(ENCODERS.length).fill("")
  };
}

function createSweepRows(steps) {
  const count = Math.max(2, Math.min(256, Number(steps) || 20));
  const rows = [];
  for (let s = 0; s < count; s++) {
    const baseRaw = Math.min(255, Math.round((s / (count - 1)) * 255));
    const raws = ENCODERS.map((_, i) => (baseRaw + i) & 0xff);
    rows.push({
      stepIndex: s,
      raws,
      hexPairs: raws.map((r) => r.toString(16).padStart(2, "0").toUpperCase()),
      ampDisplays: Array(ENCODERS.length).fill("")
    });
  }
  return rows;
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (_) {
    // Ignore storage quota issues
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function computeChecksum7BitTwosComplement(bytes) {
  let sum = 0;
  for (let i = 6; i <= bytes.length - 3; i++) {
    sum = (sum + bytes[i]) & 0xff;
  }
  return (-sum) & 0x7f;
}

function buildSweepPacket(stepIndex) {
  const row = state.rows[stepIndex];
  if (!row || TEMPLATE_BYTES.length < 9) return null;

  const packet = Uint8Array.from(TEMPLATE_BYTES);
  ENCODERS.forEach((enc, idx) => {
    const [hiIdx, loIdx] = enc.offsets;
    if (typeof hiIdx === "number" && typeof loIdx === "number") {
      const pair = row.hexPairs[idx];
      packet[hiIdx] = pair.charCodeAt(0);
      packet[loIdx] = pair.charCodeAt(1);
    }
  });

  packet[packet.length - 2] = computeChecksum7BitTwosComplement(packet);
  return packet;
}

function sendStepDump(stepIndex) {
  state.activeStep = Math.max(0, Math.min(state.rows.length - 1, stepIndex));
  saveState();
  renderAll();

  const packet = buildSweepPacket(state.activeStep);
  if (!packet) {
    setMidiStatus("Template bytes not configured yet", "warn");
    return false;
  }
  if (!selectedOutput || selectedOutput.state !== "connected") {
    setMidiStatus("No connected MIDI output selected", "warn");
    return false;
  }

  selectedOutput.send(Array.from(packet));
  setMidiStatus(`Sent Step ${state.activeStep + 1} (${packet.length} bytes) -> ${selectedOutput.name}`, "ok");
  return true;
}

function setMidiStatus(text, level = "info") {
  const el = document.getElementById("midiStatus");
  el.textContent = `MIDI: ${text}`;
  el.className = "px-3 py-1.5 rounded-lg text-xs font-medium border ";
  if (level === "ok") {
    el.className += "bg-emerald-950/80 text-emerald-300 border-emerald-800/70";
  } else if (level === "warn") {
    el.className += "bg-amber-950/80 text-amber-300 border-amber-800/70";
  } else {
    el.className += "bg-slate-800 text-slate-300 border-slate-700";
  }
}

function refreshOutputDropdown() {
  const select = document.getElementById("midiOutputSelect");
  const savedName = localStorage.getItem(PREFERRED_PORT_KEY) || "";
  const outputs = midiAccess ? Array.from(midiAccess.outputs.values()) : [];

  select.innerHTML = `<option value="">Select MIDI Output...</option>`;
  outputs.forEach((port) => {
    const opt = document.createElement("option");
    opt.value = port.id;
    opt.textContent = `${port.name} (${port.state})`;
    select.appendChild(opt);
  });

  const matched =
    outputs.find((p) => selectedOutput && p.id === selectedOutput.id) ||
    outputs.find((p) => savedName && p.name.includes(savedName)) ||
    outputs[0] ||
    null;

  if (matched && matched.state === "connected") {
    selectedOutput = matched;
    select.value = matched.id;
    localStorage.setItem(PREFERRED_PORT_KEY, matched.name);
    setMidiStatus(`Armed: ${matched.name}`, "ok");
  } else {
    selectedOutput = null;
    setMidiStatus(outputs.length ? "Output disconnected" : "No MIDI output found", "warn");
  }
}

async function armMidi() {
  if (!("requestMIDIAccess" in navigator)) {
    setMidiStatus("Web MIDI unavailable in this browser", "warn");
    return;
  }
  try {
    midiAccess = await navigator.requestMIDIAccess({ sysex: true });
    refreshOutputDropdown();
    midiAccess.onstatechange = () => refreshOutputDropdown();
  } catch (err) {
    setMidiStatus(`Access failed: ${err.message}`, "warn");
  }
}

function openConfirmModal(title, message, onConfirm) {
  const modal = document.getElementById("confirmModal");
  const titleEl = document.getElementById("modalTitle");
  const msgEl = document.getElementById("modalMessage");
  const confirmBtn = document.getElementById("modalConfirmBtn");
  const cancelBtn = document.getElementById("modalCancelBtn");

  titleEl.textContent = title;
  msgEl.textContent = message;
  modal.classList.remove("hidden");
  modal.classList.add("flex");

  const cleanup = () => {
    modal.classList.add("hidden");
    modal.classList.remove("flex");
    confirmBtn.onclick = null;
    cancelBtn.onclick = null;
  };

  confirmBtn.onclick = () => {
    cleanup();
    onConfirm();
  };
  cancelBtn.onclick = cleanup;
}

function renderHeader() {
  const headerRow = document.getElementById("sweepHeaderRow");
  headerRow.innerHTML = `
    <th class="py-3 px-3 font-semibold sticky left-0 bg-slate-800 z-10">Step</th>
    <th class="py-3 px-2 font-semibold">Dump</th>
    ${ENCODERS.map((enc) => `<th class="py-3 px-2 font-semibold whitespace-nowrap">${enc.label}</th>`).join("")}
  `;
}

function renderBody() {
  const tbody = document.getElementById("sweepTableBody");
  tbody.innerHTML = "";

  state.rows.forEach((row, rIdx) => {
    const isActive = rIdx === state.activeStep;
    const tr = document.createElement("tr");
    tr.className = isActive ? "bg-sky-950/35" : "hover:bg-slate-900/60";

    const stepTd = document.createElement("td");
    stepTd.className = `py-2 px-3 font-mono sticky left-0 z-10 ${isActive ? "bg-sky-950 text-sky-300 font-bold" : "bg-slate-950 text-slate-400"}`;
    stepTd.textContent = `#${rIdx + 1}`;
    tr.appendChild(stepTd);

    const actionTd = document.createElement("td");
    actionTd.className = "py-2 px-2";
    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "px-2.5 py-1 rounded bg-slate-800 hover:bg-emerald-600 text-xs font-medium text-white transition";
    sendBtn.textContent = "Send";
    sendBtn.onclick = () => sendStepDump(rIdx);
    actionTd.appendChild(sendBtn);
    tr.appendChild(actionTd);

    ENCODERS.forEach((_, cIdx) => {
      const td = document.createElement("td");
      td.className = "py-2 px-2 min-w-[104px]";

      const hexBadge = document.createElement("div");
      hexBadge.className = "font-mono text-[11px] text-sky-400 mb-1";
      hexBadge.textContent = `0x${row.hexPairs[cIdx]}`;

      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "decimal";
      input.placeholder = "XX.X";
      input.value = row.ampDisplays[cIdx] ?? "";
      input.className = "w-20 bg-slate-800 border border-slate-700 focus:border-sky-400 focus:outline-none rounded px-2 py-1 text-xs font-mono text-white";
      input.addEventListener("input", (e) => {
        state.rows[rIdx].ampDisplays[cIdx] = e.target.value;
        saveState();
      });

      td.appendChild(hexBadge);
      td.appendChild(input);
      tr.appendChild(td);
    });

    tbody.appendChild(tr);
  });

  document.getElementById("activeStepSummary").textContent =
    `Step ${state.activeStep + 1} of ${state.rows.length}`;
}

function renderAll() {
  document.getElementById("stepCountInput").value = state.stepCount;
  document.getElementById("paceMsInput").value = state.paceMs;
  renderHeader();
  renderBody();
}

function exportJson() {
  const payload = {
    exportedAt: new Date().toISOString(),
    encoders: ENCODERS.map(({ index, id, label, offsets }) => ({ index, id, label, offsets })),
    rows: state.rows.map((r) => ({
      step: r.stepIndex + 1,
      entries: ENCODERS.map((enc, idx) => ({
        encoderIndex: enc.index,
        encoderId: enc.id,
        raw: r.raws[idx],
        hex: `0x${r.hexPairs[idx]}`,
        ampDisplay: r.ampDisplays[idx]
      }))
    }))
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `dg60fx-13enc-sweep-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function bindEvents() {
  document.getElementById("connectMidiBtn").onclick = () => armMidi();

  document.getElementById("midiOutputSelect").onchange = (e) => {
    if (!midiAccess) return;
    const port = midiAccess.outputs.get(e.target.value);
    if (port) {
      selectedOutput = port;
      localStorage.setItem(PREFERRED_PORT_KEY, port.name);
      setMidiStatus(`Armed: ${port.name}`, "ok");
    }
  };

  document.getElementById("stepCountInput").onchange = (e) => {
    state.stepCount = Math.max(2, Math.min(256, Number(e.target.value) || 20));
    saveState();
  };

  document.getElementById("paceMsInput").onchange = (e) => {
    state.paceMs = Math.max(0, Math.min(5000, Number(e.target.value) || 0));
    saveState();
  };

  document.getElementById("generateSweepBtn").onclick = () => {
    openConfirmModal(
      "Generate New Sweep",
      "Replace the current sweep rows and clear any logged amp display readings?",
      () => {
        state.rows = createSweepRows(state.stepCount);
        state.activeStep = 0;
        saveState();
        renderAll();
      }
    );
  };

  document.getElementById("appendMissingRowBtn").onclick = () => {
    const newRow = createMissingAndControlRow(state.rows.length);
    state.rows.push(newRow);
    state.activeStep = state.rows.length - 1;
    saveState();
    renderAll();
  };

  document.getElementById("sendCurrentBtn").onclick = () => sendStepDump(state.activeStep);

  document.getElementById("prevStepBtn").onclick = () => {
    state.activeStep = Math.max(0, state.activeStep - 1);
    saveState();
    renderAll();
  };

  document.getElementById("nextStepBtn").onclick = () => {
    state.activeStep = Math.min(state.rows.length - 1, state.activeStep + 1);
    saveState();
    renderAll();
  };

  document.getElementById("sendAndNextBtn").onclick = async () => {
    sendStepDump(state.activeStep);
    if (state.paceMs > 0) {
      await new Promise((r) => setTimeout(r, state.paceMs));
    }
    if (state.activeStep < state.rows.length - 1) {
      state.activeStep += 1;
      saveState();
      renderAll();
    }
  };

  document.getElementById("exportJsonBtn").onclick = () => exportJson();
};

window.addEventListener("DOMContentLoaded", () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  bindEvents();
  renderAll();
  armMidi();
});