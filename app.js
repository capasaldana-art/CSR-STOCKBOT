const STORAGE_KEY = "csr-stockbot-v1";

const fallbackRefs = [
  { ref: "P800", name: "Poche P800", type: "consommable", mode: "debit", unit: "pcs", entryQty: 50, stock: 32 },
  { ref: "D120", name: "Disque D120", type: "consommable", mode: "debit", unit: "pcs", entryQty: 100, stock: 84 },
  { ref: "BLANC01", name: "Peinture blanc", type: "produit", mode: "inventaire", unit: "kg", entryQty: 25, stock: 12.4 },
  { ref: "SOLV01", name: "Solvant", type: "liquide", mode: "inventaire", unit: "kg", entryQty: 20, stock: 8.7 }
];

let state = { refs: [], log: [] };
let currentScreen = "debit";
let pendingEntry = null;
let pendingInventory = null;
let qrScanner = null;
let scanLocked = false;

const els = {
  lastAction: document.querySelector("#lastAction"),
  scanState: document.querySelector("#scanState"),
  debitLog: document.querySelector("#debitLog"),
  manualCode: document.querySelector("#manualCode"),
  manualScan: document.querySelector("#manualScan"),
  entryPending: document.querySelector("#entryPending"),
  entryRef: document.querySelector("#entryRef"),
  entryAmount: document.querySelector("#entryAmount"),
  confirmEntry: document.querySelector("#confirmEntry"),
  inventoryPending: document.querySelector("#inventoryPending"),
  inventoryRef: document.querySelector("#inventoryRef"),
  scalePhoto: document.querySelector("#scalePhoto"),
  weightInput: document.querySelector("#weightInput"),
  confirmWeight: document.querySelector("#confirmWeight"),
  refForm: document.querySelector("#refForm"),
  qrOutput: document.querySelector("#qrOutput"),
  qrCanvas: document.querySelector("#qrCanvas"),
  qrText: document.querySelector("#qrText"),
  resetDemo: document.querySelector("#resetDemo")
};

async function loadProducts() {
  try {
    const response = await fetch("products.json");
    if (!response.ok) throw new Error("products.json unavailable");
    return await response.json();
  } catch {
    return fallbackRefs;
  }
}

function loadState(defaultRefs) {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) return JSON.parse(saved);
  return { refs: defaultRefs.map((item) => ({ ...item })), log: [] };
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function normalizeCode(value) {
  return value.trim().toUpperCase().replace(/^CSR:/, "");
}

function findRef(code) {
  const ref = normalizeCode(code);
  return state.refs.find((item) => item.ref.toUpperCase() === ref);
}

function setLast(text, tone = "scan") {
  els.lastAction.textContent = text;
  els.scanState.textContent = tone;
}

function logAction(text, detail = "") {
  state.log.unshift({ text, detail, at: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) });
  state.log = state.log.slice(0, 6);
  saveState();
  renderLog();
}

function renderLog() {
  els.debitLog.innerHTML = state.log.map((row) => `
    <div class="log-row">
      <span><strong>${row.text}</strong> ${row.detail}</span>
      <span>${row.at}</span>
    </div>
  `).join("");
}

function switchScreen(screen) {
  currentScreen = screen;
  document.querySelectorAll(".screen").forEach((node) => node.classList.toggle("active", node.dataset.screen === screen));
  document.querySelectorAll(".bottom-nav button").forEach((node) => node.classList.toggle("active", node.dataset.target === screen));
  setLast(screen === "debit" ? "Pret debit" : "Pret scan");
}

function handleScan(rawCode) {
  if (scanLocked) return;
  scanLocked = true;
  setTimeout(() => { scanLocked = false; }, 900);

  const item = findRef(rawCode);
  if (!item) {
    setLast("Inconnu", "QR");
    return;
  }

  if (currentScreen === "debit") {
    if (item.mode !== "debit") {
      setLast(`${item.ref} inventaire`, "Mode");
      return;
    }
    item.stock = Number(item.stock || 0) - 1;
    saveState();
    setLast(`${item.ref} -1`, "OK");
    logAction(`${item.ref} -1`, item.name);
    return;
  }

  if (currentScreen === "entree") {
    pendingEntry = item;
    els.entryPending.classList.remove("hidden");
    els.entryRef.textContent = `${item.ref} · ${item.name}`;
    els.entryAmount.textContent = `+${item.entryQty} ${item.unit}`;
    setLast(`${item.ref} +${item.entryQty}`, "Entree");
    return;
  }

  if (currentScreen === "inventaire") {
    if (item.mode !== "inventaire") {
      setLast(`${item.ref} debit`, "Mode");
      return;
    }
    pendingInventory = item;
    els.inventoryPending.classList.remove("hidden");
    els.inventoryRef.textContent = `${item.ref} · ${item.name}`;
    els.weightInput.value = "";
    setLast(`${item.ref} balance`, "Photo");
  }
}

async function startScanner() {
  if (!window.Html5Qrcode) {
    setLast("Scan manuel", "Local");
    return;
  }
  try {
    qrScanner = new Html5Qrcode("qrReader");
    await qrScanner.start(
      { facingMode: "environment" },
      { fps: 10, qrbox: { width: 220, height: 220 } },
      (decodedText) => handleScan(decodedText)
    );
    setLast("Pret scan");
  } catch {
    setLast("Scan manuel", "Camera");
  }
}

async function readWeightFromPhoto(file) {
  if (!file || !window.Tesseract) return "";
  setLast("OCR...", "Photo");
  const result = await Tesseract.recognize(file, "eng");
  const text = result.data.text.replace(",", ".");
  const match = text.match(/\d+(?:\.\d+)?/);
  return match ? match[0] : "";
}

function drawQr(canvas, text) {
  const matrix = makeQrMatrix(text);
  const modules = matrix.length;
  const size = 240;
  const margin = 4;
  const cell = size / (modules + margin * 2);
  const context = canvas.getContext("2d");
  canvas.width = size;
  canvas.height = size;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, size, size);
  context.fillStyle = "#111";
  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (matrix[row][col]) {
        context.fillRect((col + margin) * cell, (row + margin) * cell, Math.ceil(cell), Math.ceil(cell));
      }
    }
  }
}

function makeQrMatrix(text) {
  const version = 2;
  const size = 17 + version * 4;
  const dataCodewords = 34;
  const eccCodewords = 10;
  const bytes = [...text].map((char) => char.charCodeAt(0));
  const bits = [0, 1, 0, 0];
  appendBits(bits, bytes.length, 8);
  bytes.forEach((byte) => appendBits(bits, byte, 8));
  const capacityBits = dataCodewords * 8;
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  }
  for (let pad = 0; data.length < dataCodewords; pad += 1) {
    data.push(pad % 2 ? 0x11 : 0xec);
  }

  const codewords = data.concat(reedSolomon(data, eccCodewords));
  const matrix = Array.from({ length: size }, () => Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));

  placeFinder(matrix, reserved, 0, 0);
  placeFinder(matrix, reserved, size - 7, 0);
  placeFinder(matrix, reserved, 0, size - 7);
  placeAlignment(matrix, reserved, 18, 18);
  placeTiming(matrix, reserved);
  reserveFormat(reserved);
  matrix[4 * version + 9][8] = true;
  reserved[4 * version + 9][8] = true;

  const dataBits = codewords.flatMap((byte) => {
    const out = [];
    appendBits(out, byte, 8);
    return out;
  });
  let bitIndex = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const x = col - offset;
        if (reserved[row][x]) continue;
        const dark = dataBits[bitIndex] === 1;
        matrix[row][x] = dark !== ((row + x) % 2 === 0);
        bitIndex += 1;
      }
    }
    upward = !upward;
  }

  placeFormat(matrix, reserved, 0);
  return matrix;
}

function appendBits(target, value, length) {
  for (let i = length - 1; i >= 0; i -= 1) {
    target.push((value >>> i) & 1);
  }
}

function setModule(matrix, reserved, row, col, dark) {
  if (row < 0 || col < 0 || row >= matrix.length || col >= matrix.length) return;
  matrix[row][col] = dark;
  reserved[row][col] = true;
}

function placeFinder(matrix, reserved, x, y) {
  for (let row = -1; row <= 7; row += 1) {
    for (let col = -1; col <= 7; col += 1) {
      const yy = y + row;
      const xx = x + col;
      const dark = row >= 0 && row <= 6 && col >= 0 && col <= 6 && (row === 0 || row === 6 || col === 0 || col === 6 || (row >= 2 && row <= 4 && col >= 2 && col <= 4));
      setModule(matrix, reserved, yy, xx, dark);
    }
  }
}

function placeAlignment(matrix, reserved, centerX, centerY) {
  for (let row = -2; row <= 2; row += 1) {
    for (let col = -2; col <= 2; col += 1) {
      const dark = Math.max(Math.abs(row), Math.abs(col)) !== 1;
      setModule(matrix, reserved, centerY + row, centerX + col, dark);
    }
  }
}

function placeTiming(matrix, reserved) {
  for (let i = 8; i < matrix.length - 8; i += 1) {
    setModule(matrix, reserved, 6, i, i % 2 === 0);
    setModule(matrix, reserved, i, 6, i % 2 === 0);
  }
}

function reserveFormat(reserved) {
  const size = reserved.length;
  for (let i = 0; i < 9; i += 1) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }
}

function placeFormat(matrix, reserved, mask) {
  const size = matrix.length;
  const format = formatBits(1, mask);
  for (let i = 0; i <= 5; i += 1) setModule(matrix, reserved, 8, i, ((format >>> i) & 1) === 1);
  setModule(matrix, reserved, 8, 7, ((format >>> 6) & 1) === 1);
  setModule(matrix, reserved, 8, 8, ((format >>> 7) & 1) === 1);
  setModule(matrix, reserved, 7, 8, ((format >>> 8) & 1) === 1);
  for (let i = 9; i < 15; i += 1) setModule(matrix, reserved, 14 - i, 8, ((format >>> i) & 1) === 1);
  for (let i = 0; i < 8; i += 1) setModule(matrix, reserved, size - 1 - i, 8, ((format >>> i) & 1) === 1);
  for (let i = 8; i < 15; i += 1) setModule(matrix, reserved, 8, size - 15 + i, ((format >>> i) & 1) === 1);
}

function formatBits(level, mask) {
  let data = (level << 3) | mask;
  let value = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if (((value >>> i) & 1) === 1) value ^= 0x537 << (i - 10);
  }
  return (((data << 10) | value) ^ 0x5412) & 0x7fff;
}

function reedSolomon(data, degree) {
  const gen = rsGenerator(degree);
  const result = Array(degree).fill(0);
  data.forEach((byte) => {
    const factor = byte ^ result.shift();
    result.push(0);
    gen.slice(1).forEach((coefficient, index) => {
      result[index] ^= gfMultiply(coefficient, factor);
    });
  });
  return result;
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = Array(poly.length + 1).fill(0);
    poly.forEach((coefficient, index) => {
      next[index] ^= coefficient;
      next[index + 1] ^= gfMultiply(coefficient, gfPow(i));
    });
    poly = next;
  }
  return poly;
}

function gfPow(power) {
  let value = 1;
  for (let i = 0; i < power; i += 1) value = gfMultiply(value, 2);
  return value;
}

function gfMultiply(left, right) {
  let result = 0;
  for (; right > 0; right >>>= 1) {
    if (right & 1) result ^= left;
    left <<= 1;
    if (left & 0x100) left ^= 0x11d;
  }
  return result;
}

document.querySelectorAll(".bottom-nav button").forEach((button) => {
  button.addEventListener("click", () => switchScreen(button.dataset.target));
});

els.manualScan.addEventListener("click", () => {
  handleScan(els.manualCode.value);
  els.manualCode.value = "";
  els.manualCode.focus();
});

els.manualCode.addEventListener("keydown", (event) => {
  if (event.key === "Enter") els.manualScan.click();
});

els.confirmEntry.addEventListener("click", () => {
  if (!pendingEntry) return;
  pendingEntry.stock = Number(pendingEntry.stock || 0) + Number(pendingEntry.entryQty || 0);
  saveState();
  setLast(`${pendingEntry.ref} +${pendingEntry.entryQty}`, "OK");
  logAction(`${pendingEntry.ref} +${pendingEntry.entryQty}`, pendingEntry.name);
  pendingEntry = null;
  els.entryPending.classList.add("hidden");
});

els.scalePhoto.addEventListener("change", async (event) => {
  const weight = await readWeightFromPhoto(event.target.files[0]);
  els.weightInput.value = weight;
  setLast(weight ? `${weight} kg ?` : "Poids ?", "OCR");
});

els.confirmWeight.addEventListener("click", () => {
  if (!pendingInventory) return;
  const weight = Number(els.weightInput.value);
  if (!Number.isFinite(weight) || weight < 0) {
    setLast("Poids ?", "Erreur");
    return;
  }
  pendingInventory.stock = weight;
  saveState();
  setLast(`${pendingInventory.ref} ${weight}${pendingInventory.unit}`, "OK");
  logAction(`${pendingInventory.ref}`, `${weight} ${pendingInventory.unit}`);
  pendingInventory = null;
  els.inventoryPending.classList.add("hidden");
});

els.refForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(els.refForm);
  const ref = normalizeCode(data.get("ref"));
  const item = {
    ref,
    name: data.get("name").trim(),
    type: data.get("type"),
    mode: data.get("mode"),
    unit: data.get("unit").trim(),
    entryQty: Number(data.get("entryQty")),
    stock: 0
  };
  state.refs = state.refs.filter((existing) => existing.ref !== ref);
  state.refs.push(item);
  saveState();

  const qrText = `CSR:${ref}`;
  els.qrOutput.classList.remove("hidden");
  els.qrText.textContent = qrText;
  drawQr(els.qrCanvas, qrText);
  setLast(`${ref} cree`, "QR");
});

els.resetDemo.addEventListener("click", () => {
  state = { refs: fallbackRefs.map((item) => ({ ...item })), log: [] };
  saveState();
  renderLog();
  setLast("Base rechargee", "OK");
});

async function init() {
  const products = await loadProducts();
  state = loadState(products);
  renderLog();
  switchScreen("debit");
  startScanner();
}

init();
