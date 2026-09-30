const express = require("express");
const fs = require("fs");
const path = require("path");
const { comparePDFs } = require("./index"); // Nhập hàm so sánh từ index.js

const app = express();
app.use(express.json({ limit: "50mb" }));

app.post("/api/compare", async (req, res) => {
  try {
    const { file1Base64, file1Name, file2Base64, file2Name } = req.body;

    if (!file1Base64 || !file2Base64) {
      return res
        .status(400)
        .json({ success: false, message: "Thiếu dữ liệu file PDF." });
    }

    const tempDir = path.join(__dirname, "temp_processing");
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

    const path1 = path.join(tempDir, file1Name || "file1.pdf");
    const path2 = path.join(tempDir, file2Name || "file2.pdf");

    // Ghi file Base64 từ Power Automate xuống máy local
    fs.writeFileSync(path1, Buffer.from(file1Base64, "base64"));
    fs.writeFileSync(path2, Buffer.from(file2Base64, "base64"));

    // Thực hiện so sánh
    const result = await comparePDFs(path1, path2);

    // Chuyển file PDF khoanh đỏ (nếu có) thành Base64 để gửi ngược lại Cloud
    let highlightedBase64 = null;
    if (result.highlightedPath && fs.existsSync(result.highlightedPath)) {
      highlightedBase64 = fs
        .readFileSync(result.highlightedPath)
        .toString("base64");
    }

    // Xóa file tạm sau khi xử lý xong
    if (fs.existsSync(path1)) fs.unlinkSync(path1);
    if (fs.existsSync(path2)) fs.unlinkSync(path2);

    return res.json({
      success: true,
      isPass: result.isPass,
      mismatches: result.mismatches,
      highlightedPdfBase64: highlightedBase64,
      fileName: result.highlightedPath
        ? path.basename(result.highlightedPath)
        : null,
    });
  } catch (error) {
    console.error("Lỗi API:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

const PORT = 3000;
app.listen(PORT, () => console.log(`Server đang chạy tại port ${PORT}`));
