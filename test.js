// Chạy: npm test. Text mẫu lấy từ text layer của sample_pdfs (910010626, 921004601).
const assert = require("node:assert");
const { parseDrawing, parseSir, parseSirResults, compareDocs } = require("./index");

const drawing = parseDrawing(`Description GIFT BOX FOR RNKSRA01B 3D
ERP No. 910010626 Item ID Rev. 01
Size 292.00 x 90.00 x 125.00 (mm) First Model 011237025
Blank Size 502.00 x 455.00 (mm) Tolerance +/-2 (mm)
Material 350gsm+K3(350gsm+112gsm+ 250gsm; B flute)
Burst Test 165.00 lbs/sq.in ECT 30 lbs/in Finishing Matte Aqua-base
Color 2C Drawn By Benjamin.Yin Approved By Joe Deng`);

const sirText = `TTI P/N:
Rev.
910010626 01A
Vật liệu : 350gsm+K3(350gsm+112gsm+ 250gsm; B flute)
Length/ Chiều dài ±2mm 292 291 292 293 292.00 PASS
Width/ C hiều rộng ±2mm 90 90 91 89 90.00 PASS
Height/ Chiều cao ±2mm 125 125 124 126 125.00 PASS
*Color 2C BLACK + PMS158C Committed to follow TTI color standard N/A
Gloss Unit 20-30GU Committed to follow TTI color standard N/A
Abrasion 1000 Strokes Committed to follow TTI color standard ✔ N/A
Edge Surface Finishing crush strength (Lbs Matte Aqua-base /inch)/ Nén c ạ nh Committed to follow TTI color standard ✔ N/A
Corrugated,Brushed 10 ± 8 GU
20 ± 10 GU Milwaukee
Matte coating 25 ± 5 GU
Gloss coating 65 ± 10 GU for Reference`;

const failed = (checks) => checks.filter((c) => !c.ok).map((c) => c.name);

// Revision chỉ so số: 01 = 01A. Color phải giống hệt: 2C ≠ 2C BLACK + PMS158C.
assert.deepStrictEqual(failed(compareDocs(drawing, parseSir(sirText))), ["Color"]);
// Số revision khác nhau → FAIL.
assert.ok(failed(compareDocs(drawing, parseSir(sirText.replace("910010626 01A", "910010626 02A")))).includes("Revision"));

const goodSirText = sirText
  .replace("910010626 01A", "910010626 01")
  .replace("*Color 2C BLACK + PMS158C", "*Color 2C");
assert.deepStrictEqual(failed(compareDocs(drawing, parseSir(goodSirText))), []);

// Sai kích thước và gloss phải bị bắt.
const badSir = parseSir(
  goodSirText.replace("±2mm 125 ", "±2mm 126 ").replace("20-30GU", "55-75GU"),
);
assert.deepStrictEqual(failed(compareDocs(drawing, badSir)), [
  "Dimension",
  "Gloss Unit",
]);

// Bảng gloss đọc từ SIR: dòng chỉ có số bị bỏ qua, ± đổi thành khoảng.
assert.deepStrictEqual(
  parseSir(goodSirText).glossTable.map((r) => `${r.key}:${r.gloss}`),
  ["corrugated:2-18GU", "matte:20-30GU", "gloss:55-75GU"],
);
// Surface Finishing của SIR khác Finishing bản vẽ → FAIL.
assert.strictEqual(parseSir(goodSirText).surfaceFinishing, "Matte Aqua-base");
assert.deepStrictEqual(
  failed(compareDocs(drawing, parseSir(goodSirText.replace("Lbs Matte Aqua-base", "Lbs Others")))),
  ["Surface Finishing"],
);
// Giá trị rơi xuống dòng riêng ngay sau (SIR 910 thật).
assert.strictEqual(
  parseSir(goodSirText.replace("Lbs Matte Aqua-base /inch)/ Nén c ạ nh Committed to follow TTI color standard ✔ N/A", "Lbs /inch)/ Nén c ạ nh Committed to follow TTI color standard ✔ N/A\nOthers")).surfaceFinishing,
  "Others",
);
// Finishing Gloss → tra bảng ra 55-75GU, SIR ghi 20-30GU → FAIL; Abrasion cần 600 Strokes → FAIL.
assert.deepStrictEqual(
  failed(compareDocs({ ...drawing, finishing: "UV Gloss" }, parseSir(goodSirText))),
  ["Gloss Unit", "Surface Finishing", "Abrasion"],
);
assert.deepStrictEqual(
  failed(compareDocs({ ...drawing, finishing: "UV Gloss" }, parseSir(goodSirText.replace("20-30GU", "55-75GU").replace("1000 Strokes", "600 Strokes").replace("Lbs Matte Aqua-base", "Lbs UV Gloss")))),
  [],
);
// P/N 91: gloss cố định (Matte → 20-30GU), không cần bảng gloss trong SIR.
const noTable = parseSir(goodSirText.replace(/\nMatte coating[^\n]*/, ""));
assert.deepStrictEqual(failed(compareDocs(drawing, noTable)), []);
// P/N khác: SIR không in bảng gloss → không tra được → FAIL (không đoán bừa).
assert.deepStrictEqual(
  failed(compareDocs({ ...drawing, pn: "930012745" }, { ...noTable, pn: "930012745" })),
  ["Gloss Unit"],
);

// SIR font lệch mã (921004601): nhãn "Width" = "8JEUI", "Color" = "$PMPS".
const shifted = parseSir(`921004601 01
A333A(175gsm+112gsmX3+175gsm; BC flute)
-FOHUI $IJ׊VEËJ ±3mm 310 310 310 310 310.00 PASS
8JEUI$ IJ׊VSזOH ±3mm 292 292 292 292 292.00 PASS
)FJHIU $IJ׊VDBP ±3mm 296 296 296 296 296.00 PASS
$PMPS BLACK $PNNJUUFEUPGPMMPX55*DPMPSTUBOEBSE /"
(MPTT6OJU $PNNJUUFEUPGPMMPX55*DPMPSTUBOEBSE /"`);
assert.deepStrictEqual(shifted.dimension, { values: [310, 292, 296], tolerance: 3 });
assert.strictEqual(shifted.color, "BLACK");
assert.strictEqual(shifted.glossUnit, "");

// SIR Result: đọc PASS/FAIL/N/A, ô tick, và tự kiểm tra số đo.
const sirLines = (overrides = {}) => {
  const rows = {
    Length: "Length/ Chiều dài ±2mm 292 291 292 293 292.00 PASS",
    Width: "Width/ C hiều rộng ±2mm 90 90 91 89 90.00 PASS",
    Height: "Height/ Chiều cao ±2mm 0.00 N/A",
    "Top flap": "Top flap/ Cánh trên ±2mm 90 90 91 89 90.00 PASS",
    "Bottom flat": "Bottom flat/ Cánh dưới ±2mm 90 90 91 89 90.00 PASS",
    Brusting: "Brusting Strength (Lbs/inch )/ Độ bục (≥) 165 170 175 180 175.00 PASS",
    Edge: "Edge Crush Strength (Lbs/in) / Nén cạnh (≥) 30 35 40 45 40.00 PASS",
    Weight: "Weight (g)/ Khối lượng (g) ± 10% 141 141 140 142 141.00 PASS",
    GS1: "GS1 (Barcode verify grade) Result: Meets GS1 standard ✔ N/A",
    Ink: "Ink Colorfastness Grade 6 or above ✔ N/A",
    Color: "*Color 2C Committed to follow TTI color standard ✔ N/A",
    Abrasion: "Abrasion Committed to follow TTI color standard N/A ✔",
    Surface: "Surface Finishing Committed to follow TTI color standard ✔ N/A",
    Gloss: "Gloss Unit 20-30GU Committed to follow TTI color standard ✔ N/A",
    ...overrides,
  };
  return Object.values(rows);
};
const failedRows = (lines) =>
  parseSirResults(lines).rows.filter((r) => !r.ok).map((r) => r.name);

assert.deepStrictEqual(failedRows(sirLines()), []);
assert.strictEqual(parseSirResults(sirLines()).rows.find((r) => r.name === "Abrasion").result, "N/A");
assert.deepStrictEqual(
  failedRows(
    sirLines({
      Width: "Width/ C hiều rộng ±2mm 90 90 91 89 90.00 FAIL", // SIR ghi FAIL
      Weight: "Weight (g)/ Khối lượng (g) ± 10% 141 141 160 142 147.67 PASS", // 160 > 141+10%
      Edge: "Edge Crush Strength (Lbs/in) / Nén cạnh (≥) 30 35 28 45 36.00 PASS", // 28 < 30
      Ink: "Ink Colorfastness Grade 6 or above N/A", // chưa tick
      Color: "*Color 2C Committed to follow TTI color standard ✔ N/A ✔", // tick cả 2
    }),
  ),
  ["Width", "Edge Crush Strength", "Weight", "Ink Colorfastness", "Color"],
);
// Thiếu một dòng ô tick thì không được đoán thứ tự.
assert.ok(!parseSirResults(sirLines({ GS1: "" })).allPass);

console.log("OK");
