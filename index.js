const fs = require("fs");
const path = require("path");
const Tesseract = require("tesseract.js");
const { PDFDocument, rgb } = require("pdf-lib");

const SAMPLE_DIR = path.join(__dirname, "sample_pdfs");
const HIGHLIGHTED_DIR = path.join(__dirname, "highlighted_results");
const STANDARD_FONT_DATA_URL = `${path.dirname(require.resolve("pdfjs-dist/package.json"))}${path.sep}standard_fonts${path.sep}`;

// Gloss mong đợi theo Finishing của bản vẽ, lấy từ bảng "RYOBI Standard" in trong SIR.
// shortcut: chỉ có Matte/Gloss coating, bổ sung nếu bản vẽ có loại Finishing khác.
const GLOSS_BY_FINISHING = [
  { pattern: /matte/i, gloss: "20-30GU" }, // 25 ± 5 GU
  { pattern: /gloss/i, gloss: "55-75GU" }, // 65 ± 10 GU
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

// Một số SIR (VD 921004601) nhúng font lệch mã ký tự 31: "Color" thành "$PMPS".
// Số liệu vẫn đọc được, chỉ nhãn bị lệch, nên regex nhãn chấp nhận cả hai dạng.
// Khoảng trắng và "/" thành ký tự điều khiển ẩn (\u0001, \u0010), vẫn nằm trong text.
const shift31 = (s) =>
  [...s].map((c) => String.fromCharCode(c.charCodeAt(0) - 31)).join("");
const label = (s) => `(?:${escapeRe(s)}|${escapeRe(shift31(s))})`;

// Gom khoảng trắng; N/A và ô trống đều coi là "không có".
function clean(value) {
  const text = (value || "").replace(/\s+/g, " ").trim();
  return /^(n\/?a|-)?$/i.test(text) ? "" : text;
}

const num = (value) => Number(String(value).replace(/,/g, ""));

// Đọc text vector từ PDF; đây là lựa chọn nhanh hơn OCR.
async function extractTextFromPDF(pdfPath) {
  const dataBuffer = fs.readFileSync(pdfPath);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await getDocument({
    data: new Uint8Array(dataBuffer),
    disableWorker: true,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    await page.getOperatorList(); // nạp font để nhận ra dấu tick ZapfDingbats
    const fontName = (id) =>
      page.commonObjs.has(id) ? page.commonObjs.get(id).name || "" : "";
    const rows = new Map();
    const ticks = [];
    for (const item of content.items) {
      const text = item.str || "";
      if (!text.trim()) continue;
      const x = item.transform ? item.transform[4] : 0;
      const y = item.transform ? item.transform[5] : 0;
      // Ô tick in sẵn: "✔", hoặc "4" trong font ZapfDingbats.
      if (text === "✔" || (text === "4" && /Dingbats/i.test(fontName(item.fontName)))) {
        ticks.push({ x, y, text: "✔" });
        continue;
      }
      const rowKey = [...rows.keys()].find((key) => Math.abs(key - y) < 2) ?? y;
      if (!rows.has(rowKey)) rows.set(rowKey, []);
      rows.get(rowKey).push({ x, y, text, rowKey });
    }
    // Ô tick đi cặp với nhãn "N/A" cùng hàng (☐ N/A ☐) nhưng lệch vài pt:
    // gắn tick vào dòng của nhãn N/A gần nhất để giữ đúng thứ tự trái/phải.
    const naLabels = [...rows.values()]
      .flat()
      .filter((it) =>
        new RegExp(`^[\\s\\x00-\\x1f]*${label("N/A")}[\\s\\x00-\\x1f]*$`).test(it.text),
      );
    for (const tick of ticks) {
      const near = naLabels
        .filter((na) => Math.abs(na.y - tick.y) < 8 && Math.abs(na.x - tick.x) < 60)
        .sort((a, b) => Math.abs(a.y - tick.y) - Math.abs(b.y - tick.y))[0];
      const key = near ? near.rowKey : tick.y;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(tick);
    }
    const lines = [...rows.entries()]
      .sort(([first], [second]) => second - first)
      .map(([, items]) =>
        items
          .sort((first, second) => first.x - second.x)
          .map((item) => item.text)
          .join(" "),
      );
    pages.push(lines.join("\n"));
  }
  return pages.join("\n");
}

// Chạy OCR khi PDF không có đủ text vector để phân tích.
async function extractTextWithOCR(pdfPath) {
  console.log(`[OCR] Đang quét hình ảnh từ file: ${path.basename(pdfPath)}...`);
  const Canvas = require("canvas");
  global.Image = Canvas.Image;
  global.ImageData = Canvas.ImageData;
  global.DOMMatrix = Canvas.DOMMatrix;
  const { getDocument, GlobalWorkerOptions } =
    await import("pdfjs-dist/legacy/build/pdf.mjs");
  GlobalWorkerOptions.workerSrc =
    require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const pdf = await getDocument({
    data: new Uint8Array(fs.readFileSync(pdfPath)),
    disableWorker: true,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
  }).promise;
  let fullText = "";

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = Canvas.createCanvas(viewport.width, viewport.height);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport })
      .promise;
    const {
      data: { text },
    } = await Tesseract.recognize(canvas.toBuffer("image/png"), "eng", {
      logger: () => {},
    });
    fullText += `\n--- Page ${i} ---\n` + text;
  }
  return fullText;
}

// Bản vẽ (OP/die-cut) có ô tiêu đề "ERP No."; còn lại coi là SIR.
const isDrawing = (text) => /\bERP\s*No\./i.test(text);

// Đọc ô tiêu đề của bản vẽ.
function parseDrawing(text) {
  const get = (re) => text.match(re)?.[1] ?? null;
  const size = text.match(
    /^Size\s+([\d.,]+)\s*x\s*([\d.,]+)\s*x\s*([\d.,]+)/im,
  );
  const blank = text.match(/Blank\s+Size\s+([\d.,]+)\s*x\s*([\d.,]+)/i);
  let dims = size ? size.slice(1, 4).map(num) : null;
  // Die-cut sheet ghi Size 0x0x0: kích thước thật là Blank Size (dài x rộng), cao = 0.
  if ((!dims || dims.every((v) => v === 0)) && blank) {
    dims = [num(blank[1]), num(blank[2]), 0];
  }
  const tolerance = get(/Tolerance\s+\+\/-\s*([\d.]+)/i);
  return {
    type: "Drawing",
    pn: get(/ERP\s*No\.\s*(\d{9,10})/i),
    rev: get(/\bRev\.\s+(\d{2}[A-Z]?)\b/),
    material: clean(get(/^Material[ \t]+(.+)$/im)),
    color: clean(get(/^Color[ \t]*(.*?)[ \t]*Drawn\s+By/im)),
    finishing: clean(get(/Finishing[ \t]*(.*)$/im)),
    dimension: dims && { values: dims, tolerance: tolerance && num(tolerance) },
  };
}

// Đọc thông tin SIR (Sample Inspection Report).
function parseSir(text) {
  const lines = text.split(/\r?\n/);
  const idLine = text.match(/^\s*(\d{9,10})\s+(\d{2}[A-Z]?)\s*$/m);
  const material = text.match(/(\S*gsm[^\n]*?flute\)?)/i);

  // Dòng bảng Test Details: "<nhãn> ... ±2mm <tiêu chuẩn> <mẫu 1> ...".
  let tolerance = null;
  const dimRow = (name) => {
    const re = new RegExp(label(name), "i");
    for (const line of lines) {
      const m = re.test(line) && line.match(/±\s*([\d.]+)\s*mm\s+([\d,.]+)/);
      if (m) {
        tolerance ??= num(m[1]);
        return num(m[2]);
      }
    }
    return null;
  };
  const values = ["Length", "Width", "Height"].map(dimRow);

  // Ô giá trị nằm giữa nhãn và câu "Committed to follow TTI color standard".
  const rowValue = (name) =>
    clean(
      text.match(
        new RegExp(
          `^\\*?${label(name)}[ \\t]*(.*?)[ \\t]*${label("Committed")}`,
          "m",
        ),
      )?.[1],
    );

  return {
    type: "SIR",
    pn: idLine?.[1] ?? null,
    rev: idLine?.[2] ?? null,
    material: clean(material?.[1]),
    color: rowValue("Color"),
    glossUnit: rowValue("Gloss Unit"),
    dimension: values.every((v) => v !== null) ? { values, tolerance } : null,
    sirResult: parseSirResults(lines),
  };
}

// Các dòng của bảng Test Details trong form SIR (theo thứ tự in trên form).
// "Ink Colorfastness" đứng trước "Color" vì nó cũng chứa chữ "Color".
const SIR_MEASURED_ROWS = [
  "Length",
  "Width",
  "Height",
  "Top flap",
  "Bottom flat",
  "Brusting Strength",
  "Edge Crush Strength",
  "Weight",
];
const SIR_CHECKBOX_ROWS = [
  "GS1",
  "Ink Colorfastness",
  "Color",
  "Abrasion",
  "Surface Finishing",
  "Gloss Unit",
];
const NUMBER = /^\d[\d,]*(?:\.\d+)?$/;

// Đọc cột Result của SIR và tự kiểm tra lại số đo so với tiêu chuẩn.
// Dòng đo: "<nhãn> ±2mm <tiêu chuẩn> <mẫu 1> <mẫu 2> <mẫu 3> <trung bình> PASS|FAIL|N/A".
// Dòng ô tick: "... ✔ N/A" = tick ô Đạt, "... N/A ✔" = tick ô N/A.
function parseSirResults(lines) {
  const NA = label("N/A");
  const WS = "[\\s\\x00-\\x1f]*"; // font lệch dùng ký tự điều khiển thay khoảng trắng
  const resultRe = new RegExp(
    `(?:^|\\s)(${label("PASS")}|${label("FAIL")}|${NA})${WS}$`,
  );
  // Dòng đo: nhãn ở đầu dòng và có cột Result ở cuối.
  const findLine = (name) =>
    lines.find(
      (line) =>
        new RegExp(`^${WS}${label(name)}`).test(line) && resultRe.test(line),
    );
  // Dòng ô tick: kết thúc bằng "N/A"/"✔" và không có "±". Nhãn có thể nằm
  // ở dòng text khác (font lệch) nên lấy theo thứ tự cố định của form.
  const checkboxLines = lines.filter(
    (line) => new RegExp(`${NA}${WS}✔?${WS}$`).test(line) && !/±/.test(line),
  );

  const rows = [];
  for (const name of SIR_MEASURED_ROWS) {
    const line = findLine(name);
    if (!line) {
      rows.push({ name, result: "?", ok: false, note: "Không đọc được dòng này" });
      continue;
    }
    const token = line.match(resultRe)[1];
    const result = new RegExp(`^${NA}$`).test(token)
      ? "N/A"
      : new RegExp(`^${label("FAIL")}$`).test(token)
        ? "FAIL"
        : "PASS";
    const row = { name, result, ok: result !== "FAIL", note: "" };
    if (result === "FAIL") row.note = "SIR ghi FAIL";

    // Lấy 5 số cuối dòng: tiêu chuẩn, 3 mẫu, trung bình.
    const tokens = line.replace(resultRe, "").trim().split(/\s+/);
    const tail = [];
    while (tokens.length && NUMBER.test(tokens.at(-1))) tail.unshift(num(tokens.pop()));
    const tol = line.match(/±\s*([\d.]+)\s*(mm|%)/);
    const isMin = /Brusting|Edge Crush/.test(name); // tiêu chuẩn dạng "≥"
    if (result === "PASS" && tail.length === 5 && (tol || isMin)) {
      const [std, ...samples] = tail.slice(0, 4);
      const limit = tol && (tol[2] === "%" ? (std * num(tol[1])) / 100 : num(tol[1]));
      const bad = samples.filter((s) =>
        isMin ? s < std : Math.abs(s - std) > limit + 1e-9,
      );
      if (bad.length) {
        row.ok = false;
        row.note = `SIR ghi PASS nhưng mẫu ${bad.join(", ")} ngoài chuẩn ${std} ${isMin ? "(≥)" : `±${tol[1]}${tol[2]}`}`;
      }
    }
    rows.push(row);
  }

  SIR_CHECKBOX_ROWS.forEach((name, i) => {
    const line =
      checkboxLines.length === SIR_CHECKBOX_ROWS.length ? checkboxLines[i] : null;
    const tickPass = line && new RegExp(`✔${WS}${NA}`).test(line);
    const tickNa = line && new RegExp(`${NA}${WS}✔`).test(line);
    let row;
    if (!line) row = { result: "?", ok: false, note: "Không đọc được dòng này" };
    else if (tickPass && tickNa) row = { result: "?", ok: false, note: "Tick cả 2 ô" };
    else if (tickPass) row = { result: "PASS", ok: true, note: "" };
    else if (tickNa) row = { result: "N/A", ok: true, note: "" };
    else row = { result: "?", ok: false, note: "Chưa tick ô nào" };
    rows.push({ name, ...row });
  });

  return { rows, allPass: rows.every((r) => r.ok) };
}

const expectedGloss = (finishing) =>
  GLOSS_BY_FINISHING.find(({ pattern }) => pattern.test(finishing || ""))
    ?.gloss ?? "";

const formatDim = (d) =>
  d
    ? `${d.values.join(" x ")} mm${d.tolerance != null ? ` (±${d.tolerance})` : ""}`
    : "";

// Mẫu khoanh đỏ: ô nhãn (đứng riêng, hoặc dạng font lệch) và ô chứa đúng giá trị SIR.
const labelCells = (...names) =>
  names.map(
    (n) =>
      new RegExp(
        `^\\s*\\*?(?:${escapeRe(n)}\\s*[:/.]?\\s*$|${escapeRe(shift31(n))})`,
      ),
  );
const valueCell = (v) =>
  v ? [new RegExp(`^\\s*${escapeRe(v).replace(/ /g, "\\s*")}\\s*$`)] : [];

// So sánh bản vẽ với SIR; trả về từng mục kèm giá trị hai bên.
// PASS chỉ khi giống hệt nhau (chỉ gộp khoảng trắng thừa do tách text PDF).
function compareDocs(drawing, sir) {
  const same = (a, b) => !!a && clean(a) === clean(b);
  const gloss = expectedGloss(drawing.finishing);
  const dimOk =
    !!drawing.dimension &&
    !!sir.dimension &&
    drawing.dimension.values.every((v, i) => v === sir.dimension.values[i]) &&
    drawing.dimension.tolerance === sir.dimension.tolerance;

  return [
    {
      name: "P/N",
      drawing: drawing.pn,
      sir: sir.pn,
      ok: same(drawing.pn, sir.pn),
      patterns: [...labelCells("TTI P/N"), ...valueCell(sir.pn)],
    },
    {
      name: "Revision",
      drawing: drawing.rev,
      sir: sir.rev,
      ok: same(drawing.rev, sir.rev),
      patterns: [...labelCells("Rev"), ...valueCell(sir.rev)],
    },
    {
      name: "Material",
      drawing: drawing.material,
      sir: sir.material,
      ok: same(drawing.material, sir.material),
      patterns: valueCell(sir.material),
    },
    {
      // Ô trống và "N/A" đều nghĩa là không có màu.
      name: "Color",
      drawing: drawing.color || "N/A",
      sir: sir.color || "N/A",
      ok: drawing.color === sir.color,
      patterns: [...labelCells("Color"), ...valueCell(sir.color)],
    },
    {
      name: "Dimension",
      drawing: formatDim(drawing.dimension),
      sir: formatDim(sir.dimension),
      ok: dimOk,
      patterns: [],
      // Khoanh cả dòng bảng (nhãn + ±mm), tránh chữ "Overall Width/" lạc ở dòng Color.
      rowPatterns: [
        new RegExp(
          `^\\s*(?:${label("Length")}|${label("Width")}|${label("Height")}).*±\\s*[\\d.]+\\s*mm`,
        ),
      ],
    },
    {
      name: "Gloss Unit",
      drawing: `${drawing.finishing || "N/A"} → ${gloss || "N/A"}`,
      sir: sir.glossUnit || "N/A",
      ok: gloss === sir.glossUnit,
      patterns: [...labelCells("Gloss Unit"), ...valueCell(sir.glossUnit)],
    },
  ];
}

// Đọc text, fallback OCR nếu text vector không có P/N.
async function processPDF(filePath) {
  console.log(`Đang phân tích: ${path.basename(filePath)}...`);
  let text = await extractTextFromPDF(filePath);
  const parse = (t) => (isDrawing(t) ? parseDrawing(t) : parseSir(t));
  let doc = parse(text);

  if (!doc.pn) {
    console.log("Text PDF thiếu P/N, thử OCR...");
    try {
      text = await extractTextWithOCR(filePath);
      doc = parse(text);
    } catch (error) {
      console.warn(
        `[OCR] Không thể đọc ảnh trong ${path.basename(filePath)}: ${error.message}`,
      );
    }
  }
  return { ...doc, filePath };
}

// Tạo bản sao SIR và khoanh đỏ các dòng liên quan đến những mục mismatch.
async function highlightSirMismatches(sirFilePath, mismatches) {
  if (!mismatches.length) return null;

  const pdfBytes = fs.readFileSync(sirFilePath);
  const outputPdf = await PDFDocument.load(pdfBytes);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const sourcePdf = await getDocument({
    data: new Uint8Array(pdfBytes),
    disableWorker: true,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  }).promise;

  for (let pageIndex = 1; pageIndex <= sourcePdf.numPages; pageIndex++) {
    const sourcePage = await sourcePdf.getPage(pageIndex);
    const content = await sourcePage.getTextContent();
    const outputPage = outputPdf.getPage(pageIndex - 1);
    const box = (cells) => {
      const left = Math.min(...cells.map((c) => c.x));
      const right = Math.max(...cells.map((c) => c.x + c.width));
      outputPage.drawRectangle({
        x: left - 2,
        y: cells[0].y - 3,
        width: Math.max(right - left + 4, 8),
        height: Math.max(...cells.map((c) => c.height)) + 6,
        borderColor: rgb(1, 0, 0),
        borderWidth: 1.5,
        opacity: 0.95,
      });
    };

    // Gom ô theo dòng (cùng y) để khoanh được cả dòng bảng.
    const rows = new Map();
    for (const item of content.items) {
      const text = item.str || "";
      if (!text.trim()) continue;
      const y = item.transform?.[5] || 0;
      const rowKey = [...rows.keys()].find((key) => Math.abs(key - y) < 2) ?? y;
      if (!rows.has(rowKey)) rows.set(rowKey, []);
      rows.get(rowKey).push({
        text,
        x: item.transform?.[4] || 0,
        y,
        width: item.width || 0,
        height: Math.abs(item.transform?.[3] || 10),
      });
    }

    for (const cells of rows.values()) {
      cells.sort((a, b) => a.x - b.x);
      const rowText = cells.map((c) => c.text).join(" ");
      if (mismatches.some((m) => m.rowPatterns?.some((p) => p.test(rowText)))) {
        box(cells);
        continue;
      }
      for (const cell of cells) {
        if (mismatches.some((m) => m.patterns.some((p) => p.test(cell.text)))) {
          box([cell]);
        }
      }
    }
  }

  const outputPath = path.join(
    HIGHLIGHTED_DIR,
    `${path.basename(sirFilePath, path.extname(sirFilePath))}_highlighted.pdf`,
  );
  fs.mkdirSync(HIGHLIGHTED_DIR, { recursive: true });
  fs.writeFileSync(outputPath, await outputPdf.save());
  return outputPath;
}

// So sánh một cặp file: tự nhận diện file nào là bản vẽ, file nào là SIR.
async function comparePDFs(file1Path, file2Path) {
  console.log("==============================================");
  const docs = [await processPDF(file1Path), await processPDF(file2Path)];
  const drawing = docs.find((d) => d.type === "Drawing");
  const sir = docs.find((d) => d.type === "SIR");
  if (!drawing || !sir) {
    throw new Error(
      `Cần 1 bản vẽ (có ERP No.) và 1 SIR, nhận được: ${docs.map((d) => `${path.basename(d.filePath)}=${d.type}`).join(", ")}`,
    );
  }

  const checks = compareDocs(drawing, sir);
  console.log(`Bản vẽ: ${path.basename(drawing.filePath)}`);
  console.log(`SIR   : ${path.basename(sir.filePath)}`);
  console.log("----------------------------------------------");
  checks.forEach((c, i) => {
    console.log(`${i + 1}. ${c.name.padEnd(10)}: ${c.ok ? "PASS" : "FAIL"}`);
    console.log(`     Bản vẽ: ${c.drawing || "Không tìm thấy"}`);
    console.log(`     SIR   : ${c.sir || "Không tìm thấy"}`);
  });
  const { rows: sirRows, allPass: sirOk } = sir.sirResult;
  console.log(`${checks.length + 1}. SIR Result: ${sirOk ? "PASS" : "FAIL"}`);
  for (const r of sirRows) {
    console.log(
      `     ${r.ok ? " " : "✘"} ${r.name.padEnd(20)}: ${r.result}${r.note ? `  ← ${r.note}` : ""}`,
    );
  }

  if (!sirOk) {
    const failed = sirRows.filter((r) => !r.ok);
    checks.push({
      name: "SIR Result",
      drawing: "",
      sir: failed.map((r) => `${r.name}: ${r.note}`).join("; "),
      ok: false,
      patterns: [],
      rowPatterns: failed.map((r) => new RegExp(`^\\s*\\*?${label(r.name)}`)),
    });
  }

  const mismatches = checks
    .filter((c) => !c.ok)
    .map(({ name, drawing: file1, sir: file2, patterns, rowPatterns }) => ({
      name,
      file1,
      file2,
      patterns,
      rowPatterns,
    }));
  const highlightedPath = await highlightSirMismatches(
    sir.filePath,
    mismatches,
  );
  if (highlightedPath) console.log(`SIR mismatch highlight: ${highlightedPath}`);

  return { isPass: mismatches.length === 0, mismatches, highlightedPath };
}

// Gom các PDF trong thư mục theo 9 số đầu của tên file.
function groupPDFsByPrefix(dir) {
  const groups = new Map();
  for (const name of fs.readdirSync(dir)) {
    if (path.extname(name).toLowerCase() !== ".pdf") continue;
    const prefix = name.match(/^\d{9}/)?.[0];
    if (!prefix) {
      console.warn(`Bỏ qua (không có 9 số đầu): ${name}`);
      continue;
    }
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(path.join(dir, name));
  }
  return groups;
}

// So sánh từng cặp file có cùng 9 số đầu trong thư mục.
async function compareFolder(dir) {
  const summary = [];
  for (const [prefix, files] of groupPDFsByPrefix(dir)) {
    if (files.length !== 2) {
      console.warn(
        `\n[${prefix}] Cần đúng 2 file để so sánh, tìm thấy ${files.length}: ${files.map((f) => path.basename(f)).join(", ")}`,
      );
      summary.push({ prefix, status: `SKIP (${files.length} file)` });
      continue;
    }
    try {
      const result = await comparePDFs(files[0], files[1]);
      summary.push({
        prefix,
        status: result.isPass
          ? "PASS"
          : `FAIL: ${result.mismatches.map((m) => m.name).join(", ")}`,
      });
    } catch (err) {
      console.error(`[${prefix}] Lỗi:`, err.message);
      summary.push({ prefix, status: `ERROR: ${err.message}` });
    }
  }

  console.log("==============================================");
  console.log("TỔNG KẾT:");
  for (const { prefix, status } of summary) console.log(`  ${prefix}: ${status}`);
  return summary;
}

// Chỉ chạy CLI khi gọi trực tiếp, không chạy khi server.js require file này.
if (require.main === module) {
  const [arg1, arg2] = process.argv.slice(2);
  const run = () => {
    if (arg1 && arg2) {
      if (!fs.existsSync(arg1) || !fs.existsSync(arg2)) {
        throw new Error("Không tìm thấy một hoặc cả hai file PDF được truyền vào.");
      }
      return comparePDFs(arg1, arg2);
    }
    const dir = arg1 || SAMPLE_DIR;
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(
        'Cách dùng: node index.js [thư_mục]  hoặc  node index.js "file1.pdf" "file2.pdf"',
      );
    }
    return compareFolder(dir);
  };
  Promise.resolve()
    .then(run)
    .catch((err) => {
      console.error("Lỗi:", err.message || err);
      process.exitCode = 1;
    });
}

module.exports = {
  comparePDFs,
  compareFolder,
  groupPDFsByPrefix,
  parseDrawing,
  parseSir,
  parseSirResults,
  compareDocs,
  extractTextFromPDF,
};
