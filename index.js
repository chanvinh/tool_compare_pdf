const fs = require("fs");
const path = require("path");
const Tesseract = require("tesseract.js");
const { PDFDocument, rgb } = require("pdf-lib");

const SAMPLE_DIR = path.join(__dirname, "sample_pdfs");
const HIGHLIGHTED_DIR = path.join(__dirname, "highlighted_results");
const STANDARD_FONT_DATA_URL = `${path.dirname(require.resolve("pdfjs-dist/package.json"))}${path.sep}standard_fonts${path.sep}`;

// Chuẩn hóa text để so sánh không phụ thuộc viết hoa/thường hoặc khoảng trắng.
function normalizeText(text) {
  if (!text) return "";
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

// Chuẩn hóa material bằng cách bỏ khoảng trắng và chuẩn hóa dấu phân cách.
function normalizeMaterial(text) {
  if (!text) return "";
  return text
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[;,:]+/g, ";");
}

// Chuẩn hóa màu để so sánh các chuỗi màu đã trích xuất.
function normalizeColor(text) {
  if (!text) return "";
  return text.replace(/\s+/g, "").toLowerCase();
}

// Chuyển chuỗi số dùng dấu phẩy thập phân thành number.
function normalizeDimensionNumber(value) {
  return Number(String(value).replace(",", "."));
}

// So sánh ba kích thước theo thứ tự Length x Height x Width.
function dimensionValuesMatch(first, second) {
  if (!first || !second || first.length !== 3 || second.length !== 3)
    return false;
  return (
    first[0] === second[0] &&
    ((first[1] === second[1] && first[2] === second[2]) ||
      (first[1] === second[2] && first[2] === second[1]))
  );
}

// Lấy Gloss unit từ SIR; ưu tiên giá trị GU số vì text layer có thể đảo cột.
function extractGlossUnit(rawText) {
  if (!rawText) return null;

  const numericGloss = rawText.match(
    /\b(\d+(?:[.,]\d+)?\s*-\s*\d+(?:[.,]\d+)?\s*GU)\b/i,
  );
  if (numericGloss) {
    return numericGloss[1].replace(/\s+/g, "").toUpperCase();
  }

  const sirMatch = rawText.match(
    /Gloss\s+unit[\s\S]{0,120}?\b(N\/A|\d+(?:[.,]\d+)?(?:\s*-\s*\d+(?:[.,]\d+)?)?\s*GU?)\b/i,
  );
  return sirMatch ? sirMatch[1].replace(/\s+/g, "").toUpperCase() : null;
}

// Lấy Gloss level từ dòng Gloss Coating của OP.
function extractGlossLevel(rawText) {
  if (!rawText) return null;
  const opMatch = rawText.match(
    /Gloss\s+Coating\s+Gloss\s+level\s+(\d+(?:[.,]\d+)?(?:\s*-\s*\d+(?:[.,]\d+)?)?)\s*GU?/i,
  );
  return opMatch ? `${opMatch[1].replace(/\s+/g, "")}GU` : null;
}

// So sánh Gloss unit của SIR với Gloss level của OP.
function glossUnitAndLevelMatch(glossUnit, glossLevel) {
  if (!glossUnit || !glossLevel) return false;
  return (
    glossUnit.replace(/\s+/g, "").toUpperCase() ===
    glossLevel.replace(/\s+/g, "").toUpperCase()
  );
}

// Kiểm tra tất cả trạng thái Result trong SIR đều phải là PASS.
function extractSirResultCheck(rawText) {
  if (!rawText) return { results: [], allPass: false };

  const results = [
    ...rawText.matchAll(/(?:^|\n)[^\n]*\b(PASS|FAIL)\b\s*$/gim),
  ].map((match) => match[1].toUpperCase());
  return {
    results,
    allPass: results.length > 0 && results.every((result) => result === "PASS"),
  };
}

// Trích xuất kích thước và tolerance từ dạng chuỗi OP hoặc dạng bảng SIR.
function extractDimension(rawText) {
  if (!rawText) return null;

  const text = rawText.replace(/[×*]/g, "x").replace(/\u00b1/g, "+-");
  const number = "(\\d+(?:[.,]\\d+)?)";
  const triple = new RegExp(
    `${number}\\s*x\\s*${number}\\s*x\\s*${number}\\s*mm(?:\\s*\\(\\s*(?:\\+/-|\\+\\-|±)\\s*(\\d+(?:[.,]\\d+)?)\\s*mm?\\s*\\))?`,
    "i",
  );

  const dimensionLines = text.split(/\r?\n/);
  const findTableValue = (label) => {
    const line = dimensionLines.find((value) =>
      new RegExp(label, "i").test(value),
    );
    if (!line) return null;
    const match = line.match(
      /(?:±|\+\-|\+\/-?)\s*\d+(?:[.,]\d+)?\s*mm\s+(\d{2,4})\b/i,
    );
    return match ? normalizeDimensionNumber(match[1]) : null;
  };

  const tableLength = findTableValue("(?:length|chiều\\s*dài|dài)");
  const tableWidth = findTableValue("(?:width|chiều\\s*rộng|rộng)");
  const tableHeight = findTableValue("(?:height|chiều\\s*cao|cao)");
  if (tableLength !== null && tableWidth !== null && tableHeight !== null) {
    const toleranceMatch = text.match(
      /(?:±|\+\-|\+\/-?)\s*(\d+(?:[.,]\d+)?)\s*mm/i,
    );
    const tolerance = toleranceMatch
      ? normalizeDimensionNumber(toleranceMatch[1])
      : null;
    const values = [tableLength, tableHeight, tableWidth];
    return {
      values,
      tolerance,
      display: `${values.join("x")} mm${tolerance !== null ? ` (+-${tolerance}mm)` : ""}`,
    };
  }

  const findLabeledValue = (label) => {
    const match = text.match(new RegExp(`${label}[^\\d]{0,100}${number}`, "i"));
    return match ? normalizeDimensionNumber(match[1]) : null;
  };

  const length = findLabeledValue("(?:length|chiều\\s*dài)");
  const width = findLabeledValue("(?:width|chiều\\s*rộng)");
  const height = findLabeledValue("(?:height|chiều\\s*cao)");

  if (length !== null && width !== null && height !== null) {
    const labeledScope = text.slice(
      Math.max(0, text.search(/(?:dimension|kích\s*thước)/i)),
      Math.max(0, text.search(/(?:dimension|kích\s*thước)/i)) + 700,
    );
    const toleranceMatch =
      labeledScope.match(
        /(?:tolerance|tol\.?|[±+\-]\s*\/\s*[\-+])[^\d]{0,30}(\d+(?:[.,]\d+)?)/i,
      ) ||
      labeledScope.match(/[±]\s*(\d+(?:[.,]\d+)?)/i) ||
      labeledScope.match(/\+\-\s*(\d+(?:[.,]\d+)?)/i);
    const tolerance = toleranceMatch
      ? normalizeDimensionNumber(toleranceMatch[1])
      : null;
    return {
      values: [length, height, width],
      tolerance,
      display: `${[length, height, width].join("x")} mm${tolerance !== null ? ` (+-${tolerance}mm)` : ""}`,
    };
  }

  const tableRows = [
    ...text.matchAll(
      new RegExp(
        `(?:^|\\n)\\s*${number}(?:\\s+${number}){3,}\\s+PASS\\b`,
        "gi",
      ),
    ),
  ];
  if (tableRows.length >= 3) {
    const values = tableRows
      .slice(0, 3)
      .map((row) => normalizeDimensionNumber(row[1]));
    const toleranceMatch = text.match(/(?:±|\+\-)\s*(\d+(?:[.,]\d+)?)\s*mm/i);
    const tolerance = toleranceMatch
      ? normalizeDimensionNumber(toleranceMatch[1])
      : null;
    const orderedValues = [values[0], values[2], values[1]];
    return {
      values: orderedValues,
      tolerance,
      display: `${orderedValues.join("x")} mm${tolerance !== null ? ` (+-${tolerance}mm)` : ""}`,
    };
  }

  const dimensionLabel = text.match(/(?:dimension|size)\b[\s:,-]*/i);
  const scopedText = dimensionLabel
    ? text.slice(dimensionLabel.index, dimensionLabel.index + 500)
    : text;
  const match = scopedText.match(triple);
  if (!match) return null;

  const values = match.slice(1, 4).map(normalizeDimensionNumber);
  const tolerance = match[4] ? normalizeDimensionNumber(match[4]) : null;
  return {
    values,
    tolerance,
    display: `${values.join("x")} mm${tolerance !== null ? ` (+-${tolerance}mm)` : ""}`,
  };
}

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
    const rows = new Map();
    for (const item of content.items) {
      const text = item.str || "";
      if (!text.trim()) continue;
      const x = item.transform ? item.transform[4] : 0;
      const y = item.transform ? item.transform[5] : 0;
      const rowKey = [...rows.keys()].find((key) => Math.abs(key - y) < 2) ?? y;
      if (!rows.has(rowKey)) rows.set(rowKey, []);
      rows.get(rowKey).push({ x, text });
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
    const {
      data: { text },
    } = await (async () => {
      await page.render({
        canvasContext: canvas.getContext("2d"),
        viewport,
      }).promise;
      return Tesseract.recognize(canvas.toBuffer("image/png"), "eng", {
        logger: () => {},
      });
    })();
    fullText += `\n--- Page ${i} ---\n` + text;
  }
  return fullText;
}

// Lấy mã P/N từ trường có nhãn hoặc từ mẫu số TTI.
function extractPN(rawText) {
  if (!rawText) return null;

  const labeled = rawText.match(
    /(?:TTI\s*P\s*\/\s*N|P\s*\/\s*N|Mã\s*TTI)\s*[:：]?\s*(\d{8,10}(?:-[0-9]{2}[A-Z])?)/i,
  );
  if (labeled) return labeled[1];

  const ttiStyle = rawText.match(/\b(91\d{7,8}(?:-[0-9]{2}[A-Z])?)\b/i);
  if (ttiStyle) return ttiStyle[1];

  return null;
}

// Lấy thông tin material từ dòng specification hoặc trường Material.
function extractMaterial(rawText) {
  if (!rawText) return null;

  const spec = rawText.match(
    /(\d+\s*gsm\s*\+[\s\S]{0,160}?(?:flute|fl)\b\)?)/i,
  );
  if (spec) {
    return spec[1].replace(/\s+/g, " ").trim();
  }

  const afterLabel = rawText.match(
    /(?:Material|Vật\s*liệu)\s*[:：]\s*([^\r\n|]{3,200})/i,
  );
  if (afterLabel) {
    const value = afterLabel[1].trim();
    if (!/^(vật liệu|test details|parameter|thông số)/i.test(value)) {
      return value;
    }
  }

  return null;
}

// Lấy mã màu được ghi ngay sau nhãn COLOR, không phụ thuộc mã cụ thể.
function extractColorCode(rawText) {
  const match =
    rawText.match(/\bP\s*\/\s*N\b[\s\S]{0,100}?\b(\d+[A-Z]?C)\b/i) ||
    rawText.match(/\b(\d+[A-Z]?C)\b(?![^\n]*PMS)/i);
  return match ? match[1].replace(/\s+/g, "").toUpperCase() : null;
}

// Gom các thành phần màu đi kèm như CMYK và PMS từ nội dung PDF.
function extractColorComponents(rawText) {
  const components = [];
  if (/\bC\s*M\s*Y\s*K\b|\bCMYK\b/i.test(rawText)) {
    components.push("CMYK");
  }

  const pms = rawText.match(/\bPMS\s*(\d+\s*[A-Z]?C)\b/i);
  if (pms) components.push(`PMS${pms[1].replace(/\s+/g, "").toUpperCase()}`);
  return components;
}

// Trích xuất một mô tả màu tổng quát để so sánh SIR với OP.
function extractColor(rawText) {
  if (!rawText) return null;

  const completeSpecs = rawText.matchAll(/\b([A-Z0-9-]+)\s*\(([^)]+)\)/gi);
  for (const completeSpec of completeSpecs) {
    const code = completeSpec[1];
    const details = completeSpec[2];
    if (
      /\d+[A-Z]?C\b/i.test(code) &&
      /(?:CMYK|PMS|\bC\s*M\s*Y\s*K\b)/i.test(details)
    ) {
      return completeSpec[0].replace(/\s+/g, "").toUpperCase();
    }
  }

  const code = extractColorCode(rawText);
  if (!code) return null;

  const components = extractColorComponents(rawText);
  return components.length ? `${code}(${components.join("+")})` : code;
}

// Xác định PDF là file OP/artwork dựa trên tên file.
function isArtworkFile(filePath, rawText = "") {
  const name = path.basename(filePath || "");
  return (
    /_OP/i.test(name) ||
    /UK\(VN\)/i.test(name) ||
    /Gloss\s+Coating\s+Gloss\s+level/i.test(rawText) ||
    /\bSIZE\s+\d+\s*x\s*\d+\s*x\s*\d+\s*mm/i.test(rawText)
  );
}

// Xác định PDF là file SIR dựa trên tên file.
function isSirFile(filePath, rawText = "") {
  return (
    /SIR/i.test(path.basename(filePath || "")) ||
    /SampleInspectionReport|Gloss\s+unit|Dimension\s*\(mm\)/i.test(rawText)
  );
}

/**
 * Artwork (OP): title block tách 2 ô
 * - Revision: 01 (nhãn REVISION / EDITION)
 * - Edition: chữ cái trong ô màu kế bên (A)
 * Ghép để so với SIR: 01 + A → 01A
 */
function extractRevFromArtwork(rawText) {
  if (!rawText) return { revision: null, edition: null, rev: null };

  const reversedBlock = rawText.match(
    /\b(\d{2})\s+([A-Z])\s+100\s*%\s+BLUE\b/i,
  );
  if (reversedBlock) {
    return {
      revision: reversedBlock[1],
      edition: reversedBlock[2].toUpperCase(),
      rev: `${reversedBlock[1]}${reversedBlock[2].toUpperCase()}`,
    };
  }

  const namedBlock = rawText.match(
    /\bBLUE\s+([A-Z])\s+100\s*%\s*(\d{2})\s+EDITION\b/i,
  );
  if (namedBlock) {
    return {
      revision: namedBlock[2],
      edition: namedBlock[1].toUpperCase(),
      rev: `${namedBlock[2]}${namedBlock[1].toUpperCase()}`,
    };
  }

  const block = rawText.match(/\b([A-Z])\s+100\s*%\s+(\d{2})\s+EDITION\b/i);
  if (block) {
    const edition = block[1].toUpperCase();
    const revision = block[2];
    return { revision, edition, rev: `${revision}${edition}` };
  }

  const revNum = rawText.match(/\b(\d{2})\s*EDITION\b/i);
  const letter = rawText.match(/\bBLUE\s+([A-Z])\b/i);
  if (revNum && letter) {
    const revision = revNum[1];
    const edition = letter[1].toUpperCase();
    return { revision, edition, rev: `${revision}${edition}` };
  }

  if (revNum) {
    return { revision: revNum[1], edition: null, rev: revNum[1] };
  }

  return { revision: null, edition: null, rev: null };
}

/**
 * SIR: ô Rev gộp chung (01A) = revision 01 + edition A
 */
function extractRevFromSir(rawText) {
  if (!rawText) return { revision: null, edition: null, rev: null };

  const code = rawText.match(/\b(\d{2})([A-Z])\b/);
  if (code) {
    const revision = code[1];
    const edition = code[2].toUpperCase();
    return { revision, edition, rev: `${revision}${edition}` };
  }

  return { revision: null, edition: null, rev: null };
}

// Chọn parser revision phù hợp, có fallback giữa OP và SIR.
function extractRev(rawText, filePath) {
  if (isArtworkFile(filePath, rawText)) {
    const fromArt = extractRevFromArtwork(rawText);
    if (fromArt.rev) return fromArt;
    return extractRevFromSir(rawText);
  }
  if (isSirFile(filePath, rawText)) {
    const fromSir = extractRevFromSir(rawText);
    if (fromSir.rev) return fromSir;
    return extractRevFromArtwork(rawText);
  }
  const fromSir = extractRevFromSir(rawText);
  if (fromSir.rev) return fromSir;
  return extractRevFromArtwork(rawText);
}

// Gom toàn bộ giá trị cần so sánh của một PDF vào một object.
function parsePDFMetadata(rawText, filePath) {
  const { revision, edition, rev } = extractRev(rawText, filePath);
  const sirResult = isSirFile(filePath, rawText)
    ? extractSirResultCheck(rawText)
    : null;
  return {
    pn: extractPN(rawText),
    revision,
    edition,
    rev,
    material: extractMaterial(rawText),
    color: extractColor(rawText),
    dimension: extractDimension(rawText),
    glossUnit: isSirFile(filePath, rawText) ? extractGlossUnit(rawText) : null,
    glossLevel: isArtworkFile(filePath, rawText)
      ? extractGlossLevel(rawText)
      : null,
    sirResult,
    rawText,
  };
}

// Xử lý một file PDF: đọc text, fallback sang OCR, rồi trích xuất metadata.
async function processPDF(filePath) {
  console.log(`\nĐang phân tích: ${path.basename(filePath)}...`);
  let text = await extractTextFromPDF(filePath);

  const vectorMetadata = parsePDFMetadata(text, filePath);
  const needsOCR =
    !text ||
    text.trim().length < 20 ||
    !vectorMetadata.pn ||
    !vectorMetadata.material;

  if (needsOCR) {
    console.log(
      "Text PDF thiếu trường chính, kích hoạt OCR để đọc nội dung trong ảnh...",
    );
    try {
      text = await extractTextWithOCR(filePath);
      S;
    } catch (error) {
      console.warn(
        `[OCR] Không thể đọc ảnh trong ${path.basename(filePath)}: ${error.message}`,
      );
      console.warn(
        "[OCR] Giữ text vector; các trường nằm trong ảnh có thể không tìm thấy.",
      );
    }
  }

  return parsePDFMetadata(text, filePath);
}

// Kiểm tra một giá trị có xuất hiện trong text của PDF còn lại hay không.
function compareFieldInOtherDoc(
  value,
  otherRawText,
  normalizer = normalizeText,
) {
  if (!value || !otherRawText) return false;
  return normalizer(otherRawText).includes(normalizer(value));
}

// So sánh màu đã chuẩn hóa hoặc tìm màu trong text gốc khi thiếu metadata.
function colorsMatch(color1, color2) {
  const c1 = normalizeColor(color1);
  const c2 = normalizeColor(color2);
  if (c1 && c2) {
    return c1 === c2;
  }
  return false;
}

/** OP: 01 + A  ↔  SIR: 01A */
// Tạo một mã revision thống nhất cho OP và SIR.
function combinedRev(doc) {
  if (doc.rev) return normalizeText(doc.rev);
  if (doc.revision && doc.edition) {
    return normalizeText(`${doc.revision}${doc.edition}`);
  }
  return normalizeText(doc.revision);
}

// Tạo chuỗi revision dễ đọc để in ra terminal.
function formatRevDisplay(doc) {
  if (doc.revision && doc.edition) {
    return `${doc.rev}  (${doc.revision} + ${doc.edition})`;
  }
  return doc.rev || "Không tìm thấy";
}

// Hiển thị đúng tên trường Gloss theo loại tài liệu đã nhận diện.
function formatGlossDisplay(doc) {
  if (doc.glossUnit) return `Gloss unit: ${doc.glossUnit}`;
  if (doc.glossLevel) return `Gloss level: ${doc.glossLevel}`;
  return "Gloss: Không tìm thấy";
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
    const rows = new Map();

    for (const item of content.items) {
      const text = item.str || "";
      if (!text.trim()) continue;
      const x = item.transform ? item.transform[4] : 0;
      const y = item.transform ? item.transform[5] : 0;
      const rowKey = [...rows.keys()].find((key) => Math.abs(key - y) < 2) ?? y;
      if (!rows.has(rowKey)) rows.set(rowKey, []);
      rows.get(rowKey).push({
        x,
        y,
        width: item.width || 0,
        height: Math.abs(item.transform?.[3] || 10),
        text,
      });
    }

    for (const items of rows.values()) {
      for (const item of items) {
        const shouldHighlight = mismatches.some((mismatch) =>
          mismatch.patterns.some((pattern) => pattern.test(item.text)),
        );
        if (!shouldHighlight) continue;

        outputPage.drawRectangle({
          x: item.x - 2,
          y: item.y - 3,
          width: Math.max(item.width + 4, 8),
          height: item.height + 6,
          borderColor: rgb(1, 0, 0),
          borderWidth: 1.5,
          opacity: 0.95,
        });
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

// Chạy trích xuất và toàn bộ các phép so sánh giữa hai PDF.
async function comparePDFs(file1Path, file2Path) {
  console.log("==============================================");
  console.log("AUTOMATION CHECKER: P/N / REV / MATERIAL / COLOR ");
  console.log("==============================================");

  const doc1 = await processPDF(file1Path);
  const doc2 = await processPDF(file2Path);

  console.log("\n----------------------------------------------");
  console.log("THÔNG TIN TRÍCH XUẤT ĐƯỢC:");
  console.log("----------------------------------------------");
  console.log(`[File 1] ${path.basename(file1Path)}`);
  console.log(`  • P/N      : ${doc1.pn || "Không tìm thấy"}`);
  console.log(`  • Rev      : ${formatRevDisplay(doc1)}`);
  console.log(`  • Material : ${doc1.material || "Không tìm thấy"}`);
  console.log(`  • Color    : ${doc1.color || "Không tìm thấy"}`);
  console.log(
    `  • Dimension: ${doc1.dimension ? doc1.dimension.display : "Không tìm thấy"}`,
  );
  console.log(`  • ${formatGlossDisplay(doc1)}`);
  if (doc1.sirResult) {
    console.log(
      `  • SIR Result: ${doc1.sirResult.results.length ? doc1.sirResult.results.join(", ") : "Không tìm thấy"}`,
    );
  }

  console.log(`\n[File 2] ${path.basename(file2Path)}`);
  console.log(`  • P/N      : ${doc2.pn || "Không tìm thấy"}`);
  console.log(`  • Rev      : ${formatRevDisplay(doc2)}`);
  console.log(`  • Material : ${doc2.material || "Không tìm thấy"}`);
  console.log(`  • Color    : ${doc2.color || "Không tìm thấy"}`);
  console.log(
    `  • Dimension: ${doc2.dimension ? doc2.dimension.display : "Không tìm thấy"}`,
  );
  console.log(`  • ${formatGlossDisplay(doc2)}`);
  if (doc2.sirResult) {
    console.log(
      `  • SIR Result: ${doc2.sirResult.results.length ? doc2.sirResult.results.join(", ") : "Không tìm thấy"}`,
    );
  }

  console.log("\n----------------------------------------------");
  console.log("KẾT QUẢ KIỂM TRA ĐỘ KHỚP (CHECK RESULT):");
  console.log("----------------------------------------------");

  const pn1 = normalizeText(doc1.pn);
  const pn2 = normalizeText(doc2.pn);
  let pnMatch = false;
  if (pn1 && pn2) {
    pnMatch = pn1 === pn2;
  } else if (pn1) {
    pnMatch = compareFieldInOtherDoc(doc1.pn, doc2.rawText);
  } else if (pn2) {
    pnMatch = compareFieldInOtherDoc(doc2.pn, doc1.rawText);
  }

  console.log(`1. P/N Match        : ${pnMatch ? "PASS" : "FAIL / MISMATCH"}`);

  const rev1 = combinedRev(doc1);
  const rev2 = combinedRev(doc2);
  let revMatch = false;
  if (rev1 && rev2) {
    revMatch = rev1 === rev2;
  } else if (rev1) {
    revMatch = compareFieldInOtherDoc(rev1, doc2.rawText);
  } else if (rev2) {
    revMatch = compareFieldInOtherDoc(rev2, doc1.rawText);
  }
  console.log(`2. Rev Match        : ${revMatch ? "PASS" : "FAIL / MISMATCH"}`);

  const mat1 = normalizeMaterial(doc1.material);
  const mat2 = normalizeMaterial(doc2.material);
  let matMatch = false;
  if (mat1 && mat2) {
    matMatch = mat1 === mat2 || mat1.includes(mat2) || mat2.includes(mat1);
  } else if (mat1) {
    matMatch = compareFieldInOtherDoc(
      doc1.material,
      doc2.rawText,
      normalizeMaterial,
    );
  } else if (mat2) {
    matMatch = compareFieldInOtherDoc(
      doc2.material,
      doc1.rawText,
      normalizeMaterial,
    );
  }

  console.log(`3. Material Match   : ${matMatch ? "PASS" : "FAIL / MISMATCH"}`);

  const colorMatch = colorsMatch(doc1.color, doc2.color);
  console.log(
    `4. Color Match      : ${colorMatch ? "PASS" : "FAIL / MISMATCH"}`,
  );

  const dimensionMatch = dimensionValuesMatch(
    doc1.dimension && doc1.dimension.values,
    doc2.dimension && doc2.dimension.values,
  );
  console.log(
    `5. Dimension Match   : ${dimensionMatch ? "PASS" : "FAIL / MISMATCH"}`,
  );

  const sirDoc = [doc1, doc2].find((doc) => doc.glossUnit) || {};
  const opDoc = [doc1, doc2].find((doc) => doc.glossLevel) || {};
  const glossMatch = glossUnitAndLevelMatch(sirDoc.glossUnit, opDoc.glossLevel);
  console.log(
    `6. Gloss Match       : ${glossMatch ? "PASS" : "FAIL / MISMATCH"}`,
  );

  const mismatches = [];
  if (!pnMatch) {
    mismatches.push({
      name: "P/N",
      file1: doc1.pn,
      file2: doc2.pn,
      patterns: [
        /TTI\s*P\s*\/\s*N|P\s*\/\s*N|\b\d{8,10}(?:-[0-9]{2}[A-Z])?\b/i,
      ],
    });
  }
  if (!revMatch) {
    mismatches.push({
      name: "Revision",
      file1: formatRevDisplay(doc1),
      file2: formatRevDisplay(doc2),
      patterns: [/REV(?:ISION)?|EDITION|\b\d{2}[A-Z]\b/i],
    });
  }
  if (!matMatch) {
    mismatches.push({
      name: "Material",
      file1: doc1.material,
      file2: doc2.material,
      patterns: [/MATERIAL|MATERIAL|gsm|PET|ABS|flute/i],
    });
  }
  if (!colorMatch) {
    mismatches.push({
      name: "Color",
      file1: doc1.color,
      file2: doc2.color,
      patterns: [/^\s*Color\b|\bCMYK\b|\bPMS\b|\b\d+[A-Z]?C\b/i],
    });
  }
  if (!dimensionMatch) {
    mismatches.push({
      name: "Dimension",
      file1: doc1.dimension?.display,
      file2: doc2.dimension?.display,
      patterns: [/DIMENSION|LENGTH|WIDTH|HEIGHT|SIZE|\d+\s*x\s*\d+/i],
    });
  }
  if (!glossMatch) {
    mismatches.push({
      name: "Gloss",
      file1: sirDoc.glossUnit,
      file2: opDoc.glossLevel,
      patterns: [/GLOSS|\bGU\b/i],
    });
  }
  let highlightedPath = null;
  if (mismatches.length) {
    const sirFilePath = [
      { path: file1Path, doc: doc1 },
      { path: file2Path, doc: doc2 },
    ].find(({ doc }) => doc.sirResult)?.path;
    if (sirFilePath) {
      highlightedPath = await highlightSirMismatches(sirFilePath, mismatches);
      console.log(`SIR mismatch highlight: ${highlightedPath}`);
    }
  }

  console.log("----------------------------------------------\n");

  return {
    isPass: mismatches.length === 0,
    mismatches,
    highlightedPath: mismatches.length ? highlightedPath : null,
  };
}

const file1Path = process.argv[2];
const file2Path = process.argv[3];

if (!file1Path || !file2Path) {
  console.error(
    'Cách dùng: node index.js "C:\\path\\file1.pdf" "C:\\path\\file2.pdf"',
  );
  process.exitCode = 1;
} else if (!fs.existsSync(file1Path) || !fs.existsSync(file2Path)) {
  console.error("Không tìm thấy một hoặc cả hai file PDF được truyền vào.");
  process.exitCode = 1;
} else {
  comparePDFs(file1Path, file2Path).catch((err) => {
    console.error("Lỗi hệ thống:", err);
    process.exitCode = 1;
  });
}

module.exports = { comparePDFs };
