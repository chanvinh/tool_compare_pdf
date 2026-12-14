# Tool so sánh PDF: Bản vẽ ↔ SIR

Tool đọc 2 file PDF:

- **Bản vẽ** (OP / die-cut sheet), nhận diện qua ô tiêu đề có `ERP No.`
- **SIR** (Sample Inspection Report)

Sau đó tool so các thông tin giữa 2 file và kiểm tra cột Result của SIR. Nếu có mục sai, tool xuất một bản sao SIR đã **khoanh đỏ** các chỗ sai.

## Cài đặt

Cần **Node.js 18+**.

```bash
npm install
```

> `canvas` và `tesseract.js` chỉ dùng cho OCR, khi PDF là file scan không có text.

## Cách chạy

### 1. So cả thư mục

Đặt các file PDF vào thư mục `sample_pdfs/`. Thư mục này nằm trong `.gitignore` nên cần tự tạo. Tên file phải **bắt đầu bằng 9 số P/N**, mỗi P/N đúng 2 file (1 bản vẽ + 1 SIR):

```
sample_pdfs/
  910010626-01A_GIFT BOX_RNKSRA01B.pdf
  910010626-01A SIR_VHS(Joanna to Kristen).pdf
  930012745-01A_DIE CUT SHEET_TOP.pdf
  930012745-01A SIR MYS (LEAH TO CODY).pdf
```

```bash
node index.js                 # so thư mục sample_pdfs
node index.js "D:\thu_muc"    # so thư mục khác
```

Nhóm nào không đủ đúng 2 file thì bị **SKIP**. Cuối lần chạy, tool in bảng **TỔNG KẾT**:

```
TỔNG KẾT:
  910010626: FAIL: Color
  930012745: PASS
```

### 2. So đúng 2 file

```bash
node index.js "ban_ve.pdf" "sir.pdf"
```

Thứ tự 2 file không quan trọng, tool tự nhận ra file nào là bản vẽ.

### 3. Chạy dạng API (cho Power Automate)

```bash
node server.js        # hoặc: npm run dev (tự restart khi sửa code)
```

Server chạy ở port `3000`.

`POST /api/compare`, body JSON:

```json
{
  "file1Base64": "<PDF dạng base64>",
  "file1Name": "910010626-01A_GIFT BOX.pdf",
  "file2Base64": "<PDF dạng base64>",
  "file2Name": "910010626-01A SIR.pdf"
}
```

Kết quả trả về:

```json
{
  "success": true,
  "isPass": false,
  "mismatches": [{ "name": "Color", "file1": "2C", "file2": "2C BLACK + PMS158C" }],
  "highlightedPdfBase64": "<SIR khoanh đỏ dạng base64, null nếu PASS>",
  "fileName": "910010626-01A SIR_highlighted.pdf"
}
```

## Tool kiểm tra những gì

### So bản vẽ với SIR

Hai bên phải **giống hệt nhau**. Tool chỉ bỏ qua khoảng trắng thừa.

| Mục | Bản vẽ | SIR | Ghi chú |
|---|---|---|---|
| P/N | `ERP No.` | TTI P/N | |
| Revision | `Rev.` | Rev | Chỉ so phần số: `01` = `01A`, `01` ≠ `02` |
| Material | `Material` | dòng chứa `gsm ... flute` | |
| Color | `Color` | ô Color | Ô trống và `N/A` đều coi là không có màu |
| Dimension | `Size` + `Tolerance +/-` | cột tiêu chuẩn của Length/Width/Height | Die-cut ghi Size `0x0x0` thì lấy `Blank Size`, cao = 0 |
| Gloss Unit | `Finishing` | ô Gloss Unit | Xem phần bên dưới |
| Surface Finishing | `Finishing` | ô Surface Finishing | Phải giống hệt. Ô trống và `N/A` coi là không có |
| Abrasion | `Finishing` | ô Abrasion | Matte → `1000 Strokes`, Gloss → `600 Strokes` |

**Gloss Unit:**

- **P/N bắt đầu bằng `91`**: cố định theo Finishing. Matte → `20-30GU`, Gloss → `55-75GU`.
- **P/N khác**: khoảng gloss mong đợi được tra từ bảng *Surface Finishing Requirement* in ở cuối chính SIR đó:

```
Matte coating 25 ± 5 GU     →  20-30GU
Gloss coating 65 ± 10 GU    →  55-75GU
```

Ví dụ: Finishing bản vẽ là `Matte Aqua-base`, có chữ "Matte", nên gloss mong đợi là `20-30GU`. Giá trị này phải bằng ô Gloss Unit của SIR.

- Không có Finishing và SIR cũng không ghi gloss → PASS.
- Có Finishing nhưng SIR không in bảng gloss → FAIL (`SIR không có bảng gloss`). Không áp dụng cho P/N `91`.

### Kiểm tra cột Result của SIR

- **Dòng số đo** (Length, Width, Height, Top flap, Bottom flat, Brusting, Edge Crush, Weight):
  - Ô Result ghi `FAIL` → FAIL.
  - Ô ghi `PASS` thì tool **tự tính lại** 3 mẫu so với tiêu chuẩn: dạng `±mm`, `±%`, hoặc `≥` với Brusting/Edge Crush. Có mẫu vượt chuẩn → FAIL.
- **Dòng ô tick** (GS1, Ink Colorfastness, Color, Abrasion, Surface Finishing, Gloss Unit):
  - Tick ô Đạt hoặc ô N/A → OK.
  - Tick cả 2 ô, hoặc không tick ô nào → FAIL.

## Kết quả khoanh đỏ

Khi có mục FAIL, tool lưu bản sao SIR đã khoanh đỏ vào:

```
highlighted_results/<tên file SIR>_highlighted.pdf
```

File SIR gốc không bị sửa.

## Chạy test

```bash
npm test
```

In ra `OK` là đạt.

## Lưu ý

- Một số SIR (VD `921004601`) dùng font bị lệch mã: chữ `Color` bị đọc thành `$PMPS`. Tool vẫn đọc được loại này.
- PDF scan (không có text) thì tool chuyển sang OCR. OCR chậm hơn và có thể đọc sai.
- Tên file phải bắt đầu bằng 9 số thì mới được gom nhóm khi so cả thư mục.

## Cấu trúc

| File | Vai trò |
|---|---|
| `index.js` | Toàn bộ logic: đọc PDF, parse, so sánh, khoanh đỏ, CLI |
| `server.js` | API Express cho Power Automate |
| `test.js` | Test bằng text mẫu, không cần file PDF |
